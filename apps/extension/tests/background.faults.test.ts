// The extension's background worker (apps/extension/src/background.ts) driven the way the popup and websites drive
// it, through runtime messages, with chrome.* replaced by an in-memory stub and every network answered by a fake
// that can fail or lie. The signing functions are spied on, so "nothing was signed" is checked directly; a
// healthy send at the end proves the spies see real signatures. No browser, no real network, no windows.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import * as core from '@qwallet/core'
import { installFakeNet, json, Raw, rpcRoute, RpcFail, text, type FakeNet, type Methods, type Reply, type Req } from '../../../packages/core/tests/reliability/helpers/fakeNet'
import { ABANDON, keysOf } from '../../../packages/core/tests/reliability/helpers/phrases'

vi.mock('@qwallet/core', async (importOriginal) => {
  const m = await importOriginal<typeof import('@qwallet/core')>()
  return { ...m, solSign: vi.fn(m.solSign), signAndSendEvm: vi.fn(m.signAndSendEvm), extraSend: vi.fn(m.extraSend), signEvmMessage: vi.fn(m.signEvmMessage), signEvmTypedData: vi.fn(m.signEvmTypedData) }
})
const signers = () => [core.solSign, core.signAndSendEvm, core.extraSend, core.signEvmMessage, core.signEvmTypedData].map((f) => (f as any).mock.calls.length)

/* ---------------- chrome.* stub ---------------- */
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

/* ---------------- the networks the testnet mode talks to ---------------- */
const SOL = 1_000_000_000
const me = keysOf(ABANDON, 0)
const you = keysOf(ABANDON, 1)
const BH = core.b58.encode(new Uint8Array(32).fill(9))
const accountsOnChain: Record<string, { lamports: number; owner: string }> = { [me.sol.address]: { lamports: 3 * SOL, owner: core.SYSTEM_PROGRAM }, [you.sol.address]: { lamports: SOL, owner: core.SYSTEM_PROGRAM } }
/** Account states after the transaction's System transfers (the fee is not taken: the wallet allows for that). */
function simulateTransfers(txB64: string) {
  const after = structuredClone(accountsOnChain)
  const m = core.decodeMessage(core.parseTransaction(core.fromB64(txB64)).message)
  for (const ins of m.instructions) {
    if (m.accountKeys[ins.programIdIndex] !== core.SYSTEM_PROGRAM || core.readU32(ins.data, 0) !== 2) continue
    const lamports = Number(core.readU64(ins.data, 4))
    const [from, to] = [m.accountKeys[ins.accounts[0]], m.accountKeys[ins.accounts[1]]]
    after[from] = { ...after[from], lamports: after[from].lamports - lamports }
    after[to] = { lamports: (after[to]?.lamports ?? 0) + lamports, owner: core.SYSTEM_PROGRAM }
  }
  return after
}
const wire = (a?: { lamports: number; owner: string }) => (a ? { lamports: a.lamports, owner: a.owner, executable: false, rentEpoch: 0, space: 0, data: ['', 'base64'] } : null)

