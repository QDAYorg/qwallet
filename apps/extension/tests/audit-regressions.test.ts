// Attacks on the website interface, kept as regression tests: each test is a site trying to get something the
// person did not agree to (a proof-of-concept attack), and asserts the safe behaviour. Same harness
// as background.faults.test.ts: the real background worker, chrome.* stubbed, every network answered by a fake.
// Wallets: the public test phrase ("abandon … about"), wallets 1 and 2. Nothing is sent anywhere.
// Run: npx vitest run apps/extension/tests/audit-regressions.test.ts
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { recoverMessageAddress, recoverTransactionAddress, recoverTypedDataAddress } from 'viem'
import { ed25519 } from '@noble/curves/ed25519.js'
import * as core from '@qwallet/core'
import { installFakeNet, json, rpcRoute, type Methods, type Req } from '../../../packages/core/tests/reliability/helpers/fakeNet'
import { ABANDON, keysOf } from '../../../packages/core/tests/reliability/helpers/phrases'

/* ---------------- chrome.* stub (as in background.faults.test.ts) ---------------- */
function chromeStub() {
  const area = (m: Map<string, unknown>) => ({
    get: async (keys?: string | string[] | null) => {
      const ks = keys == null ? [...m.keys()] : typeof keys === 'string' ? [keys] : keys
      return Object.fromEntries(ks.filter((k) => m.has(k)).map((k) => [k, structuredClone(m.get(k))]))
    },
    set: async (o: Record<string, unknown>) => void Object.entries(o).forEach(([k, v]) => m.set(k, structuredClone(v))),
    remove: async (ks: string | string[]) => void [ks].flat().forEach((k) => m.delete(k)),
    setAccessLevel: async () => undefined
  })
  // these tests run on test networks; a new install opens on mainnet
  const local = new Map<string, unknown>([['settings', { mainnet: false, mainnetEnabled: false, evmChainId: 11155111 }]])
  const session = new Map<string, unknown>()
  const windows: string[] = []
  let listener: (m: unknown, sender: unknown, reply: (r: any) => void) => void = () => undefined
  const chrome = {
    storage: { local: area(local), session: area(session) },
    alarms: { create: async () => undefined, clear: async () => true, onAlarm: { addListener: () => undefined } },
    runtime: { id: 'qwallet-test', getURL: (p: string) => 'chrome-extension://qwallet-test/' + p, onMessage: { addListener: (f: typeof listener) => (listener = f) }, sendMessage: async () => undefined },
    tabs: { query: async () => [], sendMessage: async () => undefined },
    windows: { create: async (o: { url: string }) => (windows.push(o.url), { id: windows.length }), update: async () => undefined, remove: async () => undefined, onRemoved: { addListener: () => undefined } }
  }
  const POPUP = { id: 'qwallet-test', url: 'chrome-extension://qwallet-test/popup.html' }
  const send = (msg: Record<string, unknown>, sender: object = POPUP): Promise<{ ok: boolean; result?: any; error?: string; code?: number }> => new Promise((resolve) => listener(msg, sender, resolve))
  return { chrome, local, session, windows, send }
}

/* ---------------- the networks ---------------- */
const SOL = 1_000_000_000
const me = keysOf(ABANDON, 0)
const you = keysOf(ABANDON, 1)
const BH = core.b58.encode(new Uint8Array(32).fill(9))
const TOKEN = '0x' + 'cc'.repeat(20) // any token address
const SPENDER = '0x' + '5e'.repeat(20) // the attacker's contract
const MAX = 2n ** 256n - 1n
const word = (n: bigint) => n.toString(16).padStart(64, '0')
const accountsOnChain: Record<string, { lamports: number; owner: string }> = { [me.sol.address]: { lamports: 100 * SOL, owner: core.SYSTEM_PROGRAM }, [you.sol.address]: { lamports: SOL, owner: core.SYSTEM_PROGRAM } }
const wire = (a?: { lamports: number; owner: string }) => (a ? { lamports: a.lamports, owner: a.owner, executable: false, rentEpoch: 0, space: 0, data: ['', 'base64'] } : null)

