// Solana sends on solana-test-validator (port 18899, the one apps/extension/tests/extension.e2e.test.ts uses),
// through the core functions the apps use: buildSolTransfer -> analyzeSolana (the preview) -> solSign -> sendSol ->
// confirmSol. The chain is then asked for the receiver's balance, the fee and what is left on the sender.
// A validator already running on 18899 is reused; otherwise one is started hidden if installed; otherwise skipped.
import { ed25519 } from '@noble/curves/ed25519.js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  analyzeSolana,
  b58,
  buildSolTransfer,
  checkRecipient,
  classify,
  compileMessage,
  confirmSol,
  getAta,
  ix,
  jsonRpc,
  RENT_EXEMPT_EMPTY,
  sendSol,
  serializeTransaction,
  solSign,
  SYSTEM_PROGRAM,
  toB64,
  TOKEN_PROGRAM,
  wireTx,
  type Instruction
} from '../../src/index'
import { findBinary, rawRpc, SEARCH, skipNote, startNode, tempDir, waitUntil, type LocalNode } from './helpers/localNode'
import { ABANDON, keysOf } from './helpers/phrases'

const URL = 'http://127.0.0.1:18899'
const VALIDATOR = findBinary('solana-test-validator', SEARCH.solana, 'QWALLET_SOLANA_TEST_VALIDATOR')
const running = await rawRpc(URL, 'getHealth').then(
  (r) => r === 'ok',
  () => false
)
const why = running || VALIDATOR ? '' : ' — ' + skipNote('solana-test-validator', 'QWALLET_SOLANA_TEST_VALIDATOR', 'Install the Solana CLI (https://docs.anza.xyz/cli/install) or start the validator on port 18899.')
const SOL = 1_000_000_000n

const u32 = (n: number) => {
  const b = new Uint8Array(4)
  new DataView(b.buffer).setUint32(0, n, true)
  return b
}
const u64 = (n: bigint) => {
  const b = new Uint8Array(8)
  new DataView(b.buffer).setBigUint64(0, n, true)
  return b
}
const cat = (...p: Uint8Array[]) => Uint8Array.from(p.flatMap((x) => [...x]))

