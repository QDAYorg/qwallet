// TON staking through Tonstakers: toncenter answers recorded on 14.11.2026 (testnet and mainnet, read-only) replayed
// for the screen and the plans; the signed message decoded to check what the wallet built (destination, value,
// bounce, body); the pool-version guard. The public test phrase's testnet wallet holds a little tsTON and one
// delayed-withdrawal NFT. No real network.
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'
import { Address, Cell, loadMessage, loadMessageRelaxed } from '@ton/core'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { tonSign, TONSTAKERS_BURN_ATTACH, TONSTAKERS_DEPOSIT_FEE, type TonPrepared } from '../src/index'
import { parsePoolData, poolApy, tonForTsTon, tonStakePlan, tonStakeView, tonViewOf, TONSTAKERS, tsTonForTon, type PoolData } from '../src/stake/ton'
import { dropCached } from '../src/stake/view'
import { installFakeNet, json, type FakeNet, type Req } from './reliability/helpers/fakeNet'
import { ABANDON, keysOf } from './reliability/helpers/phrases'

const dir = resolve(dirname(fileURLToPath(import.meta.url)), 'vectors/stake')
const REC = JSON.parse(gunzipSync(readFileSync(resolve(dir, 'ton-recorded.json.gz'))).toString('utf8')).answers as Record<string, any>
const k = keysOf(ABANDON, 0).extra.ton
const NANO = 1_000_000_000n
// a key only lifts the client's own pace (toncenter allows ~1 request/s without one); the replay ignores it
const TEST = { mainnet: false, ton: k.test, tonPub: k.pub, tonKey: 'replay' }
const MAIN = { mainnet: true, ton: k.main, tonPub: k.pub, tonKey: 'replay' }
const keyOf = (r: Req) => new URL(r.url).pathname + new URL(r.url).search + ' ' + (r.body || '')
const recorded = (method: string, address: string) => Object.entries(REC).find(([key]) => key.includes(`"method":"${method}"`) && key.includes(address))?.[1]