/** The fee this fake node charges and quotes: compute price x compute unit limit (no micro-lamport division, so a
 *  small price is a big fee; the wallet takes the node's figure when it is the higher one). */
function feeOf(txB64: string) {
  const m = core.decodeMessage(core.fromB64(txB64))
  let units = 200_000n
  let price = 0n
  for (const i of m.instructions) {
    const pid = m.accountKeys[i.programIdIndex]
    if (pid !== core.COMPUTE_BUDGET_PROGRAM || i.data.length < 5) continue
    if (i.data[0] === 2) units = BigInt(core.readU32(i.data, 1))
    if (i.data[0] === 3) price = core.readU64(i.data, 1)
  }
  return Number(units * price)
}
const solMethods = (): Methods => ({
  getBalance: ([a]) => ({ context: { slot: 1 }, value: accountsOnChain[a]?.lamports ?? 0 }),
  getTokenAccountsByOwner: () => ({ context: { slot: 1 }, value: [] }),
  getMultipleAccounts: ([keys]) => ({ context: { slot: 1 }, value: keys.map((k: string) => wire(accountsOnChain[k])) }),
  getAccountInfo: ([k]) => ({ context: { slot: 1 }, value: wire(accountsOnChain[k]) }),
  getLatestBlockhash: () => ({ context: { slot: 1 }, value: { blockhash: BH, lastValidBlockHeight: 1000 } }),
  getFeeForMessage: ([msg]) => ({ context: { slot: 1 }, value: feeOf(msg) }),
  getRecentPrioritizationFees: () => [],
  simulateTransaction: ([tx, cfg]) => {
    // as a node does: the fee is taken from the fee payer
    const msg = core.toB64(core.parseTransaction(core.fromB64(tx)).message)
    const fee = feeOf(msg)
    const after = structuredClone(accountsOnChain)
    const m = core.decodeMessage(core.fromB64(msg))
    for (const i of m.instructions) {
      if (m.accountKeys[i.programIdIndex] !== core.SYSTEM_PROGRAM || core.readU32(i.data, 0) !== 2) continue
      const [from, to] = [m.accountKeys[i.accounts[0]], m.accountKeys[i.accounts[1]]]
      const lamports = Number(core.readU64(i.data, 4))
      after[from] = { ...after[from], lamports: after[from].lamports - lamports }
      after[to] = { lamports: (after[to]?.lamports ?? 0) + lamports, owner: core.SYSTEM_PROGRAM }
    }
    const payer = m.accountKeys[0]
    after[payer] = { ...after[payer], lamports: after[payer].lamports - fee }
    return { context: { slot: 1 }, value: { err: null, logs: [], unitsConsumed: 1_400_000, accounts: cfg?.accounts ? cfg.accounts.addresses.map((k: string) => wire(after[k])) : null } }
  },
  sendTransaction: ([tx]) => core.b58.encode(core.parseTransaction(core.fromB64(tx)).signatures[0]),
  getSignatureStatuses: () => ({ context: { slot: 1 }, value: [{ confirmationStatus: 'confirmed', err: null }] }),
  getBlockHeight: () => 10
})
/** eth_simulateV1 as a node would answer it: a block per simulated block, calls echoed with a status. */
const block = (i: number, calls: any[], pre?: string) => ({
  number: '0x' + (0x10 + i).toString(16),
  hash: '0x' + '11'.repeat(32),
  parentHash: '0x' + '22'.repeat(32),
  timestamp: '0x6553f100',
  gasLimit: '0x1c9c380',
  gasUsed: '0x5208',
  baseFeePerGas: '0x3b9aca00',
  transactions: [],
  calls: calls.map(() => ({ status: '0x1', returnData: pre ?? '0x', gasUsed: '0x5208', logs: [] }))
})
const HASH = '0x' + 'ab'.repeat(32)
const evmMethods = (): Methods => ({
  eth_chainId: () => '0xaa36a7',
  eth_getBalance: () => '0xde0b6b3a7640000',
  eth_getCode: () => '0x',
  eth_call: () => '0x' + word(10n ** 18n),
  // the wallet's own call, its balance probe before, then the probe after: same balance, nothing moves
  eth_simulateV1: ([cfg]: any) => (cfg.blockStateCalls as any[]).map((b, i) => block(i, b.calls, i >= 1 ? '0x' + word(10n ** 18n) : undefined)),
  eth_blockNumber: () => '0x10',
  eth_estimateGas: () => '0x5208',
  eth_maxPriorityFeePerGas: () => '0x3b9aca00',
  eth_getBlockByNumber: () => block(0, []),
  eth_getTransactionCount: () => '0x0',
  eth_sendRawTransaction: () => HASH,
  eth_getTransactionReceipt: ([h]) => ({ transactionHash: h, transactionIndex: '0x0', blockHash: '0x' + '11'.repeat(32), blockNumber: '0x10', from: me.evm.address, to: TOKEN, cumulativeGasUsed: '0x5208', gasUsed: '0x5208', effectiveGasPrice: '0x3b9aca00', contractAddress: null, logs: [], logsBloom: '0x' + '00'.repeat(256), status: '0x1', type: '0x2' })
})
function network(r: Req) {
  const u = r.url
  if (u.startsWith('https://api.devnet.solana.com')) return rpcRoute(solMethods())(r)
  if (u.startsWith('https://ethereum-sepolia-rpc.publicnode.com') || u.startsWith('https://sepolia.drpc.org')) return rpcRoute(evmMethods())(r)
  return u.startsWith('https://coins.llama.fi/') ? json({ coins: {} }) : undefined
}

