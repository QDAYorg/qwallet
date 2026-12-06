// Tron Stake 2.0: the encoder against transactions the Nile node built itself (unsigned, never sent), the account and
// SR list as recorded from TronGrid (14.11.2026), the voters' yield, the screen, the vote list, and the operations
// against a fake Tron node (the node's own check, refusals, a node that answers with another contract). No real network.
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { sha256 } from '@noble/hashes/sha2.js'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { decodeTronRaw, encodeTronRaw, fromHex, toHex, tronSign, tronSigner, type TronContract } from '../src/index'
import { tronSignStake, verifyTronStake, type TronStakePrepared } from '../src/tron/stake'
import { forgetBrokerages, nextVotes, parseTronParams, parseTronStake, parseWitnesses, pickTronSr, trxPlan, trxViewOf, tronSrApr, tronSrViews, TRON_PAID_SRS } from '../src/stake/trx'
import { dropCached } from '../src/stake/view'
import { installFakeNet, json, type FakeNet, type Req } from './reliability/helpers/fakeNet'
import { ABANDON, keysOf } from './reliability/helpers/phrases'

const dir = resolve(dirname(fileURLToPath(import.meta.url)), 'vectors/stake')
const vec = (name: string) => JSON.parse(readFileSync(resolve(dir, name), 'utf8'))
const BUILT = vec('tron-node-built.json')
const MAIN = vec('tron-main.json')
const NILE = vec('tron-nile-account.json')
const me = keysOf(ABANDON, 0).extra.tron
const ME = me.address // TUEZSdKsoDHQMeZwihtdoBiN46zxhGWYdH, the public test phrase
const SUN = 1_000_000n

describe('encoder against transactions the node built', () => {
  const cases: [string, TronContract][] = [
    ['freezeEnergy', { type: 'FreezeBalanceV2Contract', owner: ME, amount: 1_000_000n, resource: 'ENERGY' }],
    ['freezeBandwidth', { type: 'FreezeBalanceV2Contract', owner: ME, amount: 1_500_000n, resource: 'BANDWIDTH' }],
    ['unfreezeEnergy', { type: 'UnfreezeBalanceV2Contract', owner: ME, amount: 1_000_000n, resource: 'ENERGY' }],
    [
      'vote',
      {
        type: 'VoteWitnessContract',
        owner: ME,
        votes: [
          { address: BUILT.witnesses[0], count: 1n },
          { address: BUILT.witnesses[1], count: 2n }
        ]
      }
    ]
  ]
  it.each(cases)('%s: decodes to the contract, re-encodes to the same bytes, txID = sha256', (name, want) => {
    const v = BUILT[name]
    const raw = fromHex(v.raw_data_hex)
    const d = decodeTronRaw(raw)
    expect(d.contract).toEqual(want)
    expect(d.feeLimit).toBeUndefined()
    expect(toHex(encodeTronRaw(d))).toBe(v.raw_data_hex)
    expect(toHex(sha256(raw))).toBe(v.txID)
  })
  it('the node leaves resource BANDWIDTH (0) off the wire, as we do', () => {
    // Nile, 1.5 TRX for bandwidth, built by the node for another account (from the protocol research)
    const hex = '0a0225fb220827ca50d776c1e69a40d08ed7b79d345a57083612530a34747970652e676f6f676c65617069732e636f6d2f70726f746f636f6c2e467265657a6542616c616e63655632436f6e7472616374121b0a1541bdc8ee51fdd1b1e01d71f836481828f88463c83810e0c65b70a6cfd3b79d34'
    const d = decodeTronRaw(fromHex(hex))
    expect(d.contract).toMatchObject({ type: 'FreezeBalanceV2Contract', amount: 1_500_000n, resource: 'BANDWIDTH' })
    expect(toHex(encodeTronRaw(d))).toBe(hex)
  })
  it('refuses what the network would read differently: duplicate SRs, more than 30 votes, TRON_POWER, fee_limit', () => {
    const base = { refBlockBytes: new Uint8Array(2), refBlockHash: new Uint8Array(8), expiration: 2, timestamp: 1 }
    const sr = BUILT.witnesses[0]
    expect(() => encodeTronRaw({ ...base, contract: { type: 'VoteWitnessContract', owner: ME, votes: [{ address: sr, count: 1n }, { address: sr, count: 1n }] } })).toThrow(/twice/)
    expect(() => encodeTronRaw({ ...base, contract: { type: 'VoteWitnessContract', owner: ME, votes: Array.from({ length: 31 }, () => ({ address: sr, count: 1n })) } })).toThrow(/number of votes/)
    expect(() => encodeTronRaw({ ...base, contract: { type: 'FreezeBalanceV2Contract', owner: ME, amount: 1n, resource: 'TRON_POWER' as any } })).toThrow(/resource/)
    expect(() => encodeTronRaw({ ...base, feeLimit: 1n, contract: { type: 'WithdrawBalanceContract', owner: ME } })).toThrow(/fee_limit/)
    // resource 2 (TRON_POWER) on the wire is refused by the decoder
    const tp = BUILT.freezeEnergy.raw_data_hex.replace('10c0843d1801', '10c0843d1802')
    expect(() => decodeTronRaw(fromHex(tp))).toThrow()
  })
})

