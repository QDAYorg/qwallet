// Logos and names on the staking screens: BNB Chain's validator directory and Tronscan's SR list parsed from answers
// recorded on 14.11.2026 (read-only GETs), merged into the validators replayed from the chain, the protocol logos of
// Lido and Tonstakers, and how the lists are loaded (one request, kept, a failure or a slow answer never blocks the
// screen). No real network.
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { client } from '../src/index'
import { bnbValidatorViews, bnbViewOf, loadBnbValidators, type BnbState } from '../src/stake/bnb'
import { lidoViewOf } from '../src/stake/lido'
import { BNB_DIRECTORY_TREE, bnbLogoMap, bnbLogos, cleanName, forgetStakeLogos, httpsImage, LIDO_LOGO, parseBnbDirectory, parseTronscanSrs, tronscanSrsUrl, tronSrInfo, TONSTAKERS_LOGO, withBnbLogos, withSrInfo } from '../src/stake/logos'
import { tonViewOf } from '../src/stake/ton'
import { forgetBrokerages, parseWitnesses, trxValidators, trxViewOf, tronSrViews, parseTronStake } from '../src/stake/trx'
import { dropCached, type StakeCache } from '../src/stake/view'
import { installFakeNet, json, type FakeNet, type Reply, type Req } from './reliability/helpers/fakeNet'
import { ABANDON, keysOf } from './reliability/helpers/phrases'

const dir = resolve(dirname(fileURLToPath(import.meta.url)), 'vectors/stake')
const vec = (name: string) => JSON.parse(readFileSync(resolve(dir, name), 'utf8'))
const gz = (name: string) => JSON.parse(gunzipSync(readFileSync(resolve(dir, name))).toString('utf8'))
const TREE = vec('bnb-directory-tree.json')
const TS_MAIN = vec('tronscan-srs-main.json')
const TS_NILE = vec('tronscan-srs-nile.json')
const TRON = vec('tron-main.json')
const NILE = vec('tron-nile-account.json')
const BNB_MAIN = gz('bnb-validators-main.json.gz') as { now: number; answers: Record<string, unknown> }
const BNB_TEST = gz('bnb-validators-test.json.gz') as { now: number; answers: Record<string, unknown> }
const ANT = 'TAAdjpNYfeJ2edcETNpad1QpQWJfyBdB9V'
const LEGEND = '0x773760b0708a5Cc369c346993a0c225D8e4043B1'
/** the public test phrase's addresses */
const ME = keysOf(ABANDON, 0)
const EVM = '0x9858EfFD232B4033E47d90003D41EC34EcaEda94'

/* ---------------- the fake network ---------------- */
const REPLAY_MAIN = 'http://bsc-recorded-main.fake/'
const REPLAY_TEST = 'http://bsc-recorded-test.fake/'
const replay = (rec: { answers: Record<string, unknown> }) => (r: Req) => {
  const one = (b: any) => {
    const a = rec.answers[b.method + ' ' + JSON.stringify(b.params)]
    return a === undefined ? { jsonrpc: '2.0', id: b.id, error: { code: -32000, message: 'not recorded' } } : { jsonrpc: '2.0', id: b.id, result: a }
  }
  return new Response(JSON.stringify(Array.isArray(r.json) ? r.json.map(one) : one(r.json)), { headers: { 'content-type': 'application/json' } })
}
let github: () => Reply | Promise<Reply> = () => json(TREE)
let tronscan: (url: string) => Reply = (url) => json(url.startsWith('https://nileapi.') ? TS_NILE : TS_MAIN)
/** The SRs the fake TronGrid lists: the first three recorded ones and Ant Investment Group (its URL is no link). */
const SRS = { witnesses: [...TRON.listwitnesses_top130.witnesses.slice(0, 3), TRON.listwitnesses_top130.witnesses.find((w: any) => w.address === ANT)] }
let fake: FakeNet
beforeAll(() => {
  fake = installFakeNet((r) => {
    if (r.url === REPLAY_MAIN) return replay(BNB_MAIN)(r)
    if (r.url === REPLAY_TEST) return replay(BNB_TEST)(r)
    if (r.url === BNB_DIRECTORY_TREE) return github()
    if (r.url.includes('tronscan')) return tronscan(r.url)
    if (r.url.startsWith('https://api.trongrid.io/')) {
      const path = new URL(r.url).pathname
      if (path === '/wallet/getchainparameters') return json(TRON.chainparameters)
      if (path === '/wallet/listwitnesses') return json(SRS)
      if (path === '/wallet/getBrokerage') return json({ brokerage: TRON.brokerage[r.json?.address] ?? 20 })
    }
    return undefined
  })
})
afterAll(() => fake.restore())
beforeEach(() => {
  github = () => json(TREE)
  tronscan = (url) => json(url.startsWith('https://nileapi.') ? TS_NILE : TS_MAIN)
  forgetStakeLogos()
  forgetBrokerages()
  dropCached('bnb')
  dropCached('trx')
  fake.log.length = 0
  fake.unexpected.length = 0
})
const memCache = (): StakeCache & { data: Map<string, string> } => {
  const data = new Map<string, string>()
  return { data, get: async (k) => data.get(k) ?? null, set: async (k, v) => void data.set(k, v) }
}