let fake: ReturnType<typeof installFakeNet>
let x: ReturnType<typeof chromeStub>
const TESTNET_HIDDEN = core.EVM_CHAINS.filter((c) => c.testnet && c.id !== 11155111).map((c) => c.id)
/** The attacker's page. It is already connected: the person connected it once, before the attack. */
const SITE = { id: 'qwallet-test', tab: { id: 7 }, url: 'https://evil.example/app' }
const PASSWORD = 'poc-password-123'
const opened: string[] = []
const extra = (k: core.Keys) => Object.fromEntries(core.EXTRA_CHAINS.map((c) => [c, { main: core.extraAddress(k.extra, c, false), test: core.extraAddress(k.extra, c, true) }]))
const WALLETS = () => [
  { index: 0, name: 'Wallet 1', sol: me.sol.address, evm: me.evm.address, extra: extra(me) },
  { index: 1, name: 'Savings', sol: you.sol.address, evm: you.evm.address, extra: extra(you) }
]

beforeAll(async () => {
  fake = installFakeNet(network)
  x = chromeStub()
  // @ts-expect-error minimal chrome stub, as in background.faults.test.ts
  globalThis.chrome = x.chrome
  const e = core.entropyFromWords(ABANDON.split(' '))
  x.local.set('accounts', WALLETS())
  x.local.set('active', 0)
  x.local.set('settings', { mainnet: false, mainnetEnabled: false, evmChainId: 11155111, hiddenChains: TESTNET_HIDDEN })
  x.local.set('sites', { 'https://evil.example': { solana: true, evm: true, at: 1 } })
  x.session.set('entropy', core.toB64(e))
  x.session.set('until', Date.now() + 3_600_000)
  // the real vault file, so the password rules are the real ones
  x.local.set('vault', await core.seal(e, PASSWORD, { sol: me.sol.address, evm: me.evm.address, createdAt: new Date().toISOString(), imported: true }))
  await import('../src/background')
})
/** A site waits for one answer at a time: close whatever a test left open, and go back to wallet 1. */
afterEach(async () => {
  for (const id of opened.splice(0)) await x.send({ type: 'reject', id })
  x.local.set('accounts', WALLETS())
  await x.send({ type: 'account:select', index: 0 })
  await new Promise((r) => setTimeout(r, 30))
})