describe('signing checks the bytes against the confirmed operation', () => {
  const prepared = (): TronStakePrepared => {
    const raw = fromHex(BUILT.freezeEnergy.raw_data_hex)
    return { from: ME, contract: decodeTronRaw(raw).contract, rawDataHex: BUILT.freezeEnergy.raw_data_hex, txID: BUILT.freezeEnergy.txID, expiration: decodeTronRaw(raw).expiration, bandwidth: 300, estimatedFee: 0n }
  }
  it('signs, and the signature recovers to the wallet', () => {
    const p = prepared()
    const { signature } = tronSignStake(me.key, p)
    expect(tronSigner(p.txID, signature)).toBe(ME)
  })
  it('a changed amount, owner or txID, a transfer signer, or another key: refused', () => {
    expect(() => tronSignStake(me.key, { ...prepared(), contract: { type: 'FreezeBalanceV2Contract', owner: ME, amount: 2_000_000n, resource: 'ENERGY' } })).toThrow(/contents/)
    expect(() => verifyTronStake({ ...prepared(), txID: '00'.repeat(32) })).toThrow(/txID/)
    expect(() => tronSignStake(keysOf(ABANDON, 1).extra.tron.key, prepared())).toThrow(/The key does not belong to the/)
    // the transfer signer never signs staking bytes
    expect(() => tronSign(me.key, { from: ME, to: ME, assetId: 'TRX', amount: 1n, rawDataHex: BUILT.freezeEnergy.raw_data_hex, txID: BUILT.freezeEnergy.txID, estimatedFee: 0n, activatesRecipient: false })).toThrow()
  })
})

describe('recorded account, SRs and yield', () => {
  it('the Nile account: frozen per resource, votes allowed, resources per day as the node computes them', () => {
    const st = parseTronStake(NILE.getaccount, NILE.getaccountresource, NILE.getReward)
    expect(st.frozen).toEqual({ BANDWIDTH: 17_949n * SUN, ENERGY: 17_950n * SUN })
    expect(st.power).toBe(35_899n)
    expect(st.votes).toEqual([])
    // the node's own EnergyLimit and NetLimit for this account
    expect(st.energyPerDay).toBe(NILE.getaccountresource.EnergyLimit)
    expect(st.bandwidthPerDay).toBe(NILE.getaccountresource.NetLimit)
  })
  it('mainnet SRs ranked by votes; the yield of the first and of a 100% SR', () => {
    const p = parseTronParams(MAIN.chainparameters)
    expect(p).toEqual({ unfreezeDays: 14, payPerBlock: 8_000_000, pay127PerBlock: 128_000_000 })
    const list = parseWitnesses(MAIN.listwitnesses_top130)
    expect(list[0]).toMatchObject({ address: 'TJvaAeFb8Lykt9RQcVyyTFN2iDvGMuyD4M', name: 'poloniex.com', rank: 1, active: true })
    const top127 = list.filter((s) => s.rank <= TRON_PAID_SRS).reduce((n, s) => n + s.votes, 0)
    const withB = list.map((s) => ({ ...s, brokerage: MAIN.brokerage[s.address] as number | undefined }))
    const apr = (i: number) => tronSrApr(withB[i], top127, p)
    // about 3.1% for the first (brokerage 0), within a sane band
    expect(apr(0)).toBeGreaterThan(0.025)
    expect(apr(0)).toBeLessThan(0.04)
    const greedy = withB.findIndex((s) => s.brokerage === 100)
    expect(apr(greedy)).toBe(0)
    expect(tronSrApr({ votes: 5, rank: 128, brokerage: 0 }, top127, p)).toBe(0)
    expect(tronSrApr({ votes: 5, rank: 3, brokerage: undefined }, top127, p)).toBeUndefined()
    const all = withB.map((s) => ({ ...s, apr: tronSrApr(s, top127, p) }))
    const pick = pickTronSr(all)!
    expect(pick.active && pick.brokerage! <= 20).toBe(true)
    const views = tronSrViews(all)
    expect(views.length).toBe(127)
    expect(views.filter((v) => v.pick).map((v) => v.id)).toEqual([pick.address])
    expect(views.find((v) => v.commission === 100)?.meta).toMatch(/keeps all rewards/)
  })
})