/* ---------------- BNB Chain ---------------- */
describe('BNB Chain: the validator directory', () => {
  it('the recorded tree: 52 logos on mainnet, 7 on the testnet, links in the folders own spelling', () => {
    const d = parseBnbDirectory(TREE)
    expect(d.main.length).toBe(52)
    expect(d.test.length).toBe(7)
    const main = bnbLogoMap(d, true)
    expect(main.get(LEGEND.toLowerCase())).toBe(`https://raw.githubusercontent.com/bnb-chain/bsc-validator-directory/main/mainnet/validators/${LEGEND}/logo.png`)
    expect(bnbLogoMap(d, false).size).toBe(7)
    expect([...main.values()].every((u) => /^https:\/\/raw\.githubusercontent\.com\/bnb-chain\/bsc-validator-directory\/main\/mainnet\/validators\/0x[0-9a-fA-F]{40}\/logo\.png$/.test(u))).toBe(true)
  })
  it('only <network>/validators/<address>/logo.png files count; an answer without one is refused (not kept)', () => {
    const d = parseBnbDirectory({
      tree: [
        { path: 'template/logo.png', type: 'blob' },
        { path: `mainnet/validators/${LEGEND}/logo.png`, type: 'tree' },
        { path: `mainnet/validators/${LEGEND}/profile.json`, type: 'blob' },
        { path: 'mainnet/validators/0x1234/logo.png', type: 'blob' },
        { path: `testnet/validators/${LEGEND}/logo.png`, type: 'blob' }
      ]
    })
    expect(d).toEqual({ main: [], test: [LEGEND] })
    expect(() => parseBnbDirectory({ message: 'API rate limit exceeded' })).toThrow()
    expect(() => parseBnbDirectory({ tree: [] })).toThrow()
  })
  it('validators replayed from the chain get their logo: 52 of 56 on mainnet; on the testnet Aries keeps its letter', async () => {
    const d = parseBnbDirectory(TREE)
    client(56, [REPLAY_MAIN])
    const main = withBnbLogos(await loadBnbValidators(true, BNB_MAIN.now), bnbLogoMap(d, true))
    expect(main.filter((v) => v.image).length).toBe(52)
    expect(main.find((v) => v.operator === LEGEND)?.image).toMatch(/\/mainnet\/validators\/0x773760b0708a5Cc369c346993a0c225D8e4043B1\/logo\.png$/)
    const views = bnbValidatorViews(main, true)
    expect(views.find((v) => v.id === LEGEND)?.image).toBe(main.find((v) => v.operator === LEGEND)?.image)
    client(97, [REPLAY_TEST])
    const test = withBnbLogos(await loadBnbValidators(false, BNB_TEST.now), bnbLogoMap(d, false))
    expect(test.filter((v) => v.image).length).toBe(7)
    expect(test.find((v) => v.name === 'Aries')?.image).toBeUndefined()
    // without the directory the list is unchanged
    expect(withBnbLogos(main.map(({ image: _i, ...v }) => v), undefined).some((v) => 'image' in v)).toBe(false)
  })
  it("a delegation and its withdrawal show the validator's logo", () => {
    const v = { operator: LEGEND, credit: '0x4AFc633E7B6bEB8e552ccddbE06Cca3754991E9A', name: 'Legend', commission: 9, jailed: false, elected: true, pooled: String(10n ** 23n), apr: 0.007, image: 'https://raw.githubusercontent.com/x/logo.png' } as const
    const st: BnbState = { balance: 10n ** 18n, delegations: [{ validator: { ...v }, shares: 10n ** 18n, pooled: 10n ** 18n, unbonds: [{ shares: 1n, bnbAmount: 1n, unlockTime: 1n }] }], minDelegation: 10n ** 18n, unbondPeriod: 604_800n, paused: false, maxFeePerGas: 10n ** 9n }
    const view = bnbViewOf(st, [{ ...v }], true, EVM, Date.parse('2026-11-14T10:00:00Z'))
    expect(view.positions.map((p) => p.image)).toEqual([v.image, v.image])
  })
  it('loading: one request for both networks, kept in memory and in the app storage', async () => {
    const cache = memCache()
    const main = await bnbLogos({ mainnet: true, cache })
    const test = await bnbLogos({ mainnet: false, cache })
    expect(main?.size).toBe(52)
    expect(test?.size).toBe(7)
    expect(fake.hits('api.github.com').length).toBe(1)
    expect(JSON.parse(cache.data.get('stake:bnb:logos')!).v.main.length).toBe(52)
    // a new run (memory gone) reads the storage, not GitHub
    dropCached('bnb')
    expect((await bnbLogos({ mainnet: true, cache }))?.size).toBe(52)
    expect(fake.hits('api.github.com').length).toBe(1)
  })
  it('a refusal (rate limit) gives no logos and is not asked again for a while', async () => {
    github = () => json({ message: 'API rate limit exceeded' }, 403)
    expect(await bnbLogos({ mainnet: true })).toBeUndefined()
    expect(await bnbLogos({ mainnet: true })).toBeUndefined()
    expect(fake.hits('api.github.com').length).toBe(1)
  })
  it('a slow answer is not waited for: the screen goes on, the logos are there next time', async () => {
    let release: () => void = () => undefined
    github = () => new Promise<Reply>((ok) => (release = () => ok(json(TREE))))
    const t0 = Date.now()
    expect(await bnbLogos({ mainnet: true })).toBeUndefined()
    expect(Date.now() - t0).toBeLessThan(4500)
    release()
    await new Promise((ok) => setTimeout(ok, 50))
    expect((await bnbLogos({ mainnet: true }))?.size).toBe(52)
    expect(fake.hits('api.github.com').length).toBe(1)
  })
})