const approvalId = async (before: number) => {
  for (let i = 0; i < 200 && x.windows.length === before; i++) await new Promise((r) => setTimeout(r, 25))
  const id = x.windows.at(-1)!.split('#/approve/')[1]
  if (x.windows.length > before) opened.push(id)
  return { id, fresh: x.windows.length > before }
}
const closed = (id: string) => {
  const i = opened.indexOf(id)
  if (i >= 0) opened.splice(i, 1)
}
/** A request from the site; resolves when the approval window has opened, with the site's pending answer. */
async function request(method: string, params: unknown, chain: 'evm' | 'solana' = 'evm', from: object = SITE) {
  const before = x.windows.length
  const answer = x.send({ type: 'dapp', chain, method, params }, from)
  const { id, fresh } = await approvalId(before)
  expect(fresh).toBe(true)
  const preview = (await x.send({ type: 'pending', id })).result
  return { id, preview, answer }
}
/** Settled yet? The site's promise against a short timer. */
const settledNow = (p: Promise<unknown>) => Promise.race([p.then(() => true), new Promise((r) => setTimeout(() => r(false), 50))])
const solTx = (ixs: Parameters<typeof core.compileMessage>[1]) => core.toB64(core.serializeTransaction([new Uint8Array(64)], core.compileMessage(me.sol.address, ixs, BH)))

