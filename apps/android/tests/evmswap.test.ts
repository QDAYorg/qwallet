// EVM swaps on Android (apps/android/src/evmswap-flow.ts) against a recorded LI.FI quote rewritten for the test
// wallet and a fake Arbitrum node. React Native storage and the secure store are in-memory stubs (the secure store
// stands for the fingerprint-gated seed). The approval is its own step and is signed through confirm(); the swap
// stays blocked when the node cannot simulate it; a forged quote never reaches the pending list; a bridge entry
// follows LI.FI's status. From Solana: the recorded NEAR Intents quote (SOL → Arbitrum ETH) for the test wallet,
// NEAR's own status answer and a fake Solana node; signed after the fingerprint with a fresh blockhash, journalled
// with the bridge. Nothing leaves the machine.
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import * as core from '@qwallet/core'
import { swapTokens } from '@qwallet/core/evm/swapList'
import { installFakeNet, json, rpcRoute, RpcFail, type FakeNet, type Req } from '../../../packages/core/tests/reliability/helpers/fakeNet'
import { ABANDON, keysOf } from '../../../packages/core/tests/reliability/helpers/phrases'

const storage = new Map<string, string>()
let secret: string | null = null
let fingerprints = 0
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: async (k: string) => storage.get(k) ?? null, setItem: async (k: string, v: string) => void storage.set(k, v), removeItem: async (k: string) => void storage.delete(k) }
}))
vi.mock('expo-secure-store', () => ({ WHEN_UNLOCKED_THIS_DEVICE_ONLY: 1, getItemAsync: async () => (fingerprints++, secret), setItemAsync: async () => undefined, deleteItemAsync: async () => undefined }))
vi.mock('expo-local-authentication', () => ({ authenticateAsync: async () => ({ success: true }), hasHardwareAsync: async () => true, isEnrolledAsync: async () => true }))

const me = keysOf(ABANDON, 0)
const RECORDED = '0xf153b67e34d0EaDaE057B41FA45082F353707CC1'
const dir = resolve(dirname(fileURLToPath(import.meta.url)), '../../../packages/core/tests/vectors/lifi')
const quoteFor = () => JSON.parse(readFileSync(resolve(dir, 'quote-arb-usdc-eth.json'), 'utf8').split(RECORDED).join(me.evm.address).split(RECORDED.slice(2).toLowerCase()).join(me.evm.address.slice(2).toLowerCase()))
const USDC = swapTokens(42161).find((t) => t.symbol === 'USDC')!
const ETH = swapTokens(42161).find((t) => t.id === 'native')!
const HASH = '0x' + 'cd'.repeat(32)
const word = (n: bigint) => '0x' + n.toString(16).padStart(64, '0')
const ARB = ['https://arbitrum-one-rpc.publicnode.com', 'https://arb1.arbitrum.io/rpc', 'https://arbitrum.drpc.org']

let quote: any = quoteFor()
let allowance = 0n
let status: unknown = { status: 'PENDING' }
const arbitrum = (r: Req) =>
  rpcRoute({
    eth_chainId: () => '0xa4b1',
    eth_call: ([call]) => {
      const sel = String(call?.data || call?.input || '').slice(0, 10)
      if (sel === '0xdd62ed3e') return word(allowance)
      if (sel === '0x70a08231') return word(1000n * 10n ** 6n)
      if (sel === '0x095ea7b3') return word(1n)
      return new RpcFail(3, 'execution reverted')
    },
    eth_simulateV1: () => new RpcFail(-32601, 'the method eth_simulateV1 does not exist'),
    eth_estimateGas: () => '0xb411',
    eth_maxPriorityFeePerGas: () => '0x0',
    eth_getBlockByNumber: () => ({ number: '0x10', hash: '0x' + '11'.repeat(32), parentHash: '0x' + '22'.repeat(32), timestamp: '0x6553f100', baseFeePerGas: '0x989680', gasLimit: '0x1c9c380', gasUsed: '0x0', transactions: [] }),
    eth_blockNumber: () => '0x10',
    eth_getTransactionCount: () => '0x0',
    eth_sendRawTransaction: () => HASH,
    eth_getTransactionReceipt: ([h]) => ({ blockHash: '0x' + '11'.repeat(32), blockNumber: '0x10', contractAddress: null, cumulativeGasUsed: '0xb411', effectiveGasPrice: '0x989680', from: me.evm.address, gasUsed: '0xb411', logs: [], logsBloom: '0x' + '00'.repeat(256), status: '0x1', to: USDC.id, transactionHash: h, transactionIndex: '0x0', type: '0x2' })
  })(r)

