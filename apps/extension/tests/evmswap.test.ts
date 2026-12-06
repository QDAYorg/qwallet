// EVM swaps in the extension's background worker, driven through runtime messages as the popup drives them: a
// recorded LI.FI quote (rewritten for the test wallet), a fake Arbitrum node, chrome.* in memory. The approval is
// its own step with the password (a spending right); the swap itself stays blocked when the node cannot simulate
// it; a forged quote never reaches the pending list; an expired preview can be retired only while nobody signs it.
// From Solana: the recorded NEAR Intents quote (SOL → Arbitrum ETH) for the test wallet, NEAR's own status answer and
// a fake Solana node; the transaction is signed with a fresh blockhash, sent to the fake node only, journalled with
// the bridge and closed when LI.FI reports the arrival.
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import * as core from '@qwallet/core'
import { swapKey } from '@qwallet/core/evm/swapTokens'
import { swapTokens } from '@qwallet/core/evm/swapList'
import { installFakeNet, json, rpcRoute, RpcFail, type FakeNet, type Req } from '../../../packages/core/tests/reliability/helpers/fakeNet'
import { ABANDON, keysOf } from '../../../packages/core/tests/reliability/helpers/phrases'
import { swapFromKey, swappable } from '../src/popup/swapLinks'

vi.mock('@qwallet/core', async (importOriginal) => {
  const m = await importOriginal<typeof import('@qwallet/core')>()
  return { ...m, signAndSendEvm: vi.fn(m.signAndSendEvm) }
})
const signed = () => (core.signAndSendEvm as any).mock.calls.length as number

const me = keysOf(ABANDON, 0)
const RECORDED = '0xf153b67e34d0EaDaE057B41FA45082F353707CC1'
const dir = resolve(dirname(fileURLToPath(import.meta.url)), '../../../packages/core/tests/vectors/lifi')
/** The recorded Arbitrum USDC→ETH answer, made for this test wallet: its address everywhere, calldata included. */
const quoteFor = () => JSON.parse(readFileSync(resolve(dir, 'quote-arb-usdc-eth.json'), 'utf8').split(RECORDED).join(me.evm.address).split(RECORDED.slice(2).toLowerCase()).join(me.evm.address.slice(2).toLowerCase()))
const USDC = swapTokens(42161).find((t) => t.symbol === 'USDC')!
const ETH = swapTokens(42161).find((t) => t.id === 'native')!
const HASH = '0x' + 'ab'.repeat(32)
const word = (n: bigint) => '0x' + n.toString(16).padStart(64, '0')

/* ---------------- from Solana: recorded answers for the test wallet, a fake Solana node ---------------- */
const REC_SOL = 'HzdzUCKE8heNiqetCbfmKCojMzPos6N1KtUJSgMrWGig'
const NEAR_DEPOSIT = '5LdMseE3iqvKA26YFtA7cHsEZ59opSZuZrfNECGHNTqX'
const forMe = (text: string) => JSON.parse(text.split(REC_SOL).join(me.sol.address).split(RECORDED).join(me.evm.address))
/** The recorded SOL → Arbitrum ETH answer: the test wallet's addresses in the JSON and its key in the transaction. */
function solQuoteFor() {
  const r = forMe(readFileSync(resolve(dir, 'quote-sol-arb-eth-near.json'), 'utf8'))
  const t = core.parseTransaction(core.fromB64(r.transactionRequest.data))
  const [a, b] = [core.b58.decode(REC_SOL), core.b58.decode(me.sol.address)]
  for (let i = 0; i + 32 <= t.message.length; i++) if (a.every((v, k) => t.message[i + k] === v)) t.message.set(b, i)
  r.transactionRequest.data = core.toB64(core.serializeTransaction(t.signatures, t.message))
  return r
}
/** NEAR Intents' answer about the deposit address, for the test wallet, its deadline still ahead. */
function nearFor(patch?: (r: any) => void) {
  const r = forMe(readFileSync(resolve(dir, 'near-status-arb-eth.json'), 'utf8'))
  r.quoteResponse.quoteRequest.deadline = new Date(Date.now() + 3_600_000).toISOString()
  patch?.(r)
  return r
}
let near: any = null
const SOL_NODES = ['https://solana-rpc.publicnode.com', 'https://public.rpc.solanavibestation.com', 'https://api.zan.top/']
const FRESH = core.b58.encode(new Uint8Array(32).fill(7))
const LAMPORTS = 2_000_000_000
const sentSol: string[] = []
function solana(r: Req) {
  const wallet = (spent: number) => ({ lamports: LAMPORTS - spent, owner: core.SYSTEM_PROGRAM, data: ['', 'base64'], executable: false, rentEpoch: 0 })
  return rpcRoute({
    getMultipleAccounts: ([keys]) => ({ context: { slot: 1 }, value: keys.map((k: string) => (k === me.sol.address ? wallet(0) : null)) }),
    // the route sends exactly 0.5 SOL (LI.FI's fee and the deposit), plus the network fee
    simulateTransaction: ([, o]) => ({ context: { slot: 1 }, value: { err: null, unitsConsumed: 60_000, logs: [], accounts: o.accounts.addresses.map((k: string) => (k === me.sol.address ? wallet(500_000_000 + 37_500) : null)) } }),
    getFeeForMessage: () => ({ context: { slot: 1 }, value: 37_500 }),
    getLatestBlockhash: () => ({ context: { slot: 1 }, value: { blockhash: FRESH, lastValidBlockHeight: 4242 } }),
    sendTransaction: ([tx]) => {
      sentSol.push(tx)
      return core.b58.encode(core.parseTransaction(core.fromB64(tx)).signatures[0])
    },
    getSignatureStatuses: () => ({ context: { slot: 1 }, value: [{ confirmationStatus: 'confirmed', err: null, slot: 2 }] }),
    getBlockHeight: () => 100
  })(r)
}
const RECV = '0x' + '5e'.repeat(32)