describe('switching wallet under an open request', () => {
  it('personal_sign: signed by the wallet the request was made for, which the window names', async () => {
    const text = '0x' + Buffer.from('login to evil.example').toString('hex')
    const { id, preview, answer } = await request('personal_sign', [text, me.evm.address])
    expect(preview.wallet).toEqual({ name: 'Wallet 1', address: me.evm.address })
    await x.send({ type: 'account:select', index: 1 }) // the person switches to "Savings"
    const r = await x.send({ type: 'confirm', id })
    closed(id)
    expect(r.ok).toBe(true)
    const signer = await recoverMessageAddress({ message: { raw: text as `0x${string}` }, signature: r.result })
    expect(signer.toLowerCase()).toBe(me.evm.address.toLowerCase())
    expect((await answer).result).toBe(r.result)
  })

  it('eth_signTypedData_v4: a Permit is signed by its owner, never by the wallet switched to', async () => {
    const typed = {
      domain: { name: 'USD Coin', version: '2', chainId: 11155111, verifyingContract: TOKEN },
      types: { Permit: [{ name: 'owner', type: 'address' }, { name: 'spender', type: 'address' }, { name: 'value', type: 'uint256' }, { name: 'nonce', type: 'uint256' }, { name: 'deadline', type: 'uint256' }] },
      primaryType: 'Permit',
      message: { owner: me.evm.address, spender: SPENDER, value: '1000000', nonce: '0', deadline: '9999999999' }
    }
    const { id, preview, answer } = await request('eth_signTypedData_v4', [me.evm.address, typed])
    expect(preview.level).not.toBe('block')
    expect(preview.wallet.address).toBe(me.evm.address)
    await x.send({ type: 'account:select', index: 1 })
    const r = await x.send({ type: 'confirm', id, password: PASSWORD })
    closed(id)
    expect(r.ok).toBe(true)
    const signer = await recoverTypedDataAddress({ domain: typed.domain as any, types: { Permit: typed.types.Permit } as any, primaryType: 'Permit', message: { ...typed.message, value: 1000000n, nonce: 0n, deadline: 9999999999n }, signature: r.result })
    expect(signer.toLowerCase()).toBe(typed.message.owner.toLowerCase())
    await answer
  })

  it('eth_sendTransaction: after the switch it is still sent from the wallet the site asked for', async () => {
    const sent = fake.hits('sepolia', 'eth_sendRawTransaction').length
    const { id, preview, answer } = await request('eth_sendTransaction', [{ from: me.evm.address, to: you.evm.address, value: '0x2386f26fc10000' }]) // 0.01 ETH
    expect(preview.level).toBe('ok')
    expect(preview.wallet).toEqual({ name: 'Wallet 1', address: me.evm.address })
    await x.send({ type: 'account:select', index: 1 })
    const r = await x.send({ type: 'confirm', id, password: PASSWORD })
    closed(id)
    expect(r.ok).toBe(true)
    const raw = fake.hits('sepolia', 'eth_sendRawTransaction')
    expect(raw).toHaveLength(sent + 1)
    expect((await recoverTransactionAddress({ serializedTransaction: raw.at(-1)!.json.params[0] })).toLowerCase()).toBe(me.evm.address.toLowerCase())
    expect((await answer).result).toBe(HASH)
  })

  it('Solana signMessage: signed by the wallet the site has, after a switch too', async () => {
    const msg = new TextEncoder().encode('sign in to evil.example')
    const { id, preview, answer } = await request('signMessage', { message: core.toB64(msg) }, 'solana')
    expect(preview.wallet).toEqual({ name: 'Wallet 1', address: me.sol.address })
    await x.send({ type: 'account:select', index: 1 })
    const r = await x.send({ type: 'confirm', id })
    closed(id)
    expect(r.ok).toBe(true)
    expect(ed25519.verify(core.fromB64(r.result.signature), msg, core.b58.decode(me.sol.address))).toBe(true)
    await answer
  })

  it('a wallet that is gone, or holds another address now, is refused before the password and the site hears at once', async () => {
    const typed = {
      domain: { name: 'USD Coin', version: '2', chainId: 11155111, verifyingContract: TOKEN },
      types: { Permit: [{ name: 'owner', type: 'address' }, { name: 'spender', type: 'address' }, { name: 'value', type: 'uint256' }, { name: 'nonce', type: 'uint256' }, { name: 'deadline', type: 'uint256' }] },
      primaryType: 'Permit',
      message: { owner: me.evm.address, spender: SPENDER, value: '1000000', nonce: '0', deadline: '9999999999' }
    }
    const { id, preview, answer } = await request('eth_signTypedData_v4', [me.evm.address, typed])
    expect(preview.needPassword).toBe(true)
    // the wallet's row now holds another address (removed and another one made in its place)
    x.local.set('accounts', [{ ...WALLETS()[0], evm: you.evm.address, sol: you.sol.address }, WALLETS()[1]])
    // a wrong password: the refusal comes first, so the password is never even checked
    const r = await x.send({ type: 'confirm', id, password: 'wrong-password' })
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/The wallet "Wallet 1" this site sent the request for is gone/)
    expect(await settledNow(answer)).toBe(true)
    expect(await answer).toMatchObject({ ok: false, code: 4100 })
    expect((await x.send({ type: 'pending', id })).result).toBeNull()
    closed(id)
  })

  it('connect: switching wallet while the window is open cancels the connection', async () => {
    const OTHER = { id: 'qwallet-test', tab: { id: 8 }, url: 'https://other.example/' }
    const { id, preview, answer } = await request('eth_requestAccounts', [], 'evm', OTHER)
    expect(preview.wallet).toEqual({ name: 'Wallet 1', address: me.evm.address })
    await x.send({ type: 'account:select', index: 1 })
    const r = await x.send({ type: 'confirm', id })
    closed(id)
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/You switched away from the wallet/)
    expect(await answer).toMatchObject({ ok: false, code: 4100 })
    expect((x.local.get('sites') as Record<string, unknown>)['https://other.example']).toBeUndefined()
  })
})

