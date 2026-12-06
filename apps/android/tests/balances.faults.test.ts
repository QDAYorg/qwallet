// The Android app's balance refresh (apps/android/src/wallet.ts `balances`) under slow, failing and garbage networks.
// It is the reference behaviour the extension should match: a network that is slow (over 6 s) or fails keeps its
// last known coins for this refresh instead of dropping to nothing. React Native storage and auth modules are
// replaced by in-memory stubs; every network is a fake. Nothing leaves the machine.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import * as core from '@qwallet/core'
import { installFakeNet, json, Raw, rpcRoute, text, type FakeNet, type Methods, type Reply, type Req } from '../../../packages/core/tests/reliability/helpers/fakeNet'
import { ABANDON, keysOf } from '../../../packages/core/tests/reliability/helpers/phrases'

const storage = new Map<string, string>()
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: async (k: string) => storage.get(k) ?? null, setItem: async (k: string, v: string) => void storage.set(k, v), removeItem: async (k: string) => void storage.delete(k), getAllKeys: async () => [...storage.keys()], multiRemove: async (keys: string[]) => keys.forEach((k) => storage.delete(k)) }
}))
vi.mock('expo-secure-store', () => ({ getItemAsync: async () => null, setItemAsync: async () => undefined, deleteItemAsync: async () => undefined }))
vi.mock('expo-local-authentication', () => ({ authenticateAsync: async () => ({ success: false }), hasHardwareAsync: async () => false, isEnrolledAsync: async () => false }))

const SOL = 1_000_000_000
const me = keysOf(ABANDON, 0)
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const word = (n: bigint) => n.toString(16).padStart(64, '0')

const over: { sol?: (r: Req) => Promise<Reply> | Reply; evm?: Methods; btc?: () => Reply; tron?: (r: Req) => Reply | undefined; ton?: () => Reply } = {}
const sol = rpcRoute({
  getBalance: () => ({ context: { slot: 1 }, value: 3 * SOL }),
  getTokenAccountsByOwner: () => ({ context: { slot: 1 }, value: [] })
})
function network(r: Req): Reply | undefined | Promise<Reply> {
  const u = r.url
  if (u.startsWith('https://api.devnet.solana.com')) return over.sol ? over.sol(r) : sol(r)
  if (u.startsWith('https://ethereum-sepolia-rpc.publicnode.com') || u.startsWith('https://sepolia.drpc.org'))
    return rpcRoute({ eth_getBalance: () => '0xde0b6b3a7640000', eth_call: () => new Raw(json({ jsonrpc: '2.0', id: r.json?.id, error: { code: 3, message: 'execution reverted' } })), ...over.evm })(r)
  if (u.startsWith('https://mempool.space/testnet4/api/address/')) return over.btc ? over.btc() : json({ chain_stats: { funded_txo_sum: 500_000, spent_txo_sum: 0 }, mempool_stats: { funded_txo_sum: 0, spent_txo_sum: 0 } })
  if (u.startsWith('https://nile.trongrid.io/')) {
    const o = over.tron?.(r)
    if (o) return o
    if (u.endsWith('/wallet/getaccount')) return json({ address: r.json.address, balance: 50_000_000, create_time: 1 })
    if (u.endsWith('/wallet/triggerconstantcontract')) return json({ result: { result: true }, energy_used: 935, constant_result: [word(10_000_000n)], transaction: { ret: [{}] } })
  }
  if (u.startsWith('https://testnet.toncenter.com/api/v2/getAddressBalance')) return over.ton ? over.ton() : json({ ok: true, result: '2000000000' })
  return undefined
}

let fake: FakeNet
let wallet: typeof import('../src/wallet')
let store: import('../src/wallet').Store
beforeAll(async () => {
  fake = installFakeNet(network)
  const extra = Object.fromEntries(core.EXTRA_CHAINS.map((c) => [c, { main: core.extraAddress(me.extra, c, false), test: core.extraAddress(me.extra, c, true) }])) as any
  const hiddenChains = core.EVM_CHAINS.filter((c) => c.testnet && c.id !== 11155111).map((c) => c.id) // Sepolia only
  store = { sol: me.sol.address, evm: me.evm.address, extra, active: 0, settings: { mainnet: false, mainnetEnabled: false, limits: {}, customChains: [], hiddenChains, hiddenFamilies: [], appLock: 5, uiScale: 1, hideSmall: false }, book: [], journal: [] }
  storage.set('qwallet.state', JSON.stringify(store)) // what load() reads (it also sets the switched-off chains)
  wallet = await import('../src/wallet')
  await wallet.load()
})
afterAll(async () => {
  await sleep(2000) // slow fake answers still in flight finish against the fake, not the real network
  fake.restore()
})

const bySymbol = (assets: { chain: string; symbol: string; amount: string }[]) => Object.fromEntries(assets.map((a) => [`${a.chain}:${a.symbol}`, a.amount]))
const HEALTHY = { 'solana:SOL': String(3 * SOL), 'evm:ETH': String(10n ** 18n), 'bitcoin:BTC': '500000', 'tron:TRX': '50000000', 'tron:USDT': '10000000', 'ton:TON': '2000000000' }