let quote: any = quoteFor()
let allowance = 0n
function arbitrum(r: Req) {
  return rpcRoute({
    eth_chainId: () => '0xa4b1',
    eth_call: ([call]) => {
      const sel = String(call?.data || call?.input || '').slice(0, 10)
      if (sel === '0xdd62ed3e') return word(allowance)
      if (sel === '0x70a08231') return word(1000n * 10n ** 6n)
      if (sel === '0x095ea7b3') return word(1n) // approve() as eth_call: true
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
}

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
  const local = new Map<string, unknown>()
  const session = new Map<string, unknown>()
  let listener: (m: unknown, sender: unknown, reply: (r: any) => void) => void = () => undefined
  const chrome = {
    storage: { local: area(local), session: area(session) },
    alarms: { create: async () => undefined, clear: async () => true, onAlarm: { addListener: () => undefined } },
    runtime: { id: 'qwallet-test', getURL: (p: string) => 'chrome-extension://qwallet-test/' + p, onMessage: { addListener: (f: typeof listener) => (listener = f) }, sendMessage: async () => undefined },
    tabs: { query: async () => [], sendMessage: async () => undefined },
    windows: { create: async () => ({ id: 1 }), update: async () => undefined, remove: async () => undefined, onRemoved: { addListener: () => undefined } }
  }
  const POPUP = { id: 'qwallet-test', url: 'chrome-extension://qwallet-test/popup.html' }
  const send = (msg: Record<string, unknown>, sender: object = POPUP): Promise<{ ok: boolean; result?: any; error?: string }> => new Promise((resolve) => listener(msg, sender, resolve))
  return { chrome, local, session, send }
}

let fake: FakeNet
let x: ReturnType<typeof chromeStub>
const ARB = ['https://arbitrum-one-rpc.publicnode.com', 'https://arb1.arbitrum.io/rpc', 'https://arbitrum.drpc.org']
const MAINNETS_BUT_ARB = core.EVM_CHAINS.filter((c) => !c.testnet && c.id !== 42161).map((c) => c.id)
const form = { from: USDC, to: ETH, amount: '10', slippage: 0.005 }

beforeAll(async () => {
  fake = installFakeNet((r) => {
    if (r.url.startsWith('https://li.quest/v1/quote')) return json(quote)
    if (r.url.startsWith('https://li.quest/v1/status')) return json(new URL(r.url).searchParams.get('fromChain') === '1151111081099710' ? { status: 'DONE', substatus: 'COMPLETED', receiving: { txHash: RECV, chainId: 42161 } } : { status: 'PENDING' })
    if (ARB.some((u) => r.url.startsWith(u))) return arbitrum(r)
    if (SOL_NODES.some((u) => r.url.startsWith(u))) return solana(r)
    // token names for the Solana changes in the preview: none needed here
    if (r.url.startsWith('https://lite-api.jup.ag/tokens/')) return json([])
    if (r.url.startsWith('https://1click.chaindefuser.com/v0/status')) return near ? json(near) : json({ statusCode: 404, message: 'Deposit address not found' }, 404)
    // the background loads the phishing list on its own; not part of this test
    if (r.url.startsWith('https://raw.githubusercontent.com/')) return 'reset'
    return undefined
  })
  x = chromeStub()
  vi.stubGlobal('chrome', x.chrome)
  const e = core.entropyFromWords(ABANDON.split(' '))
  x.local.set('vault', await core.seal(e, 'correct horse', { sol: me.sol.address, evm: me.evm.address, createdAt: '2026-11-13', imported: true }))
  x.local.set('accounts', [{ index: 0, name: 'Wallet 1', sol: me.sol.address, evm: me.evm.address, extra: {} }])
  x.local.set('active', 0)
  x.local.set('settings', { mainnet: false, mainnetEnabled: true, evmChainId: 42161, hiddenChains: MAINNETS_BUT_ARB })
  x.session.set('entropy', core.toB64(e))
  x.session.set('until', Date.now() + 3_600_000)
  await import('../src/background')
}, 60_000)
afterAll(async () => {
  await new Promise((r) => setTimeout(r, 500))
  fake.restore()
  vi.unstubAllGlobals()
})

describe('EVM swap in the background', () => {
  it('test networks: refused', async () => {
    const r = await x.send({ type: 'evmswap:quote', ...form })
    expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/only on mainnet/) })
    x.local.set('settings', { ...(x.local.get('settings') as object), mainnet: true })
  })

  it('a form quote: amounts, minimum, route and fees, as strings for the popup', async () => {
    const r = await x.send({ type: 'evmswap:quote', ...form })
    expect(r.result).toMatchObject({ out: '0.005146', min: '0.00512', toolName: 'SushiSwap Aggregator', crossChain: false, toNetwork: 'Arbitrum' })
    expect(new URL(fake.hits('li.quest/v1/quote').at(-1)!.url).searchParams.get('fromAddress')).toBe(me.evm.address)
  })

  it('a wrong slippage or amount is refused', async () => {
    expect((await x.send({ type: 'evmswap:quote', ...form, slippage: 0.9 })).error).toMatch(/Invalid slippage/)
    expect((await x.send({ type: 'evmswap:quote', ...form, amount: '1.0000001' })).ok).toBe(false)
  })

  let approveId = ''
  it('allowance short: an approval preview for exactly 10 USDC; it needs the password as any spending right', async () => {
    const r = await x.send({ type: 'evmswap:prepare', ...form })
    expect(r.ok).toBe(true)
    const p = r.result.preview
    approveId = p.id
    expect(r.result.step).toBe('approve')
    expect(p).toMatchObject({ kind: 'swap', title: 'Approval for swap', network: 'Arbitrum', chainId: 42161, needPassword: true, passwordReason: expect.stringMatching(/lets someone spend your tokens/), level: 'warn' })
    expect(p.flags.map((f: any) => f.message).join(' ')).toMatch(/up to 10 USDC/)
    expect(p.details[0]).toEqual({ label: 'Approved spender', value: 'LI.FI 0x1231DEB6f5749EF6cE6943a275A1D3E7486F4EaE' })
    expect((await x.send({ type: 'pending', id: p.id })).result).not.toBeNull()
  })

  it('confirm: the password is checked, then the approval is signed and journalled', async () => {
    const before = signed()
    expect((await x.send({ type: 'confirm', id: approveId })).error).toMatch(/lets someone spend your tokens/)
    expect((await x.send({ type: 'confirm', id: approveId, password: 'wrong' })).ok).toBe(false)
    expect(signed()).toBe(before)
    // a wrong password does not consume the preview: the right one still works
    const r = await x.send({ type: 'confirm', id: approveId, password: 'correct horse' })
    expect(r).toMatchObject({ ok: true, result: { kind: 'swap', chainId: 42161, title: 'Approval for 10 USDC for LI.FI', status: 'sent', hash: HASH, explorer: `https://arbiscan.io/tx/${HASH}` } })
    expect(signed()).toBe(before + 1)
    // an EIP-1559 transaction to USDC carrying approve(LI.FI Diamond, 10 USDC)
    const raw = fake.hits('arbitrum', 'eth_sendRawTransaction').at(-1)!.json.params[0] as string
    expect(raw).toMatch(/^0x02/)
    expect(raw.toLowerCase()).toContain('095ea7b3' + '1231deb6f5749ef6ce6943a275a1d3e7486f4eae'.padStart(64, '0') + (10_000_000n).toString(16).padStart(64, '0'))
    expect((x.local.get('journal') as any[])[0]).toMatchObject({ id: approveId, assets: [expect.objectContaining({ symbol: 'USDC', chainId: 42161 })] })
  })

  it('the form waits for the approval to land before the next quote', async () => {
    const r = await x.send({ type: 'evmswap:wait', id: approveId })
    expect(r).toMatchObject({ ok: true, result: 'confirmed' })
    expect((await x.send({ type: 'evmswap:wait', id: 'nope' })).ok).toBe(false)
  })

  it('allowance enough: the swap itself; this node cannot simulate it, so it stays blocked and is never signed', async () => {
    allowance = 10_000_000n
    const before = signed()
    const r = await x.send({ type: 'evmswap:prepare', ...form })
    expect(r.result.step).toBe('swap')
    expect(r.result.preview).toMatchObject({ title: 'Swap', level: 'block' })
    expect((await x.send({ type: 'confirm', id: r.result.preview.id, password: 'correct horse' })).error).toMatch(/Action blocked/)
    expect(signed()).toBe(before)
  })

  it('a forged quote (another contract): a blocked preview, nothing pending', async () => {
    quote = quoteFor()
    quote.transactionRequest.to = '0x000000000000000000000000000000000000bEEF'
    const r = await x.send({ type: 'evmswap:prepare', ...form })
    expect(r.result.preview.level).toBe('block')
    expect(r.result.preview.flags.map((f: any) => f.message).join(' ')).toMatch(/does not go to the LI.FI contract/)
    expect((await x.send({ type: 'pending', id: r.result.preview.id })).result).toBeNull()
    quote = quoteFor()
  })

  it('an expired preview is retired once; a preview already taken (being signed) is not', async () => {
    allowance = 0n
    const p = (await x.send({ type: 'evmswap:prepare', ...form })).result.preview
    expect((await x.send({ type: 'evmswap:retire', id: p.id })).result).toBe(true)
    expect((await x.send({ type: 'evmswap:retire', id: p.id })).result).toBe(false)
    expect((await x.send({ type: 'confirm', id: p.id, password: 'correct horse' })).error).toMatch(/This request expired/)
  })

  it('slippage is kept between openings', async () => {
    expect((await x.send({ type: 'evmswap:slippage' })).result).toBe(0.005)
    await x.send({ type: 'evmswap:slippage', value: 0.01 })
    expect((await x.send({ type: 'evmswap:slippage' })).result).toBe(0.01)
    expect((await x.send({ type: 'evmswap:slippage', value: 2 })).ok).toBe(false)
  })

  it('websites cannot reach any of it', async () => {
    const r = await x.send({ type: 'evmswap:prepare', ...form }, { id: 'qwallet-test', tab: { id: 3 }, url: 'https://evil.example/' })
    expect(r.ok).toBe(false)
  })

  const SOL = swapTokens('solana').find((t) => t.id === 'SOL')!
  const solForm = { from: SOL, to: ETH, amount: '0.5', slippage: 0.005 }
  it('from Solana: a preview of the Solana transaction, the receiver confirmed by NEAR Intents, the arrival a promise', async () => {
    quote = solQuoteFor()
    near = nearFor()
    const r = await x.send({ type: 'evmswap:prepare', ...solForm })
    expect(r.ok).toBe(true)
    const p = r.result.preview
    expect(r.result.step).toBe('swap')
    // the fee the recorded transaction asks for (650 000 CU x 55 732 micro-lamports + 5000), above the fake node's 37 500
    expect(p).toMatchObject({ kind: 'swap', title: 'Transfer to Arbitrum', network: 'Solana', chain: 'solana', level: 'ok', fee: '0.000041226 SOL', changes: [expect.objectContaining({ symbol: 'SOL', amount: '-0.5' })] })
    expect(p.details).toContainEqual({ label: 'You get on Arbitrum', value: '≈ 0.020257 ETH, as promised by the bridge' })
    expect(p.details).toContainEqual({ label: 'Recipient', value: `this wallet ${me.evm.address.slice(0, 6)}…${me.evm.address.slice(-4)}, confirmed by the bridge` })
    expect(p.flags.map((f: any) => f.message).join(' ')).toMatch(/NEAR Intents confirmed the order/)
    expect(p.programs).toEqual(['LI.FI', 'System'])
    expect(p.details).toContainEqual({ label: 'Programs', value: 'LI.FI, System' })
    // the request: from the Solana address to this wallet's own EVM address
    const u = new URL(fake.hits('li.quest/v1/quote').at(-1)!.url)
    expect([u.searchParams.get('fromAddress'), u.searchParams.get('toAddress')]).toEqual([me.sol.address, me.evm.address])

    // confirm: signed with a fresh blockhash, sent to the node, journalled "in transit" with the bridge
    const evmBefore = signed()
    const c = await x.send({ type: 'confirm', id: p.id, password: 'correct horse' })
    expect(c).toMatchObject({ ok: true, result: { kind: 'swap', chain: 'solana', status: 'sent', title: '0.5 SOL to ≈0.020257 ETH (Arbitrum)', bridge: { tool: 'near', fromChain: 1151111081099710, toChain: 42161, toNetwork: 'Arbitrum' } } })
    expect(sentSol).toHaveLength(1)
    const sent = core.parseTransaction(core.fromB64(sentSol[0]))
    const m = core.decodeMessage(sent.message)
    expect(m.recentBlockhash).toBe(FRESH)
    expect(core.b58.encode(sent.signatures[0])).toBe(c.result.hash)
    expect(c.result.explorer).toContain(c.result.hash)
    expect(signed()).toBe(evmBefore) // no EVM transaction at all

    // the Solana transaction lands, LI.FI reports the arrival: the entry is closed with the receiving transaction
    for (let i = 0; i < 40 && (x.local.get('journal') as any[]).find((j) => j.id === p.id)?.status === 'sent'; i++) await new Promise((r) => setTimeout(r, 100))
    expect((x.local.get('journal') as any[]).find((j) => j.id === p.id)).toMatchObject({ status: 'confirmed', dest: { hash: RECV, explorer: `https://arbiscan.io/tx/${RECV}` } })
    const st = new URL(fake.hits('li.quest/v1/status').at(-1)!.url)
    expect([st.searchParams.get('txHash'), st.searchParams.get('fromChain'), st.searchParams.get('toChain')]).toEqual([c.result.hash, '1151111081099710', '42161'])
  })

  it('from Solana, NEAR naming another receiver: a blocked preview, nothing pending, nothing sent', async () => {
    quote = solQuoteFor()
    near = nearFor((r) => (r.quoteResponse.quoteRequest.recipient = '0x000000000000000000000000000000000000bEEF'))
    const before = sentSol.length
    const r = await x.send({ type: 'evmswap:prepare', ...solForm })
    expect(r.result.preview.level).toBe('block')
    expect(r.result.preview.flags.map((f: any) => f.message).join(' ')).toMatch(/to someone else's address/)
    expect((await x.send({ type: 'pending', id: r.result.preview.id })).result).toBeNull()
    expect(sentSol.length).toBe(before)
    quote = quoteFor()
  })

  it('the popup opens the swap from a token with the same key the core uses', () => {
    for (const t of [...swapTokens(42161), ...swapTokens('solana')]) expect(swapFromKey(t)).toBe(swapKey(t))
    // the token screen offers "Swap" only where the swap can give that coin: not Avalanche, not Tron
    expect([swappable({ chain: 'evm', chainId: 42161 }), swappable({ chain: 'solana' }), swappable({ chain: 'evm', chainId: 43114 }), swappable({ chain: 'tron' })]).toEqual([true, true, false, false])
    expect(fake.unexpected).toEqual([])
  })
})