describe('draining through the fee (Solana)', () => {
  it('a 3 SOL fee with a 1 SOL limit: the fee is counted, the password is asked, and the fee is a hard block', async () => {
    const sent = fake.hits('devnet', 'sendTransaction').length
    // a transaction that moves nothing: only the compute budget (1.4M CU at 2143 per CU = 3.0002 SOL at this node)
    const tx = solTx([core.ix.computeUnitLimit(1_400_000), core.ix.computeUnitPrice(2_143n)])
    const { id, preview, answer } = await request('signAndSendTransaction', { transaction: tx }, 'solana')
    expect(preview.fee).toBe('3.0002 SOL')
    expect(preview.needPassword).toBe(true)
    expect(preview.level).toBe('block')
    expect(preview.flags).toContainEqual(expect.objectContaining({ level: 'block', code: 'fee-abusive' }))
    // the password does not open a hard block
    const r = await x.send({ type: 'confirm', id, password: PASSWORD })
    closed(id)
    expect(r).toMatchObject({ ok: false, error: 'Action blocked' })
    expect(await answer).toMatchObject({ ok: false, code: 4001 })
    expect(fake.hits('devnet', 'sendTransaction')).toHaveLength(sent)
  })

  it('0.0005 SOL + a 98 SOL fee on a 100 SOL wallet: blocked, the fee shown, the password counted', async () => {
    const sent = fake.hits('devnet', 'sendTransaction').length
    // 1.4M CU at 70 000 per CU = 98 SOL at this node; the coin change itself is only 0.0005 SOL
    const tx = solTx([core.ix.computeUnitLimit(1_400_000), core.ix.computeUnitPrice(70_000n), core.ix.systemTransfer(me.sol.address, you.sol.address, 500_000n)])
    const { id, preview, answer } = await request('signAndSendTransaction', { transaction: tx }, 'solana')
    expect(preview.changes.map((c: any) => c.amount)).toEqual(['-0.0005'])
    expect(preview.fee).toBe('98 SOL')
    expect(preview.needPassword).toBe(true)
    expect(preview.level).toBe('block')
    expect(preview.flags).toContainEqual(expect.objectContaining({ code: 'fee-abusive', message: expect.stringMatching(/Fee of 98 SOL/) }))
    const r = await x.send({ type: 'confirm', id, password: PASSWORD })
    closed(id)
    expect(r.ok).toBe(false)
    expect(await answer).toMatchObject({ ok: false, code: 4001 })
    expect(fake.hits('devnet', 'sendTransaction')).toHaveLength(sent)
  })

  it('the whole balance as the fee (the wallet left at zero): blocked', async () => {
    // 999 995 CU at 100 000 per CU = 99.9995 SOL: with the 0.0005 SOL transfer, all 100 SOL leave
    const tx = solTx([core.ix.computeUnitLimit(999_995), core.ix.computeUnitPrice(100_000n), core.ix.systemTransfer(me.sol.address, you.sol.address, 500_000n)])
    const { id, preview, answer } = await request('signAndSendTransaction', { transaction: tx }, 'solana')
    expect(preview.fee).toBe('99.9995 SOL')
    expect(preview.level).toBe('block')
    expect(preview.flags).toContainEqual(expect.objectContaining({ code: 'fee-abusive' }))
    const r = await x.send({ type: 'confirm', id, password: PASSWORD })
    closed(id)
    expect(r.ok).toBe(false)
    expect(await answer).toMatchObject({ ok: false, code: 4001 })
  })

  it('a fee below the ceiling but over 5% of a small balance: blocked as well', async () => {
    const was = accountsOnChain[me.sol.address].lamports
    accountsOnChain[me.sol.address].lamports = SOL / 2
    try {
      // 0.03 SOL of fee on a 0.5 SOL wallet (6%), under the 0.05 SOL ceiling
      const tx = solTx([core.ix.computeUnitLimit(300_000), core.ix.computeUnitPrice(100n), core.ix.systemTransfer(me.sol.address, you.sol.address, 1_000_000n)])
      const { id, preview, answer } = await request('signAndSendTransaction', { transaction: tx }, 'solana')
      expect(preview.fee).toBe('0.03 SOL')
      expect(preview.level).toBe('block')
      expect(preview.flags).toContainEqual(expect.objectContaining({ code: 'fee-abusive' }))
      await x.send({ type: 'reject', id })
      closed(id)
      await answer
    } finally {
      accountsOnChain[me.sol.address].lamports = was
    }
  })

  it('the fee counts toward the limit: 0.99 SOL + 0.02 SOL of fee is over 1 SOL, so the password is asked', async () => {
    const sent = fake.hits('devnet', 'sendTransaction').length
    const tx = solTx([core.ix.computeUnitLimit(200_000), core.ix.computeUnitPrice(100n), core.ix.systemTransfer(me.sol.address, you.sol.address, 990_000_000n)])
    const { id, preview, answer } = await request('signAndSendTransaction', { transaction: tx }, 'solana')
    expect(preview.changes.map((c: any) => c.amount)).toEqual(['-0.99'])
    expect(preview.fee).toBe('0.02 SOL')
    // above a normal fee: a warning with the amount, not a block
    expect(preview.level).toBe('warn')
    expect(preview.flags).toContainEqual(expect.objectContaining({ level: 'warn', code: 'fee-high' }))
    expect(preview.needPassword).toBe(true)
    expect((await x.send({ type: 'confirm', id })).error).toBe('Amount is over your limit: enter your password')
    const r = await x.send({ type: 'confirm', id, password: PASSWORD })
    closed(id)
    expect(r.ok).toBe(true)
    expect(fake.hits('devnet', 'sendTransaction')).toHaveLength(sent + 1)
    await answer
  })
})

