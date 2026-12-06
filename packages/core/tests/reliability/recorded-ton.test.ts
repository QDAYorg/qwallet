// TON has no simple local chain, so transfers are prepared against recorded toncenter v2/v3 answers. The account
// state is the one behind Trust Wallet's published mainnet transfer (wallet-core TheOpenNetworkTests): our prepare
// + sign must give that exact signed message. Then the same flow with lying, failing and malformed answers.
import { ed25519 } from '@noble/curves/ed25519.js'
import { Address, beginCell, Cell, loadMessage, loadMessageRelaxed } from '@ton/core'
import { afterEach, describe, expect, it } from 'vitest'
import { fromHex } from '../../src/bytes'
import { tonAddressFromPub, tonBalances, tonBroadcast, tonPrepareTransfer, tonSign, tonStatus, TON_FEE_FALLBACK, type TonNet } from '../../src/ton'
import { installFakeNet, json, type FakeNet, type Req, type Reply } from './helpers/fakeNet'

// trustwallet/wallet-core vectors (copied from ton.test.ts): published test key, mainnet TON transfer, seqno 6, 10 nanotons
const TW = {
  tonKey: 'c38f49de2fb13223a9e7d37d5d0ffbdd89a5eb7c8b0ee4d1c299f2cefe7dc4a0',
  tonBoc:
    'te6cckEBBAEArQABRYgBsLf6vJOEq42xW0AoyWX0K+uBMUcXFDLFqmkDg6k1Io4MAQGcEUPkil2aZ4s8KKparSep/OKHMC8vuXafFbW2HGp/9AcTRv0J5T4dwyW1G0JpHw+g5Ov6QI3Xo0O9RFr3KidICimpoxdjm3UYAAAABgADAgFiYgAzffHi4B365BPJfIJk/F+URKU1UekJ6g4QK02ypVb22YhQAAAAAAAAAAAAAAAAAQMAAA08Nzs=',
  tonHash: '3908cf8b570c1d3d261c62620c9f368db11f6e821a07614cff64de2e7319f81b',
  to: 'EQBm--PFwDv1yCeS-QTJ-L8oiUpqo9IT1BwgVptlSq3ts90Q',
  validUntil: 1671132440
}
const key = fromHex(TW.tonKey)
const FROM = tonAddressFromPub(ed25519.getPublicKey(key), false)
const USDT = 'EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs'
const JW = 'EQBiaD8PO1NwfbxSkwbcNT9rXDjqhiIvXWymNO-edV0H5lja' // stands in for the sender's jetton wallet
const b64hash = (hex: string) => Buffer.from(hex, 'hex').toString('base64')
const addrCell = (a: string) => beginCell().storeAddress(Address.parse(a)).endCell().toBoc().toString('base64')

interface State {
  balance?: string
  state?: string | null
  syncUtime?: number
  seqno?: number
  seqnoExit?: number
  toState?: string
  jettons?: bigint
}
/** A recorded toncenter. `over` replaces single endpoints (by path) to inject a fault or a lie. */
function toncenter(st: State = {}, over: Record<string, (r: Req) => Reply> = {}) {
  const ok = (result: unknown) => json({ ok: true, result })
  const routes: Record<string, (r: Req) => Reply> = {
    '/api/v2/getAddressInformation': () => ok({ '@type': 'raw.fullAccountState', balance: st.balance ?? '1000000000', state: st.state === null ? undefined : (st.state ?? 'active'), sync_utime: st.syncUtime ?? TW.validUntil - 300 }),
    '/api/v2/getAddressBalance': () => ok(st.balance ?? '1000000000'),
    '/api/v2/getAddressState': () => ok(st.toState ?? 'active'),
    '/api/v2/runGetMethod': (r) => {
      const m = r.json.method
      if (m === 'seqno') return ok({ gas_used: 545, stack: [['num', '0x' + (st.seqno ?? 6).toString(16)]], exit_code: st.seqnoExit ?? 0 })
      if (m === 'get_wallet_address') return ok({ gas_used: 1, stack: [['cell', { bytes: addrCell(JW), object: {} }]], exit_code: 0 })
      if (m === 'get_wallet_data') return ok({ gas_used: 1, stack: [['num', '0x' + (st.jettons ?? 5_000_000n).toString(16)], ['cell', { bytes: addrCell(FROM) }], ['cell', { bytes: addrCell(USDT) }], ['cell', { bytes: '' }]], exit_code: 0 })
      return ok({ stack: [], exit_code: 11 })
    },
    '/api/v2/estimateFee': () => ok({ '@type': 'query.fees', source_fees: { in_fwd_fee: 1_000_000, storage_fee: 100, gas_fee: 2_000_000, fwd_fee: 400_000 }, destination_fees: [] }),
    '/api/v2/sendBocReturnHash': (r) => ok({ '@type': 'raw.extMessageInfo', hash: Cell.fromBase64(r.json.boc).hash().toString('base64') }),
    '/api/v3/transactionsByMessage': (r) => {
      const h = new URL(r.url).searchParams.get('msg_hash')
      if (h === TW.tonHash)
        return json({ transactions: [{ account: Address.parse(FROM).toRawString().toUpperCase(), description: { aborted: false, compute_ph: { skipped: false, success: true }, action: { success: true } }, out_msgs: [{ hash: b64hash('ab'.repeat(32)) }] }] })
      if (h === 'ab'.repeat(32)) return json({ transactions: [{ description: { aborted: false, compute_ph: { skipped: true, reason: 'cskip_no_state' } } }] })
      return json({ transactions: [] })
    },
    ...over
  }
  return (r: Req): Reply | undefined => {
    if (!r.url.startsWith('http://ton.fake/')) return undefined
    const route = routes[new URL(r.url).pathname]
    return route ? route(r) : undefined
  }
}
const NET: TonNet = { testnet: false, api: 'http://ton.fake/api', apiKey: 'test-key' } // the key lifts the 1 request/second limit
let fake: FakeNet
afterEach(() => fake?.restore())
const sends = () => fake.log.filter((r) => r.url.includes('sendBoc'))

