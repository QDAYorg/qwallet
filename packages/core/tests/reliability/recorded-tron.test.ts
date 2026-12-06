// Tron has no simple local chain, so its transfers are built against recorded java-tron HTTP API answers
// (same shapes as TronGrid / a Nile node). The reference blocks and clock are the ones a Nile node used on
// 2026-11-12 to build two transactions (pinned in tron.test.ts): our prepare must produce those exact bytes.
// Then the same flow with lying, failing and malformed answers. No real network: everything goes to a fake.
import { sha256 } from '@noble/hashes/sha2.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { extraBalances, extraPrepare, extraSend, extraStatus } from '../../src/index'
import { fromHex, toHex } from '../../src/bytes'
import { tronBalances, tronBroadcast, tronPrepareTransfer, tronSign, tronSigner, type TronNet } from '../../src/tron/index'
import { installFakeNet, json, type FakeNet, type Req, type Reply } from './helpers/fakeNet'
import { ABANDON, keysOf } from './helpers/phrases'

const FROM = 'TUEZSdKsoDHQMeZwihtdoBiN46zxhGWYdH' // abandon…about, m/44'/195'/0'/0/0 (LedgerHQ/app-tron README)
const TO = 'TSeJkUh4Qv67VNFwY8LaAxERygNdy6NQZK' // same phrase, m/44'/195'/0'/0/1
const NILE_USDT = 'TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf'
// built by a Nile java-tron node, never signed or broadcast (copied from tron.test.ts)
const NODE_TRX = {
  blockID: '0000000000a6a732bfd099d3aca8c38500112233445566778899aabbccddeeff', // number 10921778: ref bytes a732, ref hash bfd099d3aca8c385
  blockTime: 1794510099000 - 300_000, // expiration = block time + 5 min
  now: 1794510041919,
  rawDataHex:
    '0a02a7322208bfd099d3aca8c38540b8a48c899d345a67080112630a2d747970652e676f6f676c65617069732e636f6d2f70726f746f636f6c2e5472616e73666572436f6e747261637412320a1541c8599111f29c1e1e061265b4af93ea1f274ad78a121541b6e708a39781c96bd399c7657780ff9fe9f052a818c0843d70bfe688899d34',
  txID: '8587c2ce7b8732b64c43f4366ee14dd727a56ca2602776285516f83ef64e7171'
}
const NODE_TRC20 = {
  blockID: '0000000000a6a733ba2c773270a52bd8ffeeddccbbaa99887766554433221100',
  blockTime: 1794510102000 - 300_000,
  now: 1794510042567,
  rawDataHex:
    '0a02a7332208ba2c773270a52bd840f0bb8c899d345aae01081f12a9010a31747970652e676f6f676c65617069732e636f6d2f70726f746f636f6c2e54726967676572536d617274436f6e747261637412740a1541c8599111f29c1e1e061265b4af93ea1f274ad78a121541eca9bc828a3005b9a3b909f2cc5c2a54794de05f2244a9059cbb000000000000000000000000b6e708a39781c96bd399c7657780ff9fe9f052a8000000000000000000000000000000000000000000000000000000000016e36070c7eb88899d3490018087a70e',
  txID: '88784652714782cf480e1fc82e2c163a891d8567002a0c732d61b4bac0d0efe4'
}
const word = (n: bigint) => n.toString(16).padStart(64, '0')