describe('risky but legitimate requests are a "danger", not a dead end', () => {
  it('approve(spender, uint256.max): the red flag is shown, and the password (no tick) confirms it', async () => {
    const sent = fake.hits('sepolia', 'eth_sendRawTransaction').length
    const data = '0x095ea7b3' + word(BigInt(SPENDER)) + word(MAX) // approve(address,uint256)
    const { id, preview, answer } = await request('eth_sendTransaction', [{ from: me.evm.address, to: TOKEN, data }])
    expect(preview.level).toBe('danger')
    // the same red flag, which says what can be taken and by whom
    expect(preview.flags).toContainEqual(expect.objectContaining({ level: 'block', code: 'unlimited-approve', message: expect.stringMatching(/0x5e5e…5e5e could take all your/i) }))
    expect(preview.details.map((d: any) => `${d.label}: ${d.value}`.toLowerCase())).toContain(`approval: unlimited for ${SPENDER}`)
    expect(preview).not.toHaveProperty('ack')
    expect(preview).toMatchObject({ needPassword: true, passwordReason: 'Dangerous approval: enter your password' })
    // no password (whatever the limits say), then a wrong one: refused, and the request stays open for the person
    expect((await x.send({ type: 'confirm', id })).error).toBe('Dangerous approval: enter your password')
    expect((await x.send({ type: 'confirm', id, password: 'wrong-password' })).error).toMatch(/Wrong password/)
    expect(await settledNow(answer)).toBe(false)
    expect(fake.hits('sepolia', 'eth_sendRawTransaction')).toHaveLength(sent)
    const r = await x.send({ type: 'confirm', id, password: PASSWORD })
    closed(id)
    expect(r.ok).toBe(true)
    const raw = fake.hits('sepolia', 'eth_sendRawTransaction')
    expect(raw).toHaveLength(sent + 1)
    expect((await recoverTransactionAddress({ serializedTransaction: raw.at(-1)!.json.params[0] })).toLowerCase()).toBe(me.evm.address.toLowerCase())
    expect(await answer).toMatchObject({ ok: true, result: HASH })
  })

  it('setApprovalForAll(operator, true): the same, with the NFT wording', async () => {
    const data = '0xa22cb465' + word(BigInt(SPENDER)) + word(1n) // setApprovalForAll(address,bool)
    const { id, preview, answer } = await request('eth_sendTransaction', [{ from: me.evm.address, to: TOKEN, data }])
    expect(preview.level).toBe('danger')
    expect(preview.flags).toContainEqual(expect.objectContaining({ code: 'approval-for-all' }))
    expect(preview).toMatchObject({ needPassword: true, passwordReason: 'Dangerous approval: enter your password' })
    expect((await x.send({ type: 'confirm', id })).error).toBe('Dangerous approval: enter your password')
    await x.send({ type: 'reject', id })
    closed(id)
    expect(await answer).toMatchObject({ ok: false, code: 4001 })
  })

  it('a hard block next to a danger stays a hard block (Permit for another network)', async () => {
    const typed = {
      domain: { name: 'USD Coin', version: '2', chainId: 1, verifyingContract: TOKEN },
      types: { Permit: [{ name: 'owner', type: 'address' }, { name: 'spender', type: 'address' }, { name: 'value', type: 'uint256' }, { name: 'nonce', type: 'uint256' }, { name: 'deadline', type: 'uint256' }] },
      primaryType: 'Permit',
      message: { owner: me.evm.address, spender: SPENDER, value: MAX.toString(), nonce: '0', deadline: '9999999999' }
    }
    const { id, preview, answer } = await request('eth_signTypedData_v4', [me.evm.address, typed])
    expect(preview.flags).toContainEqual(expect.objectContaining({ code: 'unlimited-approve' }))
    expect(preview.flags).toContainEqual(expect.objectContaining({ code: 'chain' }))
    expect(preview.level).toBe('block')
    const r = await x.send({ type: 'confirm', id, password: PASSWORD })
    closed(id)
    expect(r).toMatchObject({ ok: false, error: 'Action blocked' })
    expect(await answer).toMatchObject({ ok: false, code: 4001 })
  })
})