/* ---------------- from Solana ---------------- */
const REC_SOL = 'HzdzUCKE8heNiqetCbfmKCojMzPos6N1KtUJSgMrWGig'
const forMe = (text: string) => JSON.parse(text.split(REC_SOL).join(me.sol.address).split(RECORDED).join(me.evm.address))
function solQuoteFor() {
  const r = forMe(readFileSync(resolve(dir, 'quote-sol-arb-eth-near.json'), 'utf8'))
  const t = core.parseTransaction(core.fromB64(r.transactionRequest.data))
  const [a, b] = [core.b58.decode(REC_SOL), core.b58.decode(me.sol.address)]
  for (let i = 0; i + 32 <= t.message.length; i++) if (a.every((v, k) => t.message[i + k] === v)) t.message.set(b, i)
  r.transactionRequest.data = core.toB64(core.serializeTransaction(t.signatures, t.message))
  return r
}
function nearFor(patch?: (r: any) => void) {
  const r = forMe(readFileSync(resolve(dir, 'near-status-arb-eth.json'), 'utf8'))
  r.quoteResponse.quoteRequest.deadline = new Date(Date.now() + 3_600_000).toISOString()
  patch?.(r)
  return r
}
let near: any = null
const SOL_NODES = ['https://solana-rpc.publicnode.com', 'https://public.rpc.solanavibestation.com', 'https://api.mainnet-beta.solana.com']
const FRESH = core.b58.encode(new Uint8Array(32).fill(7))
const sentSol: string[] = []
const solana = (r: Req) => {
  const acc = (spent: number) => ({ lamports: 2_000_000_000 - spent, owner: core.SYSTEM_PROGRAM, data: ['', 'base64'], executable: false, rentEpoch: 0 })
  return rpcRoute({
    getMultipleAccounts: ([keys]) => ({ context: { slot: 1 }, value: keys.map((k: string) => (k === me.sol.address ? acc(0) : null)) }),
    simulateTransaction: ([, o]) => ({ context: { slot: 1 }, value: { err: null, unitsConsumed: 60_000, logs: [], accounts: o.accounts.addresses.map((k: string) => (k === me.sol.address ? acc(500_000_000 + 37_500) : null)) } }),
    getFeeForMessage: () => ({ context: { slot: 1 }, value: 37_500 }),
    getLatestBlockhash: () => ({ context: { slot: 1 }, value: { blockhash: FRESH, lastValidBlockHeight: 4242 } }),
    sendTransaction: ([tx]) => (sentSol.push(tx), core.b58.encode(core.parseTransaction(core.fromB64(tx)).signatures[0])),
    getSignatureStatuses: () => ({ context: { slot: 1 }, value: [{ confirmationStatus: 'confirmed', err: null, slot: 2 }] }),
    getBlockHeight: () => 100
  })(r)
}

let fake: FakeNet
let wallet: typeof import('../src/wallet')
let flow: typeof import('../src/evmswap-flow')
let store: import('../src/wallet').Store
beforeAll(async () => {
  fake = installFakeNet((r) => {
    if (r.url.startsWith('https://li.quest/v1/quote')) return json(quote)
    if (r.url.startsWith('https://li.quest/v1/status')) return json(status)
    if (ARB.some((u) => r.url.startsWith(u))) return arbitrum(r)
    if (SOL_NODES.some((u) => r.url.startsWith(u))) return solana(r)
    if (r.url.startsWith('https://1click.chaindefuser.com/v0/status')) return near ? json(near) : json({ statusCode: 404 }, 404)
    if (r.url.startsWith('https://lite-api.jup.ag/tokens/')) return json([])
    return undefined
  })
  const e = core.entropyFromWords(ABANDON.split(' '))
  secret = `${core.toB64(e)}.${core.toB64(core.seedFromEntropy(e))}`
  const hiddenChains = core.EVM_CHAINS.filter((c) => !c.testnet && c.id !== 42161).map((c) => c.id)
  store = { sol: me.sol.address, evm: me.evm.address, extra: {}, active: 0, accounts: [], settings: { mainnet: true, mainnetEnabled: true, limits: {}, customChains: [], hiddenChains, hiddenFamilies: [], appLock: 5, uiScale: 1, hideSmall: false }, book: [], journal: [] }
  storage.set('qwallet.state', JSON.stringify(store))
  wallet = await import('../src/wallet')
  flow = await import('../src/evmswap-flow')
  store = await wallet.load()
})
afterAll(async () => {
  await new Promise((r) => setTimeout(r, 500))
  fake.restore()
})