/** Per-network overrides, switched by the tests: a fault or a lie for the next requests. */
const over: { sol?: Methods; evm?: Methods; btc?: (r: Req) => Reply; tron?: (r: Req) => Reply; ton?: (r: Req) => Reply; llama?: (r: Req) => Reply } = {}
const solMethods = (): Methods => ({
  getBalance: ([a]) => ({ context: { slot: 1 }, value: accountsOnChain[a]?.lamports ?? 0 }),
  getTokenAccountsByOwner: () => ({ context: { slot: 1 }, value: [] }),
  getMultipleAccounts: ([keys]) => ({ context: { slot: 1 }, value: keys.map((k: string) => wire(accountsOnChain[k])) }),
  getAccountInfo: ([k]) => ({ context: { slot: 1 }, value: wire(accountsOnChain[k]) }),
  getLatestBlockhash: () => ({ context: { slot: 1 }, value: { blockhash: BH, lastValidBlockHeight: 1000 } }),
  getFeeForMessage: () => ({ context: { slot: 1 }, value: 5000 }),
  getRecentPrioritizationFees: () => [],
  simulateTransaction: ([tx, cfg]) => {
    // System transfers are applied, as a real node would (the wallet checks plain transfers against the instructions)
    const after = simulateTransfers(tx)
    return { context: { slot: 1 }, value: { err: null, logs: [], unitsConsumed: 450, accounts: cfg?.accounts ? cfg.accounts.addresses.map((k: string) => wire(after[k])) : null } }
  },
  sendTransaction: ([tx]) => core.b58.encode(core.parseTransaction(core.fromB64(tx)).signatures[0]),
  getSignatureStatuses: () => ({ context: { slot: 1 }, value: [{ confirmationStatus: 'confirmed', err: null }] }),
  getBlockHeight: () => 10,
  ...over.sol
})
const evmMethods = (): Methods => ({
  eth_chainId: () => '0xaa36a7',
  eth_getBalance: () => '0xde0b6b3a7640000', // 1 ETH
  eth_getCode: () => '0x',
  eth_call: () => new RpcFail(3, 'execution reverted'),
  eth_simulateV1: () => new RpcFail(-32601, 'the method eth_simulateV1 does not exist'),
  eth_estimateGas: () => '0x5208',
  eth_maxPriorityFeePerGas: () => '0x3b9aca00',
  eth_getBlockByNumber: () => ({ number: '0x10', hash: '0x' + '11'.repeat(32), parentHash: '0x' + '22'.repeat(32), timestamp: '0x6553f100', baseFeePerGas: '0x3b9aca00', gasLimit: '0x1c9c380', gasUsed: '0x0', transactions: [] }),
  eth_getTransactionCount: () => '0x0',
  eth_sendRawTransaction: () => '0x' + 'ab'.repeat(32),
  ...over.evm
})
const word = (n: bigint) => n.toString(16).padStart(64, '0')
function network(r: Req): Reply | undefined | Promise<Reply> {
  const u = r.url
  if (u.startsWith('https://api.devnet.solana.com')) return rpcRoute(solMethods())(r)
  if (u.startsWith('https://ethereum-sepolia-rpc.publicnode.com') || u.startsWith('https://sepolia.drpc.org') || u.startsWith('https://ethereum-rpc.publicnode.com') || u.startsWith('https://eth.drpc.org')) return rpcRoute(evmMethods())(r)
  if (u.startsWith('https://mempool.space/testnet4/api/address/')) return over.btc ? over.btc(r) : json({ chain_stats: { funded_txo_sum: 500_000, spent_txo_sum: 0 }, mempool_stats: { funded_txo_sum: 0, spent_txo_sum: 0 } })
  if (u.startsWith('https://nile.trongrid.io/')) {
    if (over.tron) return over.tron(r)
    if (u.endsWith('/wallet/getaccount')) return json({ address: r.json.address, balance: 50_000_000, create_time: 1 })
    if (u.endsWith('/wallet/triggerconstantcontract')) return json({ result: { result: true }, energy_used: 935, constant_result: [word(10_000_000n)], transaction: { ret: [{}] } })
  }
  if (u.startsWith('https://testnet.toncenter.com/api/v2/getAddressBalance')) return over.ton ? over.ton(r) : json({ ok: true, result: '2000000000' })
  if (u.startsWith('https://coins.llama.fi/')) return over.llama ? over.llama(r) : json({ coins: {} })
  return undefined
}

let fake: FakeNet
let x: ReturnType<typeof chromeStub>
const TESTNET_HIDDEN = core.EVM_CHAINS.filter((c) => c.testnet && c.id !== 11155111).map((c) => c.id) // keep Sepolia only
const SITE = { id: 'qwallet-test', tab: { id: 7 }, url: 'https://evil.example/app' }