describe('Android balances: slow or failing networks keep their last coins', () => {
  it('healthy refresh: every network, cached', async () => {
    expect(bySymbol(await wallet.balances(store))).toEqual(HEALTHY)
    expect(bySymbol((await wallet.cachedBalances(store))!)).toEqual(HEALTHY)
  })

  it('Solana slower than 6 s, EVM timing out, Bitcoin garbage, Tron down, TON 500: the last values stay, nothing drops to zero', async () => {
    Object.assign(over, {
      sol: async (r: Req) => (await sleep(7000), sol(r)), // answers, but too late for this refresh
      evm: { eth_getBalance: () => new Raw('timeout') },
      btc: () => text('<html>502 Bad Gateway</html>', 200),
      tron: () => 'timeout',
      ton: () => json({ ok: false, error: 'LITE_SERVER_UNKNOWN' }, 500)
    })
    const t0 = Date.now()
    const out = await wallet.balances(store)
    for (const k of Object.keys(over)) delete (over as any)[k]
    expect(Date.now() - t0).toBeLessThan(6900) // the slow network did not hold the refresh up
    expect(bySymbol(out)).toEqual(HEALTHY)
    expect(bySymbol((await wallet.cachedBalances(store))!)).toEqual(HEALTHY)
  }, 30_000)

  // {"Error": ...} with HTTP 200 is an error, not a real zero: Android must not show or cache 0 TRX, it keeps the
  // last value as for any failing network.
  it('a Tron node answering {"Error": ...} with HTTP 200 keeps the last TRX balance (not 0)', async () => {
    over.tron = (r) => (r.url.endsWith('/wallet/getaccount') ? json({ Error: 'class org.tron.core.exception.StoreException : db closed' }) : undefined) // the token call still works
    const out = bySymbol(await wallet.balances(store))
    delete over.tron
    expect(out['tron:TRX']).toBe(HEALTHY['tron:TRX'])
    expect(bySymbol((await wallet.cachedBalances(store))!)['tron:TRX']).toBe(HEALTHY['tron:TRX'])
  })
})

describe('Android balances: shown as networks answer, kept per wallet', () => {
  it('the fast networks show at once; a slow one keeps its last coins, and its late answer updates the list and the store', async () => {
    await wallet.balances(store)
    // Solana answers 4 SOL now, but only after 7 s
    const four = rpcRoute({ getBalance: () => ({ context: { slot: 1 }, value: 4 * SOL }), getTokenAccountsByOwner: () => ({ context: { slot: 1 }, value: [] }) })
    over.sol = async (r: Req) => (r.json?.method === 'getBalance' ? (await sleep(7000), four(r)) : four(r))
    const seen: { t: number; sol?: string; eth?: string }[] = []
    const t0 = Date.now()
    const out = await wallet.balances(store, { onUpdate: (a) => seen.push({ t: Date.now() - t0, sol: bySymbol(a)['solana:SOL'], eth: bySymbol(a)['evm:ETH'] }) })
    expect(Date.now() - t0).toBeLessThan(6900)
    // the first update came long before the slow network, with its last known coins
    expect(seen[0].t).toBeLessThan(2000)
    expect(seen[0]).toMatchObject({ eth: HEALTHY['evm:ETH'], sol: String(3 * SOL) })
    expect(bySymbol(out)['solana:SOL']).toBe(String(3 * SOL))
    // ...and then the late answer
    for (let i = 0; i < 40 && seen[seen.length - 1].sol !== String(4 * SOL); i++) await sleep(100)
    delete over.sol
    expect(seen[seen.length - 1]).toMatchObject({ sol: String(4 * SOL), eth: HEALTHY['evm:ETH'] })
    expect(bySymbol((await wallet.cachedBalances(store))!)['solana:SOL']).toBe(String(4 * SOL))
  }, 30_000)

  it('never shows another wallet’s list, even under the same wallet number, nor the other network mode’s', async () => {
    const k1 = keysOf(ABANDON, 1)
    const extra1 = Object.fromEntries(core.EXTRA_CHAINS.map((c) => [c, { main: core.extraAddress(k1.extra, c, false), test: core.extraAddress(k1.extra, c, true) }])) as any
    expect(await wallet.cachedBalances(store)).not.toBeNull()
    expect(await wallet.cachedBalances({ ...store, sol: k1.sol.address, evm: k1.evm.address, extra: extra1, active: 0 })).toBeNull()
    expect(await wallet.cachedBalances({ ...store, settings: { ...store.settings, mainnet: true } })).toBeNull()
  })

  it('removing the wallet removes its kept balances, positions and chart data', async () => {
    storage.set('qwallet.portfolio.snaps', '{}')
    storage.set('qwallet.prices.hist.1d', '{}')
    storage.set('qwallet.balances.0.test', '[]') // the store of earlier versions
    await wallet.resetWallet()
    expect([...storage.keys()].filter((k) => /^qwallet\.(vc:|balances|portfolio|prices)/.test(k))).toEqual([])
    expect(storage.has('qwallet.state')).toBe(false)
    expect(await wallet.cachedBalances(store)).toBeNull()
  })
})