/* ---------------- Tron ---------------- */
describe('Tron: names and logos from Tronscan', () => {
  it('the recorded mainnet list: 160 SRs with names, 54 logos, all https from Tronscan', () => {
    const info = parseTronscanSrs(TS_MAIN)
    expect(Object.keys(info).length).toBe(160)
    expect(info[ANT]).toEqual({ name: 'Ant Investment Group', image: `https://cdn.tronscan.org/tronscan/sr/${ANT}.png` })
    expect(Object.values(info).filter((i) => i.image).length).toBe(54)
    expect(Object.values(info).every((i) => !i.image || i.image.startsWith('https://cdn.tronscan.org/'))).toBe(true)
    // names as people read them: spaces collapsed, a link shown as its host, emoji kept
    expect(info['TGydWLsWzUnYG6fPvrVeMSs1UJBTTFgXY3'].name).toBe('Tron Inc.')
    expect(info['TFVbitAYTaTi4ETJRNax8AtWnctPFMs6M3'].name).toBe('tronlucky.com')
    expect(Object.values(info).find((i) => i.name?.startsWith('Allnodes'))?.name).toBe('Allnodes.com ⚡️ 0% fees')
    expect(Object.values(info).every((i) => (i.name?.length ?? 0) <= 40)).toBe(true)
  })
  it('Nile: the SRs go by their sites, no logos', () => {
    const info = parseTronscanSrs(TS_NILE)
    expect(Object.values(info)[0]).toEqual({ name: 'sr-8.com' })
    expect(Object.values(info).some((i) => i.image)).toBe(false)
  })
  it('the node\'s SRs get the Tronscan name and logo: "TAAdjp…dB9V" is Ant Investment Group', () => {
    const node = parseWitnesses(TRON.listwitnesses_top130)
    expect(node.find((s) => s.address === ANT)?.name).toBe('TAAdjp…dB9V')
    const info = parseTronscanSrs(TS_MAIN)
    const list = node.map((s) => withSrInfo(s, info))
    expect(list.find((s) => s.address === ANT)).toMatchObject({ name: 'Ant Investment Group', image: `https://cdn.tronscan.org/tronscan/sr/${ANT}.png`, rank: 17 })
    expect(list[0].name).toBe('Poloniex')
    const views = tronSrViews(list)
    expect(views.find((v) => v.id === ANT)).toMatchObject({ name: 'Ant Investment Group', image: `https://cdn.tronscan.org/tronscan/sr/${ANT}.png` })
    expect(views.filter((v) => v.image).length).toBe(54)
    // an SR Tronscan does not know keeps the node's name
    expect(withSrInfo({ address: 'TJvaAeFb8Lykt9RQcVyyTFN2iDvGMuyD4M', name: 'poloniex.com' }, {})).toEqual({ address: 'TJvaAeFb8Lykt9RQcVyyTFN2iDvGMuyD4M', name: 'poloniex.com' })
    expect(withSrInfo({ address: ANT, name: 'TAAdjp…dB9V' }, { [ANT]: { image: 'https://cdn.tronscan.org/a.png' } })).toEqual({ address: ANT, name: 'TAAdjp…dB9V', image: 'https://cdn.tronscan.org/a.png' })
  })
  it('a vote shows the SR by its name and logo', () => {
    const st = { ...parseTronStake(NILE.getaccount, NILE.getaccountresource, NILE.getReward), votes: [{ address: ANT, count: 10n }] }
    const sr = { address: ANT, name: 'Ant Investment Group', image: `https://cdn.tronscan.org/tronscan/sr/${ANT}.png`, votes: 1.2e9, rank: 13, active: true, brokerage: 20, apr: 0.03 }
    const v = trxViewOf(st, [sr], { unfreezeDays: 14, payPerBlock: 8_000_000, pay127PerBlock: 128_000_000 }, true, ME.extra.tron.address)
    expect(v.positions.find((p) => p.id === 'vote:' + ANT)).toMatchObject({ title: 'Ant Investment Group', image: sr.image })
  })
  it('what is not passed on: other pictures than https, hidden characters, bad addresses, an empty answer', () => {
    const info = parseTronscanSrs({
      data: [
        { address: ANT, name: 'Ant‮ Investment\u0000  Group​', logoUrl: 'http://cdn.tronscan.org/x.png' },
        { address: 'TJvaAeFb8Lykt9RQcVyyTFN2iDvGMuyD4M', name: '', logoUrl: 'javascript:alert(1)' },
        { address: 'TGydWLsWzUnYG6fPvrVeMSs1UJBTTFgXY3', name: ' ', logoUrl: 'https://cdn.tronscan.org/a b.png' },
        { address: 'not-an-address', name: 'X', logoUrl: 'https://cdn.tronscan.org/x.png' }
      ]
    })
    expect(info).toEqual({ [ANT]: { name: 'Ant Investment Group' } })
    expect(() => parseTronscanSrs({ data: [] })).toThrow()
    expect(() => parseTronscanSrs({ Error: 'too many requests' })).toThrow()
    expect(httpsImage('https://cdn.tronscan.org/x.png')).toBe('https://cdn.tronscan.org/x.png')
    expect(httpsImage('data:image/png;base64,AAAA')).toBeUndefined()
    expect(httpsImage('https://a.b/"onerror=')).toBeUndefined()
    expect(cleanName('https://x.com/someone?s=11')).toBe('x.com')
    expect(cleanName('a'.repeat(60))).toBe('a'.repeat(40))
    expect(cleanName(42)).toBeUndefined()
  })
  it('loading: one request per network, kept a day', async () => {
    const cache = memCache()
    expect((await tronSrInfo({ mainnet: true, cache }))?.[ANT]?.name).toBe('Ant Investment Group')
    expect((await tronSrInfo({ mainnet: true, cache }))?.[ANT]?.name).toBe('Ant Investment Group')
    expect(Object.values((await tronSrInfo({ mainnet: false, cache }))!)[0].name).toBe('sr-8.com')
    expect(fake.hits('tronscan').map((r) => r.url)).toEqual([tronscanSrsUrl(true), tronscanSrsUrl(false)])
    expect(tronscanSrsUrl(true)).toBe('https://apilist.tronscanapi.com/api/pagewitness?witnesstype=0&start=0&limit=160')
    expect(cache.data.has('stake:trx:srinfo:main')).toBe(true)
  })
  it('the SR list through the node: Tronscan names and logos; without Tronscan the node\'s names, nothing breaks', async () => {
    const views = await trxValidators({ mainnet: true })
    expect(views.find((v) => v.id === ANT)).toMatchObject({ name: 'Ant Investment Group', image: `https://cdn.tronscan.org/tronscan/sr/${ANT}.png` })
    expect(views[0]).toMatchObject({ name: 'Poloniex', image: 'https://cdn.tronscan.org/tronscan/sr/TJvaAeFb8Lykt9RQcVyyTFN2iDvGMuyD4M.png' })
    expect(fake.hits('tronscan').length).toBe(1)
    expect(fake.unexpected).toEqual([])
    // Tronscan down: the list still comes, with the names the node gives
    forgetStakeLogos()
    dropCached('trx')
    tronscan = () => json({ message: 'Service Unavailable' }, 503)
    const plain = await trxValidators({ mainnet: true })
    expect(plain.find((v) => v.id === ANT)).toMatchObject({ name: 'TAAdjp…dB9V' })
    expect(plain.find((v) => v.id === ANT)?.image).toBeUndefined()
    expect(plain[0].name).toBe('poloniex.com')
  })
})