beforeAll(async () => {
  fake = installFakeNet(network)
  x = chromeStub()
  vi.stubGlobal('chrome', x.chrome)
  const e = core.entropyFromWords(ABANDON.split(' '))
  const extra = Object.fromEntries(core.EXTRA_CHAINS.map((c) => [c, { main: core.extraAddress(me.extra, c, false), test: core.extraAddress(me.extra, c, true) }]))
  x.local.set('accounts', [{ index: 0, name: 'Wallet 1', sol: me.sol.address, evm: me.evm.address, extra }])
  x.local.set('active', 0)
  x.local.set('settings', { mainnet: false, mainnetEnabled: false, evmChainId: 11155111, hiddenChains: TESTNET_HIDDEN })
  x.local.set('sites', { 'https://evil.example': { solana: true, evm: true, at: 1 } })
  x.session.set('entropy', core.toB64(e))
  x.session.set('until', Date.now() + 3_600_000)
  await import('../src/background')
})
afterAll(async () => {
  await new Promise((r) => setTimeout(r, 1500)) // let the background's confirmation loop finish against the fake
  fake.restore()
  vi.unstubAllGlobals()
})

const bySymbol = (assets: any[]) => Object.fromEntries(assets.map((a) => [`${a.chain}:${a.symbol}`, a.amount]))
const approvalId = async (before: number) => {
  for (let i = 0; i < 200 && x.windows.length === before; i++) await new Promise((r) => setTimeout(r, 25))
  return x.windows.at(-1)!.split('#/approve/')[1]
}

describe('extension background: balances when networks fail', () => {
  it('healthy refresh: every network, cached for the next popup open', async () => {
    const r = await x.send({ type: 'balances' })
    expect(r.ok).toBe(true)
    expect(bySymbol(r.result)).toEqual({ 'solana:SOL': String(3 * SOL), 'evm:ETH': String(10n ** 18n), 'bitcoin:BTC': '500000', 'tron:TRX': '50000000', 'tron:USDT': '10000000', 'ton:TON': '2000000000' })
    expect(bySymbol(x.local.get('balances:0:test') as any[])).toEqual(bySymbol(r.result))
  })

  // A network that fails keeps its last coins in the list and the cache, it does not vanish.
  it('a network that times out or answers garbage keeps its last known coins in the list and the cache (as on Android)', async () => {
    const healthy = bySymbol(x.local.get('balances:0:test') as any[])
    Object.assign(over, {
      sol: { getBalance: () => new Raw('timeout'), getTokenAccountsByOwner: () => new Raw('timeout') },
      evm: { eth_getBalance: () => new Raw('timeout') },
      btc: () => text('<html>502 Bad Gateway</html>', 200),
      tron: () => 'timeout',
      ton: () => json({ ok: false, error: 'LITE_SERVER_UNKNOWN' }, 500)
    })
    const r = await x.send({ type: 'balances' })
    for (const k of Object.keys(over)) delete (over as any)[k]
    expect(r.ok).toBe(true)
    expect(bySymbol(r.result)).toEqual(healthy) // the last known 3 SOL, 1 ETH, ... stay
    expect(bySymbol(x.local.get('balances:0:test') as any[])).toEqual(healthy) // and the next popup open starts from them
  })
})

