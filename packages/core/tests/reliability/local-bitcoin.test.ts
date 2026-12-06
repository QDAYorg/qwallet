// Bitcoin sends on bitcoind -regtest, through the functions the apps use (multi.ts: extraPrepare -> extraSend ->
// extraStatus, extraBalances). The core speaks the Esplora HTTP API of mempool.space; here those requests are
// answered by a small Esplora stand-in backed by the local node, so the transaction the wallet signs and
// broadcasts is mined on regtest and read back from the node. Skipped when bitcoind is not installed.
import { bech32 } from '@scure/base'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { extraBalances, extraPrepare, extraSend, extraStatus, type BtcPrepared } from '../../src/index'
import { installFakeNet, json, text, type FakeNet } from './helpers/fakeNet'
import { findBinary, freePort, rawRpc, SEARCH, skipNote, startNode, tempDir, waitUntil, type LocalNode } from './helpers/localNode'
import { ABANDON, keysOf } from './helpers/phrases'

const BITCOIND = findBinary('bitcoind', SEARCH.bitcoin, 'QWALLET_BITCOIND')
const why = BITCOIND ? '' : ' — ' + skipNote('bitcoind', 'QWALLET_BITCOIND', 'Install Bitcoin Core (https://bitcoincore.org/en/download/) to run it.')
const ESPLORA = 'https://mempool.space/testnet4/api' // what the core uses for { testnet: true }
const AUTH = 'qwallet:qwallet'
const FEE_RATE = 2 // sat/vB the stand-in recommends
const sats = (btc: number) => BigInt(Math.round(btc * 1e8))

/** The wallet's testnet address (tb1q…) as a regtest address (bcrt1q…): same witness program, other prefix. */
const toRegtest = (a: string) => bech32.encode('bcrt', bech32.decode(a as `${string}1${string}`).words)

