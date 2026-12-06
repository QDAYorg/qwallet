// Real transfers on local nodes: Solana test validator (127.0.0.1:18899) and anvil (started here).
import { spawn } from 'node:child_process'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ed25519 } from '@noble/curves/ed25519.js'
import { analyzeEvm, analyzeSolana, b58, buildSolTransfer, client, confirmSol, deriveKeys, entropyFromWords, jsonRpc, newEntropy, sendSol, signAndSendEvm, solSign, transferTx, waitEvm, wireTx } from '../src/index'

const SOL_RPC = process.env.E2E_RPC || 'http://127.0.0.1:18899'
const rpc = jsonRpc(SOL_RPC)
const solUp = await rpc('getHealth').then(() => true, () => false)

describe.skipIf(!solUp)('solana localnet', () => {
  it('SOL transfer: analysis shows exactly what moves, then it lands', async () => {
    const k = deriveKeys(newEntropy())
    await rpc('requestAirdrop', [k.sol.address, 2_000_000_000, { commitment: 'confirmed' }])
    for (let i = 0; i < 40 && BigInt((await rpc<any>('getBalance', [k.sol.address, { commitment: 'confirmed' }])).value) === 0n; i++) await new Promise((r) => setTimeout(r, 500))
    const to = b58.encode(ed25519.getPublicKey(ed25519.utils.randomSecretKey()))
    const built = await buildSolTransfer(rpc, { owner: k.sol.address, to, mint: 'SOL', amount: '0.25', priority: false })
    const a = await analyzeSolana(rpc, k.sol.address, built.message)
    expect(a.error).toBeUndefined()
    expect(a.flags.filter((f) => f.level === 'block')).toEqual([])
    expect(a.solDelta).toBe(-250_000_000n)
    const sig = solSign(built.message, k.sol.key)
    const tx = wireTx([sig], built.message)
    const s = await sendSol(rpc, tx)
    expect((await confirmSol(rpc, tx, s, built.lastValidBlockHeight)).status).toBe('confirmed')
    expect((await rpc<any>('getBalance', [to, { commitment: 'confirmed' }])).value).toBe(250_000_000)
  })
})

let anvil: ReturnType<typeof spawn> | undefined
const ANVIL = 'http://127.0.0.1:8546'
beforeAll(async () => {
  anvil = spawn('anvil', ['--port', '8546', '--chain-id', '31337', '--silent'], { stdio: 'ignore' })
  for (let i = 0; i < 40; i++) {
    try {
      await client(31337, [ANVIL]).getChainId()
      return
    } catch {
      await new Promise((r) => setTimeout(r, 250))
    }
  }
})
afterAll(() => anvil?.kill())

describe('evm on anvil', () => {
  it('ETH transfer: eth_simulateV1 shows the change, the wallet key signs, the node accepts', async () => {
    // anvil account 0 funds a fresh wallet key
    const funded = deriveKeys(entropyFromWords('test test test test test test test test test test test junk'.split(' ')))
    const me = deriveKeys(newEntropy())
    const c = client(31337, [ANVIL])
    // register the anvil client under chain 31337 for ops that look it up
    ;(await import('../src/evm/ops')).client(31337, [ANVIL])
    const to = deriveKeys(newEntropy()).evm.address
    const tx1 = transferTx(31337, funded.evm.address, me.evm.address, 'native', '1', 18)
    const a1 = await analyzeEvm(tx1)
    expect(a1.error).toBeUndefined()
    await waitEvm(31337, await signAndSendEvm(funded.evm.key, tx1, a1))
    expect(await c.getBalance({ address: me.evm.address })).toBe(10n ** 18n)
    const tx2 = transferTx(31337, me.evm.address, to, 'native', '0.3', 18)
    const a2 = await analyzeEvm(tx2)
    expect(a2.changes.find((x) => x.token === 'native')?.delta).toBe(-(3n * 10n ** 17n))
    expect(await waitEvm(31337, await signAndSendEvm(me.evm.key, tx2, a2))).toBe('confirmed')
    expect(await c.getBalance({ address: to })).toBe(3n * 10n ** 17n)
  })
})