describe('extension background: nothing is signed when a check fails', () => {
  it('SOL send whose simulation fails: no preview, no signature, no broadcast', async () => {
    const before = signers()
    over.sol = { simulateTransaction: () => ({ context: { slot: 1 }, value: { err: { InstructionError: [0, { Custom: 1 }] }, logs: ['Program log: insufficient lamports'] } }) }
    const r = await x.send({ type: 'prepareSend', chain: 'solana', asset: 'SOL', amount: '0.1', to: you.sol.address })
    delete over.sol
    expect(r.ok).toBe(false)
    expect(signers()).toEqual(before)
    expect(fake.hits('devnet', 'sendTransaction')).toHaveLength(0)
  })

  it('SOL send whose preview simulation fails: the preview is "block" and confirm is refused', async () => {
    const before = signers()
    over.sol = { simulateTransaction: ([, cfg]) => (cfg?.accounts ? { context: { slot: 1 }, value: { err: { InstructionError: [1, 'ProgramFailedToComplete'] }, logs: [] } } : { context: { slot: 1 }, value: { err: null, unitsConsumed: 450 } }) }
    const p = await x.send({ type: 'prepareSend', chain: 'solana', asset: 'SOL', amount: '0.1', to: you.sol.address })
    delete over.sol
    expect(p.ok).toBe(true)
    expect(p.result.level).toBe('block')
    const c = await x.send({ type: 'confirm', id: p.result.id })
    expect(c).toMatchObject({ ok: false, error: 'Action blocked' })
    expect(signers()).toEqual(before)
    expect(fake.hits('devnet', 'sendTransaction')).toHaveLength(0)
  })

  it('EVM send the node cannot simulate or call: "block", confirm refused, no eth_sendRawTransaction', async () => {
    const before = signers()
    const p = await x.send({ type: 'prepareSend', chain: 'evm', asset: 'native', amount: '0.01', to: you.evm.address })
    expect(p.ok).toBe(true)
    expect(p.result.level).toBe('block')
    expect((await x.send({ type: 'confirm', id: p.result.id })).ok).toBe(false)
    expect(signers()).toEqual(before)
    expect(fake.log.filter((q) => q.json?.method === 'eth_sendRawTransaction')).toHaveLength(0)
  })

  it('a look-alike of an address-book entry is blocked before any simulation', async () => {
    const real = keysOf(ABANDON, 5).evm.address.toLowerCase()
    x.local.set('book', [{ id: 'b1', chain: 'evm', address: real, label: 'Exchange', at: 1 }])
    const twin = real.slice(0, 6) + 'f'.repeat(32) + real.slice(-4) // same first 4 and last 4 hex digits
    const before = signers()
    const p = await x.send({ type: 'prepareSend', chain: 'evm', asset: 'native', amount: '0.01', to: twin })
    x.local.delete('book')
    expect(p.result.level).toBe('block')
    expect(p.result.to.verdict.code).toBe('lookalike')
    expect((await x.send({ type: 'confirm', id: p.result.id })).ok).toBe(false)
    expect(signers()).toEqual(before)
  })

  it('a website transaction that hands the wallet to another program (Assign) is blocked although the simulation says "fine"', async () => {
    const before = signers()
    const assign = { programId: core.SYSTEM_PROGRAM, keys: [{ pubkey: me.sol.address, isSigner: true, isWritable: true }], data: Uint8Array.from([1, 0, 0, 0, ...core.b58.decode(you.sol.address)]) }
    const msg = core.compileMessage(me.sol.address, [assign], BH)
    const tx = core.toB64(core.serializeTransaction([new Uint8Array(64)], msg))
    const n = x.windows.length
    const site = x.send({ type: 'dapp', chain: 'solana', method: 'signAndSendTransaction', params: { transaction: tx } }, SITE)
    const id = await approvalId(n)
    const preview = (await x.send({ type: 'pending', id })).result
    expect(preview.level).toBe('block')
    expect(preview.flags).toContainEqual(expect.objectContaining({ level: 'block', code: 'assign' }))
    expect((await x.send({ type: 'confirm', id })).ok).toBe(false)
    await x.send({ type: 'reject', id })
    expect(await site).toMatchObject({ ok: false, code: 4001 })
    expect(signers()).toEqual(before)
  })

  it('a website asking for an unlimited token approval is blocked', async () => {
    const before = signers()
    const data = '0x095ea7b3' + you.evm.address.slice(2).toLowerCase().padStart(64, '0') + 'f'.repeat(64)
    const n = x.windows.length
    const site = x.send({ type: 'dapp', chain: 'evm', method: 'eth_sendTransaction', params: [{ from: me.evm.address, to: '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238', data }] }, SITE)
    const id = await approvalId(n)
    expect((await x.send({ type: 'pending', id })).result.flags).toContainEqual(expect.objectContaining({ level: 'block', code: 'unlimited-approve' }))
    expect((await x.send({ type: 'confirm', id })).ok).toBe(false)
    await x.send({ type: 'reject', id })
    expect((await site).ok).toBe(false)
    expect(signers()).toEqual(before)
  })

  it('control: a healthy SOL send is signed once and broadcast once (the spies above do see signatures)', async () => {
    const before = signers()
    const p = await x.send({ type: 'prepareSend', chain: 'solana', asset: 'SOL', amount: '0.1', to: you.sol.address })
    expect(p.result.level).not.toBe('block')
    const c = await x.send({ type: 'confirm', id: p.result.id })
    expect(c.ok).toBe(true)
    expect(signers()[0]).toBe(before[0] + 1)
    expect(fake.hits('devnet', 'sendTransaction')).toHaveLength(1)
  })
})