describe('Android EVM swap', () => {
  it('test networks: refused', async () => {
    await expect(flow.quoteEvm({ ...store, settings: { ...store.settings, mainnet: false } }, USDC, ETH, '10', 0.005)).rejects.toThrow(/only work on mainnet/)
  })

  it('form quote', async () => {
    expect(await flow.quoteEvm(store, USDC, ETH, '10', 0.005)).toMatchObject({ out: '0.005146', min: '0.00512', toolName: 'SushiSwap Aggregator', crossChain: false })
  })

  it('allowance short: the approval step; confirm() asks for the fingerprint, signs it and journals it', async () => {
    const { step, preview } = await flow.prepareEvm(store, USDC, ETH, '10', 0.005)
    expect(step).toBe('approve')
    expect(preview).toMatchObject({ kind: 'swap', title: 'Approval for swap', network: 'Arbitrum', level: 'warn' })
    expect(preview.details?.[0]).toEqual({ label: 'Approved spender', value: 'LI.FI 0x1231DEB6f5749EF6cE6943a275A1D3E7486F4EaE' })
    expect(preview.flags.map((f) => f.message).join(' ')).toMatch(/up to 10 USDC/)
    const before = fingerprints
    const e = await wallet.confirm(preview.id)
    expect(fingerprints).toBe(before + 1)
    expect(e).toMatchObject({ kind: 'swap', chain: 'evm', title: 'Approval for 10 USDC for LI.FI', status: 'sent', hash: HASH, explorer: `https://arbiscan.io/tx/${HASH}` })
    const raw = fake.hits('arbitrum', 'eth_sendRawTransaction').at(-1)!.json.params[0] as string
    expect(raw.toLowerCase()).toContain('095ea7b3' + '1231deb6f5749ef6ce6943a275a1d3e7486f4eae'.padStart(64, '0') + (10_000_000n).toString(16).padStart(64, '0'))
    expect(await flow.waitApproval(preview.id)).toBe('confirmed')
    expect((await wallet.load()).journal[0]).toMatchObject({ id: preview.id, assets: [expect.objectContaining({ symbol: 'USDC', chainId: 42161 })] })
  })

  it('allowance enough: the swap, blocked here (no simulation), never signed', async () => {
    allowance = 10_000_000n
    const { step, preview } = await flow.prepareEvm(store, USDC, ETH, '10', 0.005)
    expect([step, preview.level]).toEqual(['swap', 'block'])
    const before = fake.hits('arbitrum', 'eth_sendRawTransaction').length
    await expect(wallet.confirm(preview.id)).rejects.toThrow(/Transaction blocked/)
    expect(fake.hits('arbitrum', 'eth_sendRawTransaction').length).toBe(before)
  })

  it('a forged quote: blocked and not pending', async () => {
    quote = quoteFor()
    quote.transactionRequest.to = '0x000000000000000000000000000000000000bEEF'
    const { preview } = await flow.prepareEvm(store, USDC, ETH, '10', 0.005)
    expect(preview.level).toBe('block')
    await expect(wallet.confirm(preview.id)).rejects.toThrow(/out of date/)
    quote = quoteFor()
  })

  it('an expired preview is retired once, then cannot be confirmed', async () => {
    allowance = 0n
    const { preview } = await flow.prepareEvm(store, USDC, ETH, '10', 0.005)
    expect(wallet.dropPending(preview.id)).toBe(true)
    expect(wallet.dropPending(preview.id)).toBe(false)
    await expect(wallet.confirm(preview.id)).rejects.toThrow(/out of date/)
  })

  it('a bridge entry stays "in transit" until LI.FI says done, then gets the receiving transaction', async () => {
    const recv = '0x' + '77'.repeat(32)
    await wallet.journal({ id: 'br1', t: Date.now(), kind: 'swap', chain: 'evm', network: 'Arbitrum', title: '20 USDC to ≈19.95 USDC (Base)', status: 'sent', hash: HASH, bridge: { tool: 'polymerStandard', fromChain: 42161, toChain: 8453, toNetwork: 'Base' } })
    status = { status: 'DONE', substatus: 'COMPLETED', receiving: { txHash: recv, chainId: 8453 } }
    flow.kickBridges()
    for (let i = 0; i < 50 && (await wallet.load()).journal.find((j) => j.id === 'br1')!.status === 'sent'; i++) await new Promise((r) => setTimeout(r, 20))
    expect((await wallet.load()).journal.find((j) => j.id === 'br1')).toMatchObject({ status: 'confirmed', dest: { hash: recv, explorer: `https://basescan.org/tx/${recv}` } })
    expect(fake.unexpected).toEqual([])
  })

  const SOL = swapTokens('solana').find((t) => t.id === 'SOL')!
  it('from Solana to Arbitrum: one Solana step, signed after the fingerprint with a fresh blockhash, "in transit" until the bridge lands', async () => {
    quote = solQuoteFor()
    near = nearFor()
    const { step, preview } = await flow.prepareEvm(store, SOL, ETH, '0.5', 0.005)
    expect(step).toBe('swap')
    // the fee the recorded transaction asks for (650 000 CU x 55 732 micro-lamports + 5000), above the fake node's 37 500
    expect(preview).toMatchObject({ kind: 'swap', title: 'Transfer to Arbitrum', network: 'Solana', level: 'ok', fee: '0.000041226 SOL', changes: [expect.objectContaining({ symbol: 'SOL', amount: '-0.5' })] })
    expect(preview.details).toContainEqual({ label: 'You get on Arbitrum', value: '≈ 0.020257 ETH, as promised by the bridge' })
    expect(preview.details).toContainEqual({ label: 'Programs', value: 'LI.FI, System' })
    expect(preview.flags.map((f) => f.message).join(' ')).toMatch(/NEAR Intents confirmed the order/)
    const before = fingerprints
    status = { status: 'DONE', substatus: 'COMPLETED', receiving: { txHash: '0x' + '5e'.repeat(32), chainId: 42161 } }
    const e = await wallet.confirm(preview.id)
    expect(fingerprints).toBe(before + 1)
    expect(e).toMatchObject({ kind: 'swap', chain: 'solana', status: 'sent', title: '0.5 SOL to ≈0.020257 ETH (Arbitrum)', bridge: { tool: 'near', fromChain: 1151111081099710, toChain: 42161, toNetwork: 'Arbitrum' } })
    expect(sentSol).toHaveLength(1)
    const sent = core.parseTransaction(core.fromB64(sentSol[0]))
    expect(core.decodeMessage(sent.message).recentBlockhash).toBe(FRESH)
    expect(core.b58.encode(sent.signatures[0])).toBe(e.hash)
    for (let i = 0; i < 40 && (await wallet.load()).journal.find((j) => j.id === preview.id)!.status === 'sent'; i++) await new Promise((r) => setTimeout(r, 100))
    expect((await wallet.load()).journal.find((j) => j.id === preview.id)).toMatchObject({ status: 'confirmed', dest: { hash: '0x' + '5e'.repeat(32) } })
  })

  it('from Solana: a wallet with only a Solana key gets no EVM receiver; a watched one cannot sign', async () => {
    await expect(flow.prepareEvm({ ...store, evm: '' }, SOL, ETH, '0.5', 0.005)).rejects.toThrow(/has no EVM address/)
    const watched = { ...store, accounts: [{ index: 0, name: 'W', sol: me.sol.address, evm: '', extra: {}, tonPub: '', kind: 'watch' as const, network: 'solana' as const, address: me.sol.address }] }
    await expect(flow.prepareEvm(watched, SOL, ETH, '0.5', 0.005)).rejects.toThrow(/watch-only/)
    expect(fake.unexpected).toEqual([])
    quote = quoteFor()
  })
})