describe.skipIf(!running && !VALIDATOR)('Solana sends on a local validator' + why, () => {
  const rpc = jsonRpc(URL)
  const me = keysOf(ABANDON, 0).sol
  const you = keysOf(ABANDON, 1).sol
  let node: LocalNode | undefined
  const balance = async (a: string) => BigInt((await rawRpc<any>(URL, 'getBalance', [a, { commitment: 'confirmed' }])).value)
  const tokenAmount = async (a: string) => BigInt((await rawRpc<any>(URL, 'getTokenAccountBalance', [a, { commitment: 'confirmed' }])).value.amount)
  async function landed(signature: string) {
    await waitUntil(async () => {
      const s = (await rawRpc<any>(URL, 'getSignatureStatuses', [[signature]])).value[0]
      if (s?.err) throw new Error('failed on chain: ' + JSON.stringify(s.err))
      return s?.confirmationStatus === 'confirmed' || s?.confirmationStatus === 'finalized'
    }, 60_000, 'confirmation of ' + signature)
  }

  beforeAll(async () => {
    if (!running) {
      const dir = tempDir('solana')
      node = startNode(VALIDATOR!, ['--rpc-port', '18899', '--faucet-port', '19900', '--bind-address', '127.0.0.1', '--ledger', dir, '--reset', '--quiet'], dir)
      await waitUntil(async () => (await rawRpc(URL, 'getHealth')) === 'ok', 120_000, 'solana-test-validator', node)
    }
    // the local validator's own airdrop: no public faucet involved
    await landed(await rawRpc<string>(URL, 'requestAirdrop', [me.address, Number(5n * SOL)]))
  }, 180_000)
  afterAll(async () => {
    await node?.stop()
  })

  it('SOL to a new address: preview = what lands; receiver +amount, sender -amount -fee, fee = the preview fee', async () => {
    const before = { me: await balance(me.address), you: await balance(you.address) }
    const built = await buildSolTransfer(rpc, { owner: me.address, to: you.address, mint: 'SOL', amount: '0,5', priority: false })
    expect(built.amount).toBe(SOL / 2n)
    const an = await analyzeSolana(rpc, me.address, built.message)
    expect(an.error).toBeUndefined()
    expect(an.flags.filter((f) => f.level === 'block')).toEqual([])
    expect(an.solDelta).toBe(-SOL / 2n) // fee shown separately
    const sig = solSign(built.message, me.key)
    const tx = wireTx([sig], built.message)
    const signature = b58.encode(sig)
    expect(await sendSol(rpc, tx)).toBe(signature)
    expect((await confirmSol(rpc, tx, signature, built.lastValidBlockHeight)).status).toBe('confirmed')
    const t = await rawRpc<any>(URL, 'getTransaction', [signature, { commitment: 'confirmed', maxSupportedTransactionVersion: 0 }])
    const fee = BigInt(t.meta.fee)
    expect(fee).toBe(an.fee)
    expect((await balance(you.address)) - before.you).toBe(SOL / 2n)
    expect(before.me - (await balance(me.address))).toBe(SOL / 2n + fee)
  })

  it('SPL token (classic Token program): the recipient account is created, token amounts move exactly, SOL pays fee + rent', async () => {
    // a fresh mint with 6 decimals, 1000 tokens to the sender, built from raw instructions
    const mintKey = ed25519.utils.randomSecretKey()
    const mint = b58.encode(ed25519.getPublicKey(mintKey))
    const rentMint = BigInt(await rawRpc<number>(URL, 'getMinimumBalanceForRentExemption', [82]))
    const myAta = getAta(me.address, mint, TOKEN_PROGRAM)
    const setup: Instruction[] = [
      { programId: SYSTEM_PROGRAM, keys: [{ pubkey: me.address, isSigner: true, isWritable: true }, { pubkey: mint, isSigner: true, isWritable: true }], data: cat(u32(0), u64(rentMint), u64(82n), b58.decode(TOKEN_PROGRAM)) },
      { programId: TOKEN_PROGRAM, keys: [{ pubkey: mint, isSigner: false, isWritable: true }], data: cat(Uint8Array.of(20, 6), b58.decode(me.address), Uint8Array.of(0)) }, // InitializeMint2
      ix.createAtaIdempotent(me.address, me.address, mint, TOKEN_PROGRAM),
      { programId: TOKEN_PROGRAM, keys: [{ pubkey: mint, isSigner: false, isWritable: true }, { pubkey: myAta, isSigner: false, isWritable: true }, { pubkey: me.address, isSigner: true, isWritable: false }], data: cat(Uint8Array.of(7), u64(1_000_000_000n)) } // MintTo
    ]
    const bh = (await rawRpc<any>(URL, 'getLatestBlockhash', [{ commitment: 'confirmed' }])).value.blockhash
    const msg = compileMessage(me.address, setup, bh)
    const setupSig = await sendSol(rpc, toB64(serializeTransaction([solSign(msg, me.key), solSign(msg, mintKey)], msg)))
    await landed(setupSig)
    expect(await tokenAmount(myAta)).toBe(1_000_000_000n)

    const before = { sol: await balance(me.address), mine: await tokenAmount(myAta) }
    const built = await buildSolTransfer(rpc, { owner: me.address, to: you.address, mint, amount: '12.5', priority: false })
    expect(built.decimals).toBe(6)
    expect(built.amount).toBe(12_500_000n)
    expect(built.createsAccount).toBe(true)
    const an = await analyzeSolana(rpc, me.address, built.message)
    expect(an.error).toBeUndefined()
    expect(an.tokens).toEqual([expect.objectContaining({ mint, delta: -12_500_000n, decimals: 6 })])
    const sig = solSign(built.message, me.key)
    const tx = wireTx([sig], built.message)
    await sendSol(rpc, tx)
    expect((await confirmSol(rpc, tx, b58.encode(sig), built.lastValidBlockHeight)).status).toBe('confirmed')
    const fee = BigInt((await rawRpc<any>(URL, 'getTransaction', [b58.encode(sig), { commitment: 'confirmed', maxSupportedTransactionVersion: 0 }])).meta.fee)
    const rentAta = BigInt(await rawRpc<number>(URL, 'getMinimumBalanceForRentExemption', [165]))
    expect(await tokenAmount(getAta(you.address, mint, TOKEN_PROGRAM))).toBe(12_500_000n)
    expect(await tokenAmount(myAta)).toBe(before.mine - 12_500_000n)
    expect(before.sol - (await balance(me.address))).toBe(fee + rentAta)
    expect(an.solDelta).toBe(-rentAta) // the preview showed the rent the sender pays for the new account

    // the recipient checks see the chain: a mint is blocked, a plain wallet is not
    expect(await classify(rpc, mint)).toBe('mint')
    expect(await classify(rpc, you.address)).toBe('wallet')
    const v = checkRecipient(mint, { chain: 'solana', known: [], poisoners: new Set(), self: me.address, isMintOrProgram: () => true })
    expect(v.level).toBe('block')
  })

  it('the node refuses what cannot work, before anything is signed', async () => {
    const fresh = b58.encode(ed25519.getPublicKey(ed25519.utils.randomSecretKey()))
    await expect(buildSolTransfer(rpc, { owner: me.address, to: fresh, mint: 'SOL', amount: '0.0001', priority: false })).rejects.toThrow(/0\.00089/)
    await expect(buildSolTransfer(rpc, { owner: me.address, to: you.address, mint: 'SOL', amount: '1000000', priority: false })).rejects.toThrow(/Not enough SOL/)
    // leaves less than the rent minimum on the sender: the simulation fails and the message is never returned
    const all = await balance(me.address)
    const amount = all - 5000n - 100n
    const ui = `${amount / SOL}.${(amount % SOL).toString().padStart(9, '0')}`
    await expect(buildSolTransfer(rpc, { owner: me.address, to: you.address, mint: 'SOL', amount: ui, priority: false })).rejects.toThrow(/0\.00089/)
    expect(RENT_EXEMPT_EMPTY).toBe(BigInt(await rawRpc<number>(URL, 'getMinimumBalanceForRentExemption', [0])))
  })
})