describe('extension background: mainnet totals when the price API misbehaves', () => {
  // One malformed price entry gives no USD value for that coin, and does not fail the whole refresh.
  it('one malformed entry in the price answer: the refresh works, the coin just has no USD value', async () => {
    const s = x.local.get('settings') as object
    x.local.set('settings', { ...s, mainnet: true, mainnetEnabled: true, hiddenFamilies: ['solana', 'bitcoin', 'tron', 'ton', 'zcash'], hiddenChains: core.EVM_CHAINS.filter((c) => !c.testnet && c.id !== 1).map((c) => c.id) })
    over.llama = () => json({ coins: { 'coingecko:ethereum': null } })
    const r = await x.send({ type: 'balances' })
    delete over.llama
    x.local.set('settings', s)
    expect(r.ok).toBe(true)
    const eth = r.result.find((a: any) => a.chain === 'evm' && a.symbol === 'ETH')
    expect(eth.amount).toBe(String(10n ** 18n))
    expect(eth.usd).toBeUndefined()
  })
})

/* ---------------- website requests ---------------- */
describe('extension background: website requests are capped, bound to the wallet and asked one at a time', () => {
  const PASSWORD = 'audit-password-1'
  const site = (method: string, params: unknown, chain = 'evm', sender: object = SITE) => x.send({ type: 'dapp', chain, method, params }, sender)
  const hex = (s: string) => '0x' + Buffer.from(s, 'utf8').toString('hex')
  beforeAll(async () => {
    x.local.set('vault', await core.seal(core.entropyFromWords(ABANDON.split(' ')), PASSWORD, { sol: me.sol.address, evm: me.evm.address, createdAt: '', imported: true }))
  })

  it('plain http sites other than this computer are refused (as on Android); localhost works', async () => {
    expect(await site('eth_chainId', [], 'evm', { ...SITE, url: 'http://evil.example/app' })).toMatchObject({ ok: false, code: 4100 })
    expect(await site('eth_chainId', [], 'evm', { ...SITE, url: 'http://127.0.0.1:5173/' })).toMatchObject({ ok: true, result: '0xaa36a7' })
  })

  it('personal_sign: a lone address is refused (not a signature over "undefined"), another address is refused, no window opens', async () => {
    const n = x.windows.length
    expect(await site('personal_sign', [you.evm.address])).toMatchObject({ ok: false, code: -32602 })
    expect(await site('personal_sign', [hex('hi'), you.evm.address])).toMatchObject({ ok: false, code: 4100 })
    expect(x.windows.length).toBe(n)
  })

  it('a long message is shown whole (not cut at 4000), and a second request from the same site waits its turn (4001)', async () => {
    const before = signers()
    const n = x.windows.length
    const first = site('personal_sign', [hex('A'.repeat(6000)), me.evm.address])
    const id = await approvalId(n)
    expect((await x.send({ type: 'pending', id })).result.message).toHaveLength(6000)
    expect(await site('personal_sign', [hex('again'), me.evm.address])).toMatchObject({ ok: false, code: 4001 })
    expect(x.windows.length).toBe(n + 1) // no second window
    await x.send({ type: 'reject', id })
    expect(await first).toMatchObject({ ok: false, code: 4001 })
    // the site may ask again once the first request is answered
    const again = site('personal_sign', [hex('B'), me.evm.address])
    const id2 = await approvalId(n + 1)
    await x.send({ type: 'reject', id: id2 })
    expect((await again).code).toBe(4001)
    expect(signers()).toEqual(before)
  })

  it('oversized payloads are refused before decoding: a Solana message over 64 KB, a transaction over 1232 bytes, calldata over 128 KB', async () => {
    expect(await site('signMessage', { message: core.toB64(new Uint8Array(64 * 1024 + 1)) }, 'solana')).toMatchObject({ ok: false, code: -32602 })
    expect(await site('signTransaction', { transaction: core.toB64(new Uint8Array(2000)) }, 'solana')).toMatchObject({ ok: false, code: -32602 })
    expect(await site('eth_sendTransaction', [{ from: me.evm.address, to: you.evm.address, data: '0x' + '00'.repeat(128 * 1024 + 1) }])).toMatchObject({ ok: false, code: -32602 })
    expect(await site('eth_signTypedData_v4', [me.evm.address, JSON.stringify({ primaryType: 'X', types: {}, domain: {}, message: { a: 'a'.repeat(100 * 1024) } })])).toMatchObject({ ok: false, code: -32602 })
  })

  it('wallet_switchEthereumChain asks in the window; the network changes only after "Switch"', async () => {
    const s = x.local.get('settings') as any
    x.local.set('settings', { ...s, hiddenChains: s.hiddenChains.filter((id: number) => id !== 84532) }) // Base Sepolia on
    expect(await site('wallet_switchEthereumChain', [{ chainId: '0xaa36a7' }])).toMatchObject({ ok: true, result: null }) // already there
    expect(await site('wallet_switchEthereumChain', [{ chainId: '0x14a34' }], 'evm', { ...SITE, url: 'https://other.example/' })).toMatchObject({ ok: false, code: 4100 }) // not connected
    const n = x.windows.length
    const switching = site('wallet_switchEthereumChain', [{ chainId: '0x14a34' }])
    const id = await approvalId(n)
    const p = (await x.send({ type: 'pending', id })).result
    expect(p).toMatchObject({ kind: 'network', network: 'Base Sepolia' })
    expect((x.local.get('settings') as any).evmChainId ?? 11155111).toBe(11155111) // nothing changed yet
    expect((await x.send({ type: 'confirm', id })).ok).toBe(true)
    expect(await switching).toMatchObject({ ok: true, result: null })
    expect((x.local.get('settings') as any).evmChainId).toBe(84532)
    x.local.set('settings', s)
  })

  it('a Permit signature needs the password, like an approve; a wrong or missing password signs nothing', async () => {
    const before = signers()
    const n = x.windows.length
    const typed = { primaryType: 'Permit', types: { Permit: [{ name: 'owner', type: 'address' }, { name: 'spender', type: 'address' }, { name: 'value', type: 'uint256' }, { name: 'nonce', type: 'uint256' }, { name: 'deadline', type: 'uint256' }] }, domain: { name: 'USD Coin', version: '2', chainId: 11155111, verifyingContract: '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238' }, message: { owner: me.evm.address, spender: you.evm.address, value: '1000000', nonce: '0', deadline: '1900000000' } }
    over.evm = { eth_call: ([call]) => (String(call?.data || call?.input).startsWith('0x70a08231') ? '0x' + word(10_000_000n) : new RpcFail(3, 'execution reverted')) } // 10 USDC
    const signing = site('eth_signTypedData_v4', [me.evm.address, JSON.stringify(typed)])
    const id = await approvalId(n)
    delete over.evm
    const p = (await x.send({ type: 'pending', id })).result
    expect(p.level).toBe('warn')
    expect(p.details).toContainEqual({ label: 'Amount', value: 'up to 1 USDC' })
    expect(p.needPassword).toBe(true)
    expect(p.passwordReason).toMatch(/lets someone spend your tokens/)
    expect(p.details).toContainEqual({ label: 'Approved spender', value: you.evm.address })
    expect((await x.send({ type: 'confirm', id })).ok).toBe(false)
    expect(await x.send({ type: 'confirm', id, password: 'wrong-password' })).toMatchObject({ ok: false, error: 'Wrong password' })
    expect(signers()).toEqual(before)
    await x.send({ type: 'reject', id })
    expect((await signing).ok).toBe(false)
  })

  it('a custom Solana RPC and a new network need the password; the RPC is never asked before that', async () => {
    expect(await x.send({ type: 'settings', patch: { solMainRpc: 'https://evil-rpc.example/' } })).toMatchObject({ ok: false, error: expect.stringMatching(/needs your password/) })
    expect(await x.send({ type: 'chain:add', rpc: 'https://evil-rpc.example/', name: 'Evil' })).toMatchObject({ ok: false, error: expect.stringMatching(/needs your password/) })
    expect(fake.hits('evil-rpc.example')).toHaveLength(0)
    expect((x.local.get('settings') as any).solMainRpc).toBeUndefined()
    const ok = await x.send({ type: 'settings', patch: { solMainRpc: 'https://good-rpc.example/' }, password: PASSWORD })
    expect(ok.ok).toBe(true)
    expect((x.local.get('settings') as any).solMainRpc).toBe('https://good-rpc.example/')
    expect((await x.send({ type: 'settings', patch: { solMainRpc: undefined } })).ok).toBe(true) // back to the default: no password
  })
})