/* ---------------- Lido and Tonstakers ---------------- */
describe('single protocols: their logo instead of a letter', () => {
  it('Lido: stETH and a withdrawal request', () => {
    const v = lidoViewOf({ steth: 10n ** 18n, ethBalance: 10n ** 18n, requests: [{ id: 7n, amountOfStETH: 10n ** 17n, owner: EVM, timestamp: 1_763_100_000n, isFinalized: false, isClaimed: false }], stakingPaused: false, stakeLimit: 10n ** 24n, queuePaused: false, bunker: false, maxFeePerGas: 10n ** 9n }, EVM)
    expect(v.positions.map((p) => [p.id, p.image])).toEqual([
      ['steth', LIDO_LOGO],
      ['req:7', LIDO_LOGO]
    ])
  })
  it('Tonstakers: tsTON and the withdrawal at the end of the round', () => {
    const NANO = 1_000_000_000n
    const pool = { state: 0, halted: false, totalBalance: 1000n * NANO, optimistic: false, depositsOpen: true, governanceFee: 0.1, jettonMaster: 'EQC98_qAmNEptUtPc7W6xdHh_ZHrBUFpw5Ft_IzNU20QAJav', supply: 950n * NANO, requestedForWithdrawal: 0n, projectedTotalBalance: 1001n * NANO, projectedSupply: 950n * NANO }
    const v = tonViewOf({ balance: 5n * NANO, tsTon: 2n * NANO, pool, bills: 1 }, true, ME.extra.ton.main)
    expect(v.positions.map((p) => [p.id, p.image])).toEqual([
      ['tston', TONSTAKERS_LOGO],
      ['bills', TONSTAKERS_LOGO]
    ])
  })
  it('both logos are https links of the icon service the DeFi tab uses', () => {
    expect(httpsImage(LIDO_LOGO)).toBe(LIDO_LOGO)
    expect(httpsImage(TONSTAKERS_LOGO)).toBe(TONSTAKERS_LOGO)
    expect(LIDO_LOGO).toMatch(/^https:\/\/icons\.llamao\.fi\/icons\/protocols\/lido\?/)
    expect(TONSTAKERS_LOGO).toMatch(/^https:\/\/icons\.llamao\.fi\/icons\/protocols\/tonstakers-lsd\?/)
  })
})