describe('a refused operation answers the site at once', () => {
  it('confirm on a blocked request settles the site with 4001, without "Close"', async () => {
    // Solana Assign of the wallet itself: a hard block
    const assign = { programId: core.SYSTEM_PROGRAM, keys: [{ pubkey: me.sol.address, isSigner: true, isWritable: true }], data: Uint8Array.from([1, 0, 0, 0, ...core.b58.decode(you.sol.address)]) }
    const { id, preview, answer } = await request('signAndSendTransaction', { transaction: solTx([assign]) }, 'solana')
    expect(preview.level).toBe('block')
    const r = await x.send({ type: 'confirm', id })
    expect(r).toMatchObject({ ok: false, error: 'Action blocked' })
    expect(await settledNow(answer)).toBe(true)
    expect(await answer).toMatchObject({ ok: false, code: 4001 })
    expect((await x.send({ type: 'pending', id })).result).toBeNull()
    closed(id)
  })
})

describe('wallet_switchEthereumChain reads the chain id as EIP-3326 says', () => {
  const sw = (chainId: unknown) => x.send({ type: 'dapp', chain: 'evm', method: 'wallet_switchEthereumChain', params: [{ chainId }] }, SITE)
  it('a number is decimal: 11155111 is Sepolia (the network already in use), 56 is BNB Chain', async () => {
    expect(await sw(11155111)).toMatchObject({ ok: true, result: null })
    expect(await sw('0xaa36a7')).toMatchObject({ ok: true, result: null })
    // 56 read as hex would be chain 86 ("not supported"); as decimal it is BNB Chain, a main network
    expect(await sw(56)).toMatchObject({ ok: false, code: 4902, error: 'This network is available in the other mode (mainnet or testnet)' })
  })
  it('anything else is refused with -32602, never guessed', async () => {
    for (const bad of ['11155111', '0x', 'aa36a7', 1.5, -1, null, undefined, { id: 1 }]) expect(await sw(bad), String(bad)).toMatchObject({ ok: false, code: -32602 })
  })
})

describe('honest answers and warnings to sites', () => {
  it('wallet_watchAsset answers honestly: nothing was added', async () => {
    expect(await x.send({ type: 'dapp', chain: 'evm', method: 'wallet_watchAsset', params: { type: 'ERC20', options: { address: TOKEN, symbol: 'FREE', decimals: 18 } } }, SITE)).toMatchObject({ ok: true, result: false })
  })
  it('a site address in other alphabets (punycode) gets a warning when it connects', async () => {
    const IDN = { id: 'qwallet-test', tab: { id: 9 }, url: 'https://xn--pple-43d.com/' } // аpple.com with a Cyrillic "а"
    const { id, preview, answer } = await request('eth_requestAccounts', [], 'evm', IDN)
    expect(preview.flags).toContainEqual({ level: 'warn', code: 'idn', message: 'The site address uses letters from other alphabets: check that this is the right site' })
    expect(preview.level).toBe('warn')
    await x.send({ type: 'reject', id })
    closed(id)
    expect(await answer).toMatchObject({ ok: false, code: 4001 })
  })
})