describe('screen and votes', () => {
  const p = { unfreezeDays: 14, payPerBlock: 8_000_000, pay127PerBlock: 128_000_000 }
  const now = Date.parse('2026-11-14T10:00:00Z')
  it('the Nile account: two frozen rows and the votes it has not given', () => {
    const st = parseTronStake(NILE.getaccount, NILE.getaccountresource, NILE.getReward)
    const v = trxViewOf(st, [], { ...p, unfreezeDays: 1 }, false, ME, now)
    expect(v.staked).toBe('35899')
    expect(v.positions.map((x) => x.id)).toEqual(['frozen:ENERGY', 'frozen:BANDWIDTH'])
    expect(v.positions[0].meta).toBe(`≈ ${NILE.getaccountresource.EnergyLimit.toLocaleString('en-US')} energy a day`)
    expect(v.positions[0].actions[0]).toMatchObject({ op: 'unfreeze', args: { resource: 'ENERGY' }, amount: { max: '17950' } })
    expect(v.notes[0].message).toMatch(/35,899 votes not cast/)
    expect(v.forms.map((f) => f.op)).toEqual(['freeze', 'vote'])
    expect(v.forms[1].choice?.options.map((o) => o.value)).toEqual(['free', 'all'])
    expect(v.forms[0].hints.join(' ')).toMatch(/1 day/)
    expect(v.explorer).toBe(`https://nile.tronscan.org/#/address/${ME}`)
  })
  it('votes, unfreezing (one ready), rewards still locked for the day', () => {
    const st = { ...parseTronStake(NILE.getaccount, NILE.getaccountresource, NILE.getReward), votes: [{ address: 'TJvaAeFb8Lykt9RQcVyyTFN2iDvGMuyD4M', count: 35_899n }], unfreezing: [{ resource: 'ENERGY' as const, amount: 5n * SUN, expire: now - 1000 }, { resource: 'BANDWIDTH' as const, amount: 7n * SUN, expire: now + 3 * 86_400_000 }], reward: 12_345_678n, lastWithdraw: now - 3600_000 }
    const sr = { address: 'TJvaAeFb8Lykt9RQcVyyTFN2iDvGMuyD4M', name: 'poloniex.com', votes: 4.8e9, rank: 1, active: true, brokerage: 0, apr: 0.031 }
    const v = trxViewOf(st, [sr], p, true, ME, now)
    expect(v.positions.find((x) => x.id === 'vote:' + sr.address)).toMatchObject({ title: 'poloniex.com', meta: expect.stringMatching(/^35,899 votes, ≈ 3.1%, SR takes 0%$/) })
    expect(v.positions.find((x) => x.id === 'unfreezing')).toMatchObject({ state: { text: 'Ready' }, value: '12 TRX', actions: [{ op: 'withdraw', label: 'Withdraw 5 TRX' }] })
    expect(v.positions.find((x) => x.id === 'reward')).toMatchObject({ value: '12.345678 TRX', actions: [], meta: 'can be claimed in 23 h' })
    expect(v.sub).toBe('Stake 2.0, ≈ 3.1% a year for votes')
    expect(v.notes).toEqual([])
  })
  it('free votes go to the chosen SR and keep the others; "all" replaces them', () => {
    const st = { power: 100n, votes: [{ address: 'A', count: 30n }] }
    expect(nextVotes(st, 'B', 'free')).toEqual([{ address: 'A', count: 30n }, { address: 'B', count: 70n }])
    expect(nextVotes(st, 'A', 'free')).toEqual([{ address: 'A', count: 100n }])
    expect(nextVotes(st, 'B', 'all')).toEqual([{ address: 'B', count: 100n }])
    expect(nextVotes({ power: 30n, votes: [{ address: 'A', count: 30n }] }, 'B', 'free')).toEqual([])
    expect(() => nextVotes({ power: 31n, votes: Array.from({ length: 30 }, (_, i) => ({ address: 'S' + i, count: 1n })) }, 'B', 'free')).toThrow(/30 SR/)
  })
})