describe('extension background: the EVM connector answers dApps the standard way (checked against Uniswap)', () => {
  const site = (method: string, params: unknown, sender: object = SITE) => x.send({ type: 'dapp', chain: 'evm', method, params }, sender) as Promise<{ ok: boolean; result?: any; error?: string; code?: number; data?: string }>
  const STRANGER = { ...SITE, url: 'https://reads.example/' }
  // Error("Too little received"), the way a router reverts
  const REVERT = '0x08c379a0' + word(32n) + word(19n) + Buffer.from('Too little received').toString('hex').padEnd(64, '0')

  it('a read from a site that is not connected is answered (as MetaMask does); signing still needs the connection', async () => {
    expect(await site('eth_getBalance', [me.evm.address, 'latest'], STRANGER)).toMatchObject({ ok: true, result: '0xde0b6b3a7640000' })
    expect(await site('personal_sign', ['0x6869', me.evm.address], STRANGER)).toMatchObject({ ok: false, code: 4100 })
  })

  it('a reverted eth_call keeps code 3 and its revert data; the node and the request are not in the message', async () => {
    over.evm = { eth_call: (_p, req) => new Raw(json({ jsonrpc: '2.0', id: req.json?.id, error: { code: 3, message: 'execution reverted: Too little received', data: REVERT } })) }
    const r = await site('eth_call', [{ to: '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238', data: '0x12345678' }, 'latest'])
    over.evm = undefined
    expect(r).toMatchObject({ ok: false, code: 3, data: REVERT, error: 'execution reverted: Too little received' })
    expect(r.error).not.toMatch(/publicnode|drpc|http|Request body/)
  })

  it('a node that does not answer: -32603 in plain words', async () => {
    over.evm = { eth_estimateGas: () => new Raw('reset') }
    const r = await site('eth_estimateGas', [{ from: me.evm.address, to: you.evm.address }])
    over.evm = undefined
    expect(r).toMatchObject({ ok: false, code: -32603, error: 'The network node did not respond: try again' })
  })

  it('permissions in the EIP-2255 shape; wallet_revokePermissions disconnects the site', async () => {
    const sites = structuredClone(x.local.get('sites'))
    const perm = await site('wallet_getPermissions', [])
    expect(perm.result).toEqual([{ invoker: 'https://evil.example', parentCapability: 'eth_accounts', caveats: [{ type: 'restrictReturnedAccounts', value: [me.evm.address] }], date: expect.any(Number) }])
    expect(await site('wallet_revokePermissions', [{ eth_accounts: {} }])).toMatchObject({ ok: true, result: null })
    expect((x.local.get('sites') as any)['https://evil.example'].evm).toBeUndefined()
    expect(await site('eth_accounts', [])).toMatchObject({ ok: true, result: [] })
    expect(await site('wallet_getPermissions', [])).toMatchObject({ ok: true, result: [] })
    x.local.set('sites', sites)
  })
})