describe.skipIf(!BITCOIND)('Bitcoin sends on bitcoind -regtest' + why, () => {
  const net = { testnet: true }
  const me = keysOf(ABANDON, 0).extra
  const you = keysOf(ABANDON, 1).extra
  const from = me.btcTest.address
  const to = you.btcTest.address
  let node: LocalNode
  let url = ''
  let fake: FakeNet
  const call = <T = any>(method: string, params: unknown[] = [], wallet?: string) => rawRpc<T>(wallet ? `${url}/wallet/${wallet}` : url, method, params, AUTH)
  const mine = async (n = 1) => call('generatetoaddress', [n, await call<string>('getnewaddress', [], 'miner')])
  // scantxoutset allows one scan at a time
  let queue = Promise.resolve()
  const scan = (addr: string) => {
    const run = queue.then(() => call<any>('scantxoutset', ['start', [`addr(${toRegtest(addr)})`]]))
    queue = run.then(() => undefined, () => undefined)
    return run
  }

  beforeAll(async () => {
    const [rpcPort, p2pPort] = [await freePort(), await freePort()]
    url = `http://127.0.0.1:${rpcPort}`
    const dir = tempDir('btc')
    node = startNode(BITCOIND!, ['-regtest', `-datadir=${dir}`, `-rpcport=${rpcPort}`, `-port=${p2pPort}`, '-rpcuser=qwallet', '-rpcpassword=qwallet', '-rpcbind=127.0.0.1', '-rpcallowip=127.0.0.1', '-server=1', '-listen=0', '-txindex=1', '-fallbackfee=0.0002', '-printtoconsole=0'], dir)
    await waitUntil(async () => (await call<any>('getblockchaininfo')).chain === 'regtest', 90_000, 'bitcoind', node)
    await call('createwallet', ['miner'])
    await mine(101) // spendable coinbase
    // two coins for the wallet, so the coin selection has something to choose
    await call('sendtoaddress', [toRegtest(from), 0.3], 'miner')
    await call('sendtoaddress', [toRegtest(from), 0.2], 'miner')
    await mine(1)

    // Esplora stand-in on top of the node, for exactly the calls the core makes
    fake = installFakeNet(async (req) => {
      if (!req.url.startsWith(ESPLORA)) return undefined
      const path = req.url.slice(ESPLORA.length)
      let m: RegExpMatchArray | null
      if (path === '/v1/fees/recommended') return json({ fastestFee: FEE_RATE + 1, halfHourFee: FEE_RATE, hourFee: 1, economyFee: 1, minimumFee: 1 })
      if ((m = path.match(/^\/address\/([a-z0-9]+)\/utxo$/))) {
        const r = await scan(m[1])
        return json(r.unspents.map((u: any) => ({ txid: u.txid, vout: u.vout, value: Number(sats(u.amount)), status: { confirmed: true, block_height: u.height } })))
      }
      if ((m = path.match(/^\/address\/([a-z0-9]+)$/))) {
        const r = await scan(m[1])
        const funded = r.unspents.reduce((s: bigint, u: any) => s + sats(u.amount), 0n)
        return json({ address: m[1], chain_stats: { funded_txo_sum: Number(funded), spent_txo_sum: 0, tx_count: r.unspents.length }, mempool_stats: { funded_txo_sum: 0, spent_txo_sum: 0, tx_count: 0 } })
      }
      if (path === '/tx' && req.method === 'POST') {
        try {
          return text(await call<string>('sendrawtransaction', [req.body]))
        } catch (e) {
          return text(String((e as Error).message), 400)
        }
      }
      if ((m = path.match(/^\/tx\/([0-9a-f]{64})\/status$/))) {
        const t = await call<any>('getrawtransaction', [m[1], true]).catch(() => null)
        if (!t) return text('Transaction not found', 404)
        return json(t.confirmations ? { confirmed: true, block_height: (await call<any>('getblockheader', [t.blockhash])).height } : { confirmed: false })
      }
      if ((m = path.match(/^\/tx\/([0-9a-f]{64})\/outspend\/(\d+)$/))) {
        const out = await call<any>('gettxout', [m[1], Number(m[2]), true])
        return json({ spent: !out })
      }
      return undefined
    })
  }, 180_000)
  afterAll(async () => {
    fake?.restore()
    await node?.stop()
  })

  it('to another address: receiver gets the amount, change comes back, fee = inputs - outputs at the asked rate', async () => {
    const [mineBefore] = await extraBalances('bitcoin', net, from)
    expect(mineBefore.amount).toBe(50_000_000n)
    const p = await extraPrepare('bitcoin', net, { from, to, assetId: 'BTC', amount: 35_000_000n })
    const raw = p.raw as BtcPrepared
    expect(raw.feeRate).toBe(FEE_RATE)
    expect(raw.inputs.length).toBe(2) // 0.3 alone is not enough
    expect(raw.change).toBe(50_000_000n - 35_000_000n - p.fee)
    const sent = await extraSend(me, p)
    expect(await extraStatus('bitcoin', net, sent.status)).toBe('pending')
    await mine(1)
    expect(await extraStatus('bitcoin', net, sent.status)).toBe('confirmed')

    // the node's view of the mined transaction
    const t = await call<any>('getrawtransaction', [sent.hash, 2])
    const outs = t.vout.map((o: any) => ({ address: o.scriptPubKey.address, value: sats(o.value) }))
    expect(outs).toEqual([
      { address: toRegtest(to), value: 35_000_000n },
      { address: toRegtest(from), value: raw.change }
    ])
    const inSum = t.vin.reduce((s: bigint, i: any) => s + sats(i.prevout.value), 0n)
    expect(inSum - 35_000_000n - raw.change).toBe(p.fee)
    expect(Number(p.fee) / t.vsize).toBeGreaterThanOrEqual(FEE_RATE)
    expect(Number(p.fee) / t.vsize).toBeLessThan(FEE_RATE * 1.1) // the size estimate is an upper bound, not a wild one
    expect(t.vin.every((i: any) => i.sequence === 0xfffffffd)).toBe(true) // RBF signalled

    const [mineAfter] = await extraBalances('bitcoin', net, from)
    const [yours] = await extraBalances('bitcoin', net, to)
    expect(yours.amount).toBe(35_000_000n)
    expect(mineBefore.amount - mineAfter.amount).toBe(35_000_000n + p.fee)
  })

  it("'max' sends everything minus the fee, without a change output", async () => {
    const youKeys = keysOf(ABANDON, 1).extra
    const p = await extraPrepare('bitcoin', net, { from: to, to: from, assetId: 'BTC', amount: 'max' })
    expect((p.raw as BtcPrepared).change).toBe(0n)
    const sent = await extraSend(youKeys, p)
    await mine(1)
    const t = await call<any>('getrawtransaction', [sent.hash, 2])
    expect(t.vout).toHaveLength(1)
    expect(sats(t.vout[0].value)).toBe(35_000_000n - p.fee)
    const [left] = await extraBalances('bitcoin', net, to)
    expect(left.amount).toBe(0n)
  })

  it('refuses more than the balance and dust, with nothing signed or sent', async () => {
    const posts = fake.log.filter((r) => r.method === 'POST').length
    await expect(extraPrepare('bitcoin', net, { from, to, assetId: 'BTC', amount: 10n * 100_000_000n })).rejects.toThrow(/Not enough BTC/)
    await expect(extraPrepare('bitcoin', net, { from, to, assetId: 'BTC', amount: 100n })).rejects.toThrow(/amount is too small/)
    expect(fake.log.filter((r) => r.method === 'POST').length).toBe(posts)
  })

  it('a double spend of the same coins is rejected by the node and explained', async () => {
    const p = await extraPrepare('bitcoin', net, { from, to, assetId: 'BTC', amount: 1_000_000n })
    await extraSend(me, p)
    // same coins again, a different amount: the node keeps the first one (no fee bump)
    const again = { ...p, amount: 2_000_000n, raw: { ...(p.raw as BtcPrepared), amount: 2_000_000n, change: (p.raw as BtcPrepared).change - 1_000_000n } }
    await expect(extraSend(me, again)).rejects.toThrow(/already used|rejected/)
    await mine(1)
  })
})