/* ---------------- operations against a fake node ---------------- */
let account: any
let nodeAnswer: ((path: string, body: any) => any) | null = null
const SR = BUILT.witnesses[0] as string
const block = { blockID: '00000000000003e8' + 'ab'.repeat(24), block_header: { raw_data: { number: 1000, timestamp: Date.parse('2026-11-14T10:00:00Z') } } }
function tron(r: Req) {
  const path = new URL(r.url).pathname
  const body = r.json || {}
  switch (path) {
    case '/wallet/getaccount':
      return json(account)
    case '/wallet/getaccountresource':
      return json(NILE.getaccountresource)
    case '/wallet/getReward':
      return json({ reward: 5_000_000 })
    case '/wallet/getchainparameters':
      return json(NILE.chainparameters)
    case '/wallet/listwitnesses':
      return json({ witnesses: [{ address: SR, voteCount: 1000, url: 'https://sr.example', isJobs: true }] })
    case '/wallet/getBrokerage':
      return json({ brokerage: 20 })
    case '/wallet/getnowblock':
      return json(block)
  }
  if (['/wallet/freezebalancev2', '/wallet/unfreezebalancev2', '/wallet/votewitnessaccount', '/wallet/withdrawexpireunfreeze', '/wallet/withdrawbalance'].includes(path)) {
    if (nodeAnswer) return json(nodeAnswer(path, body))
    const type = { '/wallet/freezebalancev2': 'FreezeBalanceV2Contract', '/wallet/unfreezebalancev2': 'UnfreezeBalanceV2Contract', '/wallet/votewitnessaccount': 'VoteWitnessContract', '/wallet/withdrawexpireunfreeze': 'WithdrawExpireUnfreezeContract', '/wallet/withdrawbalance': 'WithdrawBalanceContract' }[path]
    const { visible: _v, ...value } = body
    return json({ visible: true, txID: 'ff'.repeat(32), raw_data: { contract: [{ type, parameter: { value } }] } })
  }
  return undefined
}
let fake: FakeNet
beforeAll(() => {
  fake = installFakeNet((r) => (r.url.startsWith('https://nile.trongrid.io/') ? tron(r) : undefined))
})
afterAll(() => fake.restore())
beforeEach(() => {
  account = JSON.parse(JSON.stringify(NILE.getaccount))
  nodeAnswer = null
  dropCached('trx')
  forgetBrokerages()
})