/** A recorded Tron node. `over` replaces single endpoints (by path) to inject a fault or a lie. */
function tronNode(o: { block: { blockID: string; blockTime: number }; trx?: number; usdt?: bigint; energy?: number; required?: number; freeNetUsed?: number; recipientExists?: boolean }, over: Record<string, (r: Req) => Reply> = {}) {
  const number = Number(BigInt('0x' + o.block.blockID.slice(0, 16)))
  const routes: Record<string, (r: Req) => Reply> = {
    '/wallet/getnowblock': () => json({ blockID: o.block.blockID, block_header: { raw_data: { number, txTrieRoot: '0'.repeat(64), witness_address: '41' + '0'.repeat(40), parentHash: '0'.repeat(64), version: 31, timestamp: o.block.blockTime }, witness_signature: '00' } }),
    '/wallet/getchainparameters': () =>
      json({ chainParameter: [{ key: 'getTransactionFee', value: 1000 }, { key: 'getEnergyFee', value: 100 }, { key: 'getCreateAccountFee', value: 100000 }, { key: 'getCreateNewAccountFeeInSystemContract', value: 1000000 }, { key: 'getCreateNewAccountBandwidthRate', value: 1 }, { key: 'getMaxFeeLimit', value: 15000000000 }] }),
    '/wallet/getaccount': (r) =>
      r.json.address === FROM ? json({ address: FROM, balance: o.trx ?? 50_000_000, create_time: 1700000000000, net_window_size: 28800000 }) : o.recipientExists === false ? json({}) : json({ address: r.json.address, balance: 1, create_time: 1700000000000 }),
    '/wallet/getaccountresource': () => json({ freeNetLimit: 600, freeNetUsed: o.freeNetUsed ?? 0, TotalNetLimit: 43200000000, TotalEnergyLimit: 180000000000 }),
    '/wallet/triggerconstantcontract': (r) =>
      r.json.function_selector === 'balanceOf(address)'
        ? json({ result: { result: true }, energy_used: 935, constant_result: [word(o.usdt ?? 10_000_000n)], transaction: { ret: [{}] } })
        : json({ result: { result: true }, energy_used: o.energy ?? 64285, constant_result: [word(1n)], transaction: { ret: [{}] } }),
    '/wallet/estimateenergy': () => json({ result: { result: true }, energy_required: o.required ?? 250000 }),
    '/wallet/broadcasthex': (r) => json({ result: true, txid: lastBroadcastTxid(r) }),
    '/wallet/gettransactioninfobyid': (r) => json({ id: r.json.value, blockNumber: number + 1, receipt: { result: 'SUCCESS' } }),
    '/walletsolidity/gettransactioninfobyid': (r) => json({ id: r.json.value }),
    ...over
  }
  return (r: Req): Reply | undefined => {
    if (!/^https?:\/\/(nile\.trongrid\.io|tron-\w+\.fake)\//.test(r.url)) return undefined
    const route = routes[new URL(r.url).pathname]
    return route ? route(r) : undefined
  }
}
/** txID of a broadcast transaction, as a node computes it: sha256 of raw_data, field 1 of the protobuf Transaction. */
function lastBroadcastTxid(r: Req) {
  const b = fromHex(r.json.transaction)
  if (b[0] !== 0x0a) throw new Error('not a Transaction')
  let len = 0
  let i = 1
  for (let shift = 0; ; shift += 7) {
    const x = b[i++]
    len |= (x & 0x7f) << shift
    if (!(x & 0x80)) break
  }
  return toHex(sha256(b.slice(i, i + len)))
}

let fake: FakeNet
let api = 0
const fresh = (): TronNet => ({ testnet: true, api: `http://tron-${++api}.fake` }) // own rate limiter and parameter cache per test
const key = () => keysOf(ABANDON, 0).extra.tron.key
const broadcasts = () => fake.log.filter((r) => r.url.endsWith('/wallet/broadcasthex'))

beforeEach(() => vi.useFakeTimers({ toFake: ['Date'] }))
afterEach(() => {
  fake?.restore()
  vi.useRealTimers()
})

describe('Tron against recorded node answers', () => {
  it('the phrase gives the published Tron address', () => {
    expect(keysOf(ABANDON, 0).extra.tron.address).toBe(FROM)
  })

  it('TRX: prepare builds byte-for-byte what the node built; signs, broadcasts the same bytes, status confirmed', async () => {
    vi.setSystemTime(NODE_TRX.now)
    fake = installFakeNet(tronNode({ block: NODE_TRX }))
    const net = fresh()
    const p = await tronPrepareTransfer(net, { from: FROM, to: TO, assetId: 'TRX', amount: 1_000_000n })
    expect(p.rawDataHex).toBe(NODE_TRX.rawDataHex)
    expect(p.txID).toBe(NODE_TRX.txID)
    expect(p.estimatedFee).toBe(0n) // bandwidth comes from the free daily allowance
    expect(p.activatesRecipient).toBe(false)
    const { signature } = tronSign(key(), p)
    expect(tronSigner(p.txID, signature)).toBe(FROM)
    expect(await tronBroadcast(net, p, signature)).toBe(NODE_TRX.txID)
    const sent = broadcasts()[0].json.transaction as string
    expect(sent.includes(NODE_TRX.rawDataHex) && sent.endsWith(signature)).toBe(true)
  })

  it('TRC20: prepare builds the node-built bytes; fee limit 2.2x/1.2x the energy, fee = energy x price', async () => {
    vi.setSystemTime(NODE_TRC20.now)
    fake = installFakeNet(tronNode({ block: NODE_TRC20, energy: 64285, required: 250000 }))
    const p = await tronPrepareTransfer(fresh(), { from: FROM, to: TO, assetId: NILE_USDT, amount: 1_500_000n })
    expect(p.rawDataHex).toBe(NODE_TRC20.rawDataHex)
    expect(p.txID).toBe(NODE_TRC20.txID)
    expect(p.feeLimit).toBe(30_000_000n) // ceil(250000 x 1.2) x 100 sun
    expect(p.estimatedFee).toBe(64285n * 100n)
    expect(tronSigner(p.txID, tronSign(key(), p).signature)).toBe(FROM)
  })

  it('fees: burned bandwidth without free bandwidth, 1.1 TRX for a recipient that has no account', async () => {
    vi.setSystemTime(NODE_TRX.now + 3_600_000)
    fake = installFakeNet(tronNode({ block: NODE_TRX, freeNetUsed: 600 }))
    const p = await tronPrepareTransfer(fresh(), { from: FROM, to: TO, assetId: 'TRX', amount: 1_000_000n })
    expect(p.estimatedFee).toBe(BigInt(p.bandwidth!) * 1000n)
    fake.restore()
    fake = installFakeNet(tronNode({ block: NODE_TRX, recipientExists: false }))
    const q = await tronPrepareTransfer(fresh(), { from: FROM, to: TO, assetId: 'TRX', amount: 1_000_000n })
    expect(q.activatesRecipient).toBe(true)
    expect(q.estimatedFee).toBe(1_100_000n)
  })

  it('the multi-chain path the apps use (extraPrepare -> extraSend -> extraStatus), against the default Nile host', async () => {
    vi.setSystemTime(NODE_TRX.now + 7_200_000)
    fake = installFakeNet(tronNode({ block: NODE_TRX }))
    const p = await extraPrepare('tron', { testnet: true }, { from: FROM, to: TO, assetId: 'TRX', amount: 2_000_000n })
    expect(p.fee).toBe(0n)
    const sent = await extraSend(keysOf(ABANDON, 0).extra, p)
    expect(broadcasts()).toHaveLength(1)
    expect(await extraStatus('tron', { testnet: true }, sent.status)).toBe('confirmed')
  })
})

describe('Tron with lying, failing and malformed answers: nothing is signed or sent on a failed check', () => {
  const run = async (over: Record<string, (r: Req) => Reply>, o: Partial<Parameters<typeof tronNode>[0]> = {}, assetId = 'TRX') => {
    vi.setSystemTime(NODE_TRX.now + 10 * 3_600_000 + api * 1000)
    fake = installFakeNet(tronNode({ block: NODE_TRX, ...o }, over))
    return tronPrepareTransfer(fresh(), { from: FROM, to: TO, assetId, amount: assetId === 'TRX' ? 1_000_000n : 1_500_000n })
  }

  it('a block whose id does not match its number (a lying node) is refused', async () => {
    await expect(run({ '/wallet/getnowblock': () => json({ blockID: 'ff'.repeat(32), block_header: { raw_data: { number: 5, timestamp: NODE_TRX.blockTime } } }) })).rejects.toThrow(/invalid block/)
    expect(broadcasts()).toHaveLength(0)
  })

  it('a token transfer the contract would revert is refused with the reason', async () => {
    const reason = Buffer.from('transfer amount exceeds balance').toString('hex')
    const revert = '08c379a0' + word(32n) + word(31n) + reason.padEnd(64, '0')
    const over = { '/wallet/triggerconstantcontract': (r: Req) => (r.json.function_selector === 'balanceOf(address)' ? json({ result: { result: true }, constant_result: [word(10_000_000n)], transaction: { ret: [{}] } }) : json({ result: { result: true }, energy_used: 900, constant_result: [revert], transaction: { ret: [{ ret: 'FAILED' }] } })) }
    await expect(run(over, {}, NILE_USDT)).rejects.toThrow(/will fail.*transfer amount exceeds balance/)
  })

  it('an absurd energy estimate (fee above our ceiling) is refused instead of signed', async () => {
    await expect(run({}, { energy: 20_000_000, required: 0 }, NILE_USDT)).rejects.toThrow(/too high/)
  })

  it('a balance below the amount is refused; a node that times out is an error, not a zero', async () => {
    await expect(run({}, { trx: 10 })).rejects.toThrow(/Not enough TRX/)
    await expect(run({ '/wallet/getnowblock': () => 'timeout' })).rejects.toThrow(/Cannot reach/)
    // a node failure is named as one, not reported as "not activated"
    await expect(run({ '/wallet/getaccount': () => json({ Error: 'class java.lang.NullPointerException : null' }) })).rejects.toThrow(/The Tron node returned an error/)
    await expect(run({ '/wallet/getaccount': () => json({}) })).rejects.toThrow(/not activated/) // a real new account: {}
  })

  it('broadcast: another txid in the answer, a signature error, a 500 are errors; the same transfer twice is not a second transfer', async () => {
    vi.setSystemTime(NODE_TRX.now)
    fake = installFakeNet(tronNode({ block: NODE_TRX }))
    const net = fresh()
    const p = await tronPrepareTransfer(net, { from: FROM, to: TO, assetId: 'TRX', amount: 1_000_000n })
    const { signature } = tronSign(key(), p)
    fake.restore()
    fake = installFakeNet(tronNode({ block: NODE_TRX }, { '/wallet/broadcasthex': () => json({ result: true, txid: 'ab'.repeat(32) }) }))
    await expect(tronBroadcast(net, p, signature)).rejects.toThrow(/different transaction ID/)
    fake.restore()
    fake = installFakeNet(tronNode({ block: NODE_TRX }, { '/wallet/broadcasthex': () => json({ code: 'SIGERROR', message: Buffer.from('Validate signature error').toString('hex') }) }))
    await expect(tronBroadcast(net, p, signature)).rejects.toThrow(/did not accept the signature/)
    fake.restore()
    fake = installFakeNet(tronNode({ block: NODE_TRX }, { '/wallet/broadcasthex': () => json({ code: 'DUP_TRANSACTION_ERROR' }) }))
    expect(await tronBroadcast(net, p, signature)).toBe(p.txID) // a resend after a lost answer: same txID, no second transfer
  })

  it('balances: a node that times out or answers garbage gives an error, never a fresh-looking zero', async () => {
    vi.setSystemTime(NODE_TRX.now + 20 * 3_600_000)
    fake = installFakeNet(tronNode({ block: NODE_TRX }, { '/wallet/getaccount': () => 'timeout' }))
    await expect(tronBalances(fresh(), FROM)).rejects.toThrow()
    fake.restore()
    fake = installFakeNet(tronNode({ block: NODE_TRX }, { '/wallet/getaccount': () => new Response('<html>502</html>', { status: 200 }) }))
    await expect(extraBalances('tron', { testnet: true }, FROM)).rejects.toThrow()
  })

  // A node error and a broken balance are errors, never 0 TRX.
  it('an HTTP 200 {"Error": ...} from getaccount (java-tron reports exceptions this way) is an error, not 0 TRX', async () => {
    vi.setSystemTime(NODE_TRX.now + 30 * 3_600_000)
    fake = installFakeNet(tronNode({ block: NODE_TRX }, { '/wallet/getaccount': () => json({ Error: 'class org.tron.core.exception.StoreException : db closed' }) }))
    await expect(tronBalances(fresh(), FROM)).rejects.toThrow(/The Tron node returned an error/)
  })

  it('a garbage or negative TRX balance is an error; a missing one (java-tron omits zeros) is 0', async () => {
    vi.setSystemTime(NODE_TRX.now + 40 * 3_600_000)
    fake = installFakeNet(tronNode({ block: NODE_TRX }, { '/wallet/getaccount': () => json({ address: FROM, balance: 'lots', create_time: 1 }) }))
    await expect(tronBalances(fresh(), FROM)).rejects.toThrow(/invalid balance/)
    fake.restore()
    fake = installFakeNet(tronNode({ block: NODE_TRX }, { '/wallet/getaccount': () => json({ address: FROM, balance: -5_000_000, create_time: 1 }) }))
    await expect(tronBalances(fresh(), FROM)).rejects.toThrow(/invalid balance/)
    fake.restore()
    fake = installFakeNet(tronNode({ block: NODE_TRX }, { '/wallet/getaccount': () => json({ address: FROM, create_time: 1 }) }))
    expect((await tronBalances(fresh(), FROM))[0].amount).toBe(0n)
  })
})