/* ---------------- replay, with a few answers changed per test ---------------- */
let overrides: ((key: string, r: Req) => unknown | undefined)[] = []
let fake: FakeNet
beforeAll(() => {
  fake = installFakeNet((r) => {
    if (!/^https:\/\/(testnet\.)?toncenter\.com\//.test(r.url)) return undefined
    const key = keyOf(r)
    for (const o of overrides) {
      const x = o(key, r)
      if (x !== undefined) return json(x)
    }
    if (REC[key]) return json(REC[key])
    // fee emulation of a message that was not recorded: a realistic answer
    if (key.startsWith('/api/v2/estimateFee')) return json({ ok: true, result: { source_fees: { in_fwd_fee: 114134, storage_fee: 1843, gas_fee: 220534, fwd_fee: 79734 } } })
    return undefined
  })
})
afterAll(() => fake.restore())
beforeEach(() => {
  overrides = []
  dropCached('ton')
})
const withBalance = (nano: bigint) => (key: string) => (key.startsWith('/api/v2/getAddressInformation') ? { ...REC[key], result: { ...REC[key].result, balance: nano.toString() } } : undefined)

describe('the pool (recorded get_pool_full_data)', () => {
  const main = () => parsePoolData(recorded('get_pool_full_data', 'EQCkWxfyhAkim3g2DjKQQg8T5P4g-Q1-K_jErGcDJZ4i-vqR').result.stack, false)
  it('mainnet: master, 16% fee, the rate and a yield near the 30-day realized one (11.6%)', () => {
    const p = main()
    expect(Address.parse(p.jettonMaster).equals(Address.parse(TONSTAKERS.main.master))).toBe(true)
    expect(p.governanceFee).toBeCloseTo(0.16, 3)
    expect(p.state).toBe(0)
    expect(p.optimistic && p.depositsOpen && !p.halted).toBe(true)
    expect(Number(p.totalBalance) / Number(p.supply)).toBeGreaterThan(1.17)
    const apy = poolApy(p, TONSTAKERS.main.roundSec)!
    expect(apy).toBeGreaterThan(0.09)
    expect(apy).toBeLessThan(0.15)
  })
  it('deposit mints at the projected rate, withdrawal pays at the current one (floor)', () => {
    const p = main()
    const out = tsTonForTon(10n * NANO, p)
    expect(out).toBe((10n * NANO * p.projectedSupply) / p.projectedTotalBalance)
    expect(tonForTsTon(out, p)).toBeLessThanOrEqual(10n * NANO)
  })
})

describe('screen (replayed)', () => {
  it('testnet: the tsTON position at the pool rate, the delayed withdrawal, no yield estimate on test rounds', async () => {
    const v = await tonStakeView(TEST)
    expect(v.positions.map((p) => p.id)).toEqual(['tston', 'bills'])
    expect(v.positions[0]).toMatchObject({ value: '0.475984 tsTON', actions: [{ op: 'unstake', amount: { max: '0.475984931', symbol: 'tsTON' } }] })
    expect(Number(v.staked)).toBeCloseTo(0.5679, 3)
    expect(v.sub).toBe('Tonstakers')
    expect(v.positions[1]).toMatchObject({ meta: 'Request NFTs: 1', actions: [] })
    // 2.074 TON on the wallet: everything minus the pool's 1 TON and 0.2 for fees
    expect(v.forms[0]).toMatchObject({ op: 'stake', min: '1', max: '0.874403041' })
  })
  it('mainnet: nothing staked, the yield from the current round', async () => {
    const v = await tonStakeView(MAIN)
    expect(v.staked).toBe('0')
    expect(v.sub).toMatch(/^Tonstakers, ≈ 1\d\.\d% a year$/)
    expect(v.positions).toEqual([])
  })
  it('a halted pool: a blocking note and no form', () => {
    const pool: PoolData = { state: 0, halted: true, totalBalance: 10n, optimistic: true, depositsOpen: true, governanceFee: 0.16, jettonMaster: TONSTAKERS.main.master, supply: 10n, requestedForWithdrawal: 0n, projectedTotalBalance: 10n, projectedSupply: 10n }
    const v = tonViewOf({ balance: 5n * NANO, tsTon: 0n, pool, bills: 0 }, true, k.main)
    expect(v.forms).toEqual([])
    expect(v.notes[0].level).toBe('block')
  })
})

/** The internal message the signed external carries (v4R2: signature, subwallet, valid_until, seqno, op, mode, ^msg). */
function sentMessage(p: TonPrepared) {
  const { boc } = tonSign(k.key, p)
  const ext = loadMessage(Cell.fromBase64(boc).beginParse())
  const body = ext.body.beginParse()
  body.skip(512 + 32 + 32 + 32 + 8 + 8)
  const msg = loadMessageRelaxed(body.loadRef().beginParse())
  if (msg.info.type !== 'internal') throw new Error('not internal')
  return { info: msg.info, body: msg.body.beginParse() }
}

describe('operations (replayed, fee emulation included)', () => {
  it('stake on testnet: refused when the wallet cannot pay the pool fee on top', async () => {
    await expect(tonStakePlan({ net: 'ton', op: 'stake', args: { amount: '1.5' } }, TEST)).rejects.toThrow(/1 TON for pool processing/)
    await expect(tonStakePlan({ net: 'ton', op: 'stake', args: { amount: '0.5' } }, TEST)).rejects.toThrow(/minimum is 1 TON/)
  })
  it('stake: a bounceable deposit to the pinned pool, amount + 1 TON, body = deposit op and query id', async () => {
    overrides = [withBalance(10n * NANO)]
    const p = await tonStakePlan({ net: 'ton', op: 'stake', args: { amount: '1.5' } }, TEST)
    expect(p.sign?.family).toBe('ton')
    const prep = (p.sign as { prepared: TonPrepared }).prepared
    expect(prep).toMatchObject({ to: TONSTAKERS.test.pool, assetId: 'TON', amount: 1_500_000_000n, stake: { kind: 'deposit' }, bounce: true })
    expect(p.changes[0]).toEqual({ symbol: 'TON', amount: '-2.5' })
    expect(p.changes[1].symbol).toBe('tsTON')
    expect(p.spend).toEqual({ key: 'ton:TON', amount: 1_500_000_000n + TONSTAKERS_DEPOSIT_FEE })
    expect(p.fee).toMatch(/^up to 0\.000\d+ TON$/) // the recorded emulation of this very message
    const m = sentMessage(prep)
    expect(m.info.dest.equals(Address.parse(TONSTAKERS.test.pool))).toBe(true)
    expect(m.info.value.coins).toBe(2_500_000_000n)
    expect(m.info.bounce).toBe(true)
    expect(m.body.loadUint(32)).toBe(0x47d54391)
    expect(m.body.loadUintBig(64)).toBe(BigInt(prep.validUntil))
    expect(m.body.remainingBits).toBe(0)
  })
  it('unstake: a TEP-74 burn to the own tsTON wallet with 1.05 TON and the two-bit payload (instant if the pool can)', async () => {
    overrides = [withBalance(3n * NANO), (key) => (key.startsWith('/api/v2/getAddressBalance') ? { ok: true, result: String(500_000n * NANO) } : undefined)]
    const p = await tonStakePlan({ net: 'ton', op: 'unstake', args: { amount: '0.1' } }, TEST)
    const prep = (p.sign as { prepared: TonPrepared }).prepared
    expect(p.flags.map((f) => f.code)).toContain('ton-instant')
    expect(p.changes[0]).toEqual({ symbol: 'tsTON', amount: '-0.1' })
    expect(p.changes[1].symbol).toBe('TON')
    const m = sentMessage(prep)
    expect(m.info.dest.equals(Address.parse(prep.jettonWallet!))).toBe(true)
    expect(m.info.value.coins).toBe(TONSTAKERS_BURN_ATTACH)
    expect(m.info.bounce).toBe(true)
    expect(m.body.loadUint(32)).toBe(0x595f07bc)
    m.body.loadUintBig(64)
    expect(m.body.loadCoins()).toBe(100_000_000n)
    expect(m.body.loadAddress().equals(Address.parse(k.test))).toBe(true)
    const payload = m.body.loadMaybeRef()!.beginParse()
    expect([payload.loadBit(), payload.loadBit(), payload.remainingBits]).toEqual([false, false, 0])
    // the jetton wallet is this owner's, as the master says
    expect(Address.parse(prep.jettonWallet!).toRawString()).toBe(Address.parse('EQDwI4lqTKO_8J3rjexyfy0oWPfaxwWD1l7gKqHWxLKNkJEA').toRawString())
  })
  it('unstake: more than the tsTON balance, or a pool short of free TON (then a delayed withdrawal)', async () => {
    overrides = [withBalance(3n * NANO)]
    await expect(tonStakePlan({ net: 'ton', op: 'unstake', args: { amount: '1' } }, TEST)).rejects.toThrow(/less than the amount/)
    overrides = [withBalance(3n * NANO), (key) => (key.startsWith('/api/v2/getAddressBalance') ? { ok: true, result: String(5n * NANO) } : undefined)]
    const p = await tonStakePlan({ net: 'ton', op: 'unstake', args: { amount: '0.1' } }, TEST)
    expect(p.flags.map((f) => f.code)).toContain('ton-bill')
    expect(p.changes).toEqual([{ symbol: 'tsTON', amount: '-0.1' }])
  })
  it('a pool with other code is refused before anything is built', async () => {
    overrides = [(key) => (key.includes('"method":"get_code_version"') ? { ok: true, result: { stack: [['num', '0x1234']], exit_code: 0 } } : undefined)]
    const before = fake.hits('estimateFee').length
    await expect(tonStakePlan({ net: 'ton', op: 'stake', args: { amount: '1.5' } }, TEST)).rejects.toThrow(/updated its code/)
    expect(fake.hits('estimateFee').length).toBe(before)
  })
})