describe('operations', () => {
  const ctx = { mainnet: false, tron: ME }
  const plan = (op: string, args: Record<string, string>) => trxPlan({ net: 'trx', op, args }, ctx, Date.parse('2026-11-14T10:00:00Z'))
  const contractOf = (p: Awaited<ReturnType<typeof trxPlan>>) => (p.sign?.family === 'tron' ? p.sign.prepared.contract : undefined)
  it('freeze for energy, then votes for the chosen SR as the second step', async () => {
    const p = await plan('freeze', { amount: '100', resource: 'ENERGY', validator: SR })
    expect(contractOf(p)).toEqual({ type: 'FreezeBalanceV2Contract', owner: ME, amount: 100n * SUN, resource: 'ENERGY' })
    expect(p.step).toEqual({ n: 1, of: 2 })
    expect(p.next).toEqual({ net: 'trx', op: 'vote', args: { validator: SR, validatorName: 'sr.example', mode: 'free', step: '2' } })
    expect(p.spend).toEqual({ key: 'tron:TRX', amount: 100n * SUN })
    expect(p.changes).toEqual([{ symbol: 'TRX', amount: '-100' }])
    expect(p.fee).toBe('0 TRX') // this account has free bandwidth
    expect(p.network).toBe('Tron Nile')
    // the bytes are what the preview says
    if (p.sign?.family === 'tron') expect(verifyTronStake(p.sign.prepared).decoded.contract).toEqual(contractOf(p))
    const fh = fake.hits('/wallet/freezebalancev2')[0].json
    expect(fh).toEqual({ owner_address: ME, frozen_balance: 100_000_000, resource: 'ENERGY', visible: true })
  })
  it('vote: free votes to the SR, with its share and the new list in the preview', async () => {
    const p = await plan('vote', { validator: SR, mode: 'free', step: '2' })
    expect(contractOf(p)).toEqual({ type: 'VoteWitnessContract', owner: ME, votes: [{ address: SR, count: 35_899n }] })
    expect(p.step).toEqual({ n: 2, of: 2 })
    expect(p.details.find((d) => d.label === 'SR share')?.value).toBe('20% of rewards')
    expect(fake.hits('/wallet/votewitnessaccount')[0].json.votes).toEqual([{ vote_address: SR, vote_count: 35899 }])
  })
  it('unfreeze: refused above the frozen amount; warns when votes would be cut', async () => {
    await expect(plan('unfreeze', { resource: 'ENERGY', amount: '20000' })).rejects.toThrow(/less than the amount/)
    account.votes = [{ vote_address: SR, vote_count: 35_899 }]
    const p = await plan('unfreeze', { resource: 'ENERGY', amount: '1000' })
    expect(contractOf(p)).toEqual({ type: 'UnfreezeBalanceV2Contract', owner: ME, amount: 1000n * SUN, resource: 'ENERGY' })
    expect(p.flags.find((f) => f.code === 'tron-votes-cut')?.level).toBe('warn')
    expect(p.details.find((d) => d.label === 'Back in')?.value).toMatch(/^1 day/)
  })
  it("the node's refusal is shown in words; a node that builds another contract is not trusted", async () => {
    nodeAnswer = () => ({ Error: 'class org.tron.core.exception.ContractValidateException : frozenBalance must be greater than or equal to 1 TRX' })
    await expect(plan('freeze', { amount: '5', resource: 'ENERGY' })).rejects.toThrow('The freeze minimum is 1 TRX')
    nodeAnswer = (_p, b) => ({ raw_data: { contract: [{ type: 'FreezeBalanceV2Contract', parameter: { value: { ...b, frozen_balance: 1 } } }] } })
    await expect(plan('freeze', { amount: '5', resource: 'ENERGY' })).rejects.toThrow(/different operation/)
  })
  it('withdraw and claim only when something is ready', async () => {
    await expect(plan('withdraw', {})).rejects.toThrow(/ready to withdraw yet/)
    account.unfrozenV2 = [{ type: 'ENERGY', unfreeze_amount: 3_000_000, unfreeze_expire_time: Date.parse('2026-11-13T00:00:00Z') }]
    const w = await plan('withdraw', {})
    expect(contractOf(w)).toEqual({ type: 'WithdrawExpireUnfreezeContract', owner: ME })
    expect(w.changes).toEqual([{ symbol: 'TRX', amount: '+3' }])
    account.latest_withdraw_time = Date.parse('2026-11-14T08:00:00Z')
    await expect(plan('claim', {})).rejects.toThrow(/once a day/)
    account.latest_withdraw_time = Date.parse('2026-11-12T08:00:00Z')
    const c = await plan('claim', {})
    expect(contractOf(c)).toEqual({ type: 'WithdrawBalanceContract', owner: ME })
    expect(c.changes).toEqual([{ symbol: 'TRX', amount: '+5' }])
  })
})