describe('TON against recorded toncenter answers', () => {
  it('TON transfer: prepare + sign give the exact message Trust Wallet signed and broadcast; status confirmed', async () => {
    fake = installFakeNet(toncenter())
    const p = await tonPrepareTransfer(NET, { from: FROM, to: TW.to, assetId: 'TON', amount: 10n })
    expect(p).toMatchObject({ seqno: 6, deploy: false, validUntil: TW.validUntil, bounce: true })
    expect(p.estimatedFee).toBe(3_400_100n + 3_400_100n / 4n) // emulated fee + 25 % margin
    const signed = tonSign(key, p)
    expect(signed.boc).toBe(TW.tonBoc)
    expect(signed.hash).toBe(TW.tonHash)
    expect(await tonBroadcast(NET, signed.boc)).toBe(TW.tonHash)
    expect(sends()[0].json.boc).toBe(TW.tonBoc)
    expect(sends()[0].headers['x-api-key']).toBe('test-key')
    expect(await tonStatus(NET, FROM, signed.hash, p)).toBe('confirmed')
  })

  it('a non-bounceable recipient, or one that is not deployed, gets bounce = false (TEP-2)', async () => {
    fake = installFakeNet(toncenter({ toState: 'uninitialized' }))
    expect((await tonPrepareTransfer(NET, { from: FROM, to: TW.to, assetId: 'TON', amount: 10n })).bounce).toBe(false)
  })

  it('jetton transfer: goes to the sender jetton wallet with the transfer body; the token contract as recipient is refused', async () => {
    fake = installFakeNet(toncenter())
    const p = await tonPrepareTransfer(NET, { from: FROM, to: TW.to, assetId: USDT, amount: 1_000_000n })
    expect(Address.parse(p.jettonWallet!).equals(Address.parse(JW))).toBe(true)
    const msg = loadMessage(Cell.fromBase64(tonSign(key, p).boc).beginParse())
    const s = msg.body.beginParse()
    s.skip(512 + 32 * 3 + 16)
    const inner = loadMessageRelaxed(s.loadRef().beginParse())
    expect(inner.info.type === 'internal' && inner.info.dest.equals(Address.parse(JW))).toBe(true)
    const b = inner.body.beginParse()
    expect(b.loadUint(32)).toBe(0x0f8a7ea5)
    b.loadUintBig(64)
    expect(b.loadCoins()).toBe(1_000_000n)
    expect(b.loadAddress().equals(Address.parse(TW.to))).toBe(true)
    await expect(tonPrepareTransfer(NET, { from: FROM, to: JW, assetId: USDT, amount: 1n })).rejects.toThrow(/token contract address/)
    await expect(tonPrepareTransfer(NET, { from: FROM, to: USDT, assetId: USDT, amount: 1n })).rejects.toThrow(/token's own address/)
  })
})

describe('TON with lying, failing and malformed answers: nothing is signed or sent on a failed check', () => {
  const prep = (st: State, over: Record<string, (r: Req) => Reply> = {}, amount = 10n) => {
    fake = installFakeNet(toncenter(st, over))
    return tonPrepareTransfer(NET, { from: FROM, to: TW.to, assetId: 'TON', amount })
  }

  it('refuses: empty or too small balance, a frozen sender or recipient, an unreadable seqno', async () => {
    await expect(prep({ balance: '0' })).rejects.toThrow(/has no TON/)
    await expect(prep({ balance: '5' }, {}, 10n)).rejects.toThrow('Not enough TON')
    await expect(prep({ balance: '20' }, {}, 10n)).rejects.toThrow(/for the fee/) // the amount fits, amount + fee does not
    await expect(prep({ state: 'frozen' })).rejects.toThrow(/frozen/)
    await expect(prep({ toState: 'frozen' })).rejects.toThrow(/recipient wallet is frozen/)
    await expect(prep({ seqnoExit: -13 })).rejects.toThrow(/seqno/)
  })

  it('server errors, 429s, timeouts and garbage are errors, never a prepared transfer', async () => {
    await expect(prep({}, { '/api/v2/getAddressInformation': () => json({ ok: false, error: 'LITE_SERVER_UNKNOWN: cannot load block', code: 500 }) })).rejects.toThrow(/rejected/)
    await expect(prep({}, { '/api/v2/getAddressInformation': () => json({ ok: false, error: 'Ratelimit exceeded' }, 429) })).rejects.toThrow(/overloaded/)
    await expect(prep({}, { '/api/v2/getAddressInformation': () => 'timeout' })).rejects.toThrow(/Cannot reach/)
    await expect(prep({}, { '/api/v2/runGetMethod': () => new Response('<html>504 Gateway Time-out</html>', { status: 200 }) })).rejects.toThrow()
    await expect(prep({}, { '/api/v2/runGetMethod': () => json({ ok: true, result: { exit_code: 0, stack: [['cell', {}]] } }) })).rejects.toThrow(/Unexpected response/)
    expect(sends()).toHaveLength(0)
  })

  it('a failed fee emulation falls back to a fixed, generous fee (documented behaviour)', async () => {
    const p = await prep({}, { '/api/v2/estimateFee': () => json({ ok: false, error: 'emulation failed' }, 500) })
    expect(p.estimatedFee).toBe(TON_FEE_FALLBACK)
  })

  it('broadcast: a rejected message is explained; "duplicate" counts as sent (a resend is safe)', async () => {
    fake = installFakeNet(toncenter({}, { '/api/v2/sendBocReturnHash': () => json({ ok: false, error: 'external message was not accepted\nCannot run message on account: inbound external message rejected by transaction: exitcode=33, steps=21, gas_used=0' }, 500) }))
    await expect(tonBroadcast(NET, TW.tonBoc)).rejects.toThrow(/seqno/)
    fake.restore()
    fake = installFakeNet(toncenter({}, { '/api/v2/sendBocReturnHash': () => json({ ok: false, error: 'duplicate message' }, 500) }))
    expect(await tonBroadcast(NET, TW.tonBoc)).toBe(TW.tonHash)
    await expect(tonBroadcast(NET, 'not a boc')).rejects.toThrow(/Invalid signed/)
  })

  it('status: an expired message whose seqno did not move is failed; a bounced transfer is failed', async () => {
    fake = installFakeNet(toncenter({ syncUtime: TW.validUntil + 120 }))
    expect(await tonStatus(NET, FROM, 'cd'.repeat(32), { seqno: 6, validUntil: TW.validUntil })).toBe('failed')
    fake.restore()
    fake = installFakeNet(
      toncenter({}, {
        '/api/v3/transactionsByMessage': (r) =>
          new URL(r.url).searchParams.get('msg_hash') === TW.tonHash
            ? json({ transactions: [{ description: { compute_ph: { success: true }, action: { success: true } }, out_msgs: [{ hash: b64hash('ef'.repeat(32)) }] }] })
            : json({ transactions: [{ description: { bounce: { type: 'ok' }, compute_ph: { skipped: false, success: false } } }] })
      })
    )
    expect(await tonStatus(NET, FROM, TW.tonHash)).toBe('failed')
  })

  it('balances: timeouts and garbage are errors, never a fresh-looking zero', async () => {
    fake = installFakeNet(toncenter({}, { '/api/v2/getAddressBalance': () => 'timeout' }))
    await expect(tonBalances(NET, FROM)).rejects.toThrow()
    fake.restore()
    fake = installFakeNet(toncenter({}, { '/api/v2/getAddressBalance': () => json({ ok: true, result: 'n/a' }) }))
    await expect(tonBalances(NET, FROM)).rejects.toThrow()
  })

  // A negative balance, or an answer without the account state, is an error.
  it('a negative balance from the server is an error, not a balance', async () => {
    fake = installFakeNet(toncenter({ balance: '-5000000000' }))
    await expect(tonBalances(NET, FROM)).rejects.toThrow(/invalid balance/)
  })

  it('an answer without the account state is an error: an active wallet never looks new (no deploy, no seqno 0)', async () => {
    await expect(prep({ state: null })).rejects.toThrow(/wallet state/)
  })
})
