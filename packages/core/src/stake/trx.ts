// TRX staking (Tron Stake 2.0) as both apps show it. Freezing TRX gives energy or bandwidth every day and the same
// number of votes (1 TRX = 1 vote); rewards come only from votes given to super representatives (SR). Unfreezing
// returns the TRX after the network's waiting period (getUnfreezeDelayDays: 14 days on mainnet, 1 day on Nile), then
// they are withdrawn with one more operation. Rewards are claimed at most once a day.
// SRs and their votes come from the node (listwitnesses), the share each SR keeps from getBrokerage, the names and
// logos people know them by from Tronscan (logos.ts).
import { formatUnits, parseUnits } from '../sol/tx'
import type { Flag } from '../sol/analyze'
import { isTronAddress, tronPost, TRON_MAX_VOTES, type TronContract, type TronNet, type TronResource } from '../tron'
import { tronPrepareStake } from '../tron/stake'
import { tronSrInfo, withSrInfo } from './logos'
import { cachedJson, pct, trimAmount, untilText, whenText, type NetStakePlan, type StakeCtx, type StakePositionView, type StakeRequest, type StakeView, type ValidatorView } from './view'

const SUN = 1_000_000n
const trx = (sun: bigint) => trimAmount(formatUnits(sun, 6))
const netOf = (ctx: StakeCtx): TronNet => ({ testnet: !ctx.mainnet, apiKey: ctx.tronKey })
/** Blocks a year at one block every 3 s. */
export const TRON_BLOCKS_YEAR = (365 * 86_400) / 3
/** SRs that produce blocks; the next ones up to 127 share only the vote reward. */
export const TRON_ACTIVE_SRS = 27
export const TRON_PAID_SRS = 127
/** TRX kept liquid when "Max" is pressed: bandwidth for this and the next operations. */
const FREEZE_RESERVE = 2n * SUN

/* ---------------- chain parameters and SRs ---------------- */
export interface TronStakeParams {
  /** days an unfreeze waits */
  unfreezeDays: number
  /** sun per block to the producing SR */
  payPerBlock: number
  /** sun per block shared by the top 127 by votes */
  pay127PerBlock: number
}
export function parseTronParams(json: any): TronStakeParams {
  const m = new Map<string, number>((json?.chainParameter || []).map((x: any) => [String(x.key), Number(x.value ?? 0)]))
  return { unfreezeDays: m.get('getUnfreezeDelayDays') || 14, payPerBlock: m.get('getWitnessPayPerBlock') ?? 8_000_000, pay127PerBlock: m.get('getWitness127PayPerBlock') ?? 128_000_000 }
}
const params = (ctx: StakeCtx) => cachedJson(ctx, `trx:params:${ctx.mainnet ? 'main' : 'test'}`, 3600_000, async () => parseTronParams(await tronPost(netOf(ctx), '/wallet/getchainparameters', {})))

export interface TronSr {
  address: string
  /** the name on Tronscan, else the host of the SR's site, else the short address */
  name: string
  /** the logo on Tronscan */
  image?: string
  url?: string
  votes: number
  rank: number
  /** produces blocks now */
  active: boolean
  /** percent of rewards the SR keeps; undefined when not read */
  brokerage?: number
  /** yearly yield for its voters, a fraction */
  apr?: number
}
const hostOf = (u?: string) => {
  try {
    const h = u ? new URL(/^https?:\/\//.test(u) ? u : 'https://' + u).host.replace(/^www\./, '') : undefined
    return h && h.includes('.') ? h : undefined
  } catch {
    return undefined
  }
}
/** SRs and candidates with votes, ranked by votes (the node's list is unsorted). */
export function parseWitnesses(json: any): TronSr[] {
  const list = ((json?.witnesses || []) as any[])
    .filter((w) => typeof w?.address === 'string' && isTronAddress(w.address) && Number(w.voteCount) > 0)
    .map((w) => ({ address: String(w.address), url: typeof w.url === 'string' ? w.url.slice(0, 120) : undefined, votes: Number(w.voteCount), active: w.isJobs === true }))
    .sort((a, b) => b.votes - a.votes)
  return list.map((w, i) => ({ address: w.address, url: w.url, name: (hostOf(w.url) || `${w.address.slice(0, 6)}…${w.address.slice(-4)}`).slice(0, 40), votes: w.votes, rank: i + 1, active: w.active }))
}

/**
 * Yearly yield for one SR's voters: the 128 TRX a block shared by the top 127 by votes (pay127 / V127 per vote), and
 * for the 27 producers also the 8 TRX of each of their blocks (a 27th of all blocks, over their own votes), both
 * minus the SR's brokerage. An estimate: it assumes today's votes, ranks and parameters and no missed blocks.
 */
export function tronSrApr(sr: Pick<TronSr, 'votes' | 'rank' | 'brokerage'>, top127Votes: number, p: TronStakeParams): number | undefined {
  if (sr.brokerage === undefined || !(sr.votes > 0) || !(top127Votes > 0) || sr.rank > TRON_PAID_SRS) return sr.rank > TRON_PAID_SRS ? 0 : undefined
  const keep = 1 - sr.brokerage / 100
  const share = (TRON_BLOCKS_YEAR * (p.pay127PerBlock / 1e6)) / top127Votes
  const blocks = sr.rank <= TRON_ACTIVE_SRS ? (TRON_BLOCKS_YEAR * (p.payPerBlock / 1e6)) / TRON_ACTIVE_SRS / sr.votes : 0
  return keep * (share + blocks)
}

const BROKER_TTL = 6 * 3600_000
let brokMem: { key: string; at: number; map: Record<string, number> } | null = null
/** The share each SR keeps (getBrokerage, one request per SR): read once, kept 6 h, only missing ones are asked. */
async function brokerages(ctx: StakeCtx, want: string[], fetch = true): Promise<Record<string, number>> {
  const key = `stake:trx:brokerage:${ctx.mainnet ? 'main' : 'test'}`
  if (!brokMem || brokMem.key !== key || Date.now() - brokMem.at > BROKER_TTL) {
    let stored: { at: number; map: Record<string, number> } | null = null
    try {
      const raw = await ctx.cache?.get(key)
      stored = raw ? JSON.parse(raw) : null
    } catch {
      stored = null
    }
    brokMem = stored && Date.now() - stored.at < BROKER_TTL ? { key, at: stored.at, map: stored.map } : { key, at: Date.now(), map: {} }
  }
  const mem = brokMem
  const missing = fetch ? want.filter((a) => !(a in mem.map)) : []
  if (missing.length) {
    const net = netOf(ctx)
    for (const a of missing) {
      const r = await tronPost<any>(net, '/wallet/getBrokerage', { address: a, visible: true }, 1).catch(() => null)
      const b = Number(r?.brokerage)
      if (r && Number.isFinite(b) && b >= 0 && b <= 100) mem.map[a] = b
      // keyless TronGrid answers 429 to quick runs of requests
      await new Promise((ok) => setTimeout(ok, 200))
    }
    await ctx.cache?.set(key, JSON.stringify({ at: mem.at, map: mem.map })).catch(() => undefined)
  }
  return mem.map
}
/** Forgets the SR shares kept in memory (tests). */
export const forgetBrokerages = () => void (brokMem = null)

/**
 * SRs ranked by votes, with brokerage and yield where the share is known. The list of SRs (`full`) asks the first 30
 * and `extra`; the staking screen asks only `extra` (its own SRs) and uses what is already kept for the rest.
 */
async function loadSrs(ctx: StakeCtx, extra: string[] = [], full = true): Promise<TronSr[]> {
  const net = netOf(ctx)
  // Tronscan is another host than the node: its list is asked alongside and waited for last
  const info = tronSrInfo(ctx)
  const p = await params(ctx)
  const list = await cachedJson(ctx, `trx:srs:${ctx.mainnet ? 'main' : 'test'}`, 30 * 60_000, async () => parseWitnesses(await tronPost(net, '/wallet/listwitnesses?visible=true', {})))
  const top127 = list.filter((s) => s.rank <= TRON_PAID_SRS).reduce((n, s) => n + s.votes, 0)
  const top = list.slice(0, 30).map((s) => s.address)
  const brok = full ? await brokerages(ctx, [...new Set([...top, ...extra])]) : { ...(await brokerages(ctx, top, false)), ...(await brokerages(ctx, extra)) }
  const names = await info
  return list.map((s) => {
    const brokerage = brok[s.address]
    return { ...withSrInfo(s, names), brokerage, apr: tronSrApr({ ...s, brokerage }, top127, p) }
  })
}

/** The default SR: producing blocks, keeps at most 20%, then the best yield. */
export function pickTronSr(list: TronSr[]): TronSr | undefined {
  const ok = list.filter((s) => s.active && s.brokerage !== undefined && s.brokerage <= 20 && s.apr !== undefined)
  return [...(ok.length ? ok : list.filter((s) => s.apr !== undefined))].sort((a, b) => (b.apr ?? 0) - (a.apr ?? 0))[0]
}
export function tronSrViews(list: TronSr[]): ValidatorView[] {
  const pick = pickTronSr(list)?.address
  return list
    .filter((s) => s.rank <= TRON_PAID_SRS)
    .map((s) => ({
      id: s.address,
      name: s.name,
      image: s.image,
      commission: s.brokerage,
      apr: s.apr,
      stake: `${Math.round(s.votes).toLocaleString('en-US')} votes`,
      meta: [`№${s.rank}`, s.brokerage === 100 ? 'keeps all rewards' : '', s.brokerage === undefined ? 'SR share unknown' : ''].filter(Boolean).join(', '),
      pick: s.address === pick
    }))
}

/* ---------------- the wallet's stake ---------------- */
export interface TronStakeState {
  balance: bigint
  frozen: Record<TronResource, bigint>
  /** pending and expired unfreezes */
  unfreezing: { resource: TronResource; amount: bigint; expire: number }[]
  votes: { address: string; count: bigint }[]
  /** votes the frozen TRX allow (1 per TRX) */
  power: bigint
  /** what WithdrawBalance pays now, sun */
  reward: bigint
  /** ms; rewards can be withdrawn a day after it */
  lastWithdraw: number
  energyPerDay: number
  bandwidthPerDay: number
  exists: boolean
}
const big = (v: unknown) => {
  try {
    return v === undefined || v === null || v === '' ? 0n : BigInt(v as any)
  } catch {
    return 0n
  }
}
/** getaccount + getaccountresource + getReward (JSON leaves zero fields out; a frozenV2 entry without type is bandwidth). */
export function parseTronStake(acc: any, res: any, reward: any): TronStakeState {
  const frozen: Record<TronResource, bigint> = { BANDWIDTH: 0n, ENERGY: 0n }
  for (const f of acc?.frozenV2 || []) {
    const type = f?.type ?? 'BANDWIDTH'
    if (type === 'BANDWIDTH' || type === 'ENERGY') frozen[type as TronResource] += big(f.amount)
  }
  const unfreezing = ((acc?.unfrozenV2 || []) as any[]).filter((u) => (u?.type ?? 'BANDWIDTH') !== 'TRON_POWER').map((u) => ({ resource: (u?.type ?? 'BANDWIDTH') as TronResource, amount: big(u.unfreeze_amount), expire: Number(u.unfreeze_expire_time) || 0 }))
  const votes = ((acc?.votes || []) as any[]).filter((v) => typeof v?.vote_address === 'string').map((v) => ({ address: String(v.vote_address), count: big(v.vote_count) }))
  const per = (frozenSun: bigint, limit: unknown, weight: unknown) => (Number(weight) > 0 ? Math.floor((Number(frozenSun) / 1e6) * (Number(limit) / Number(weight))) : 0)
  return {
    balance: big(acc?.balance),
    frozen,
    unfreezing,
    votes,
    power: big(res?.tronPowerLimit),
    reward: big(reward?.reward),
    lastWithdraw: Number(acc?.latest_withdraw_time) || 0,
    energyPerDay: per(frozen.ENERGY, res?.TotalEnergyLimit, res?.TotalEnergyWeight),
    bandwidthPerDay: per(frozen.BANDWIDTH, res?.TotalNetLimit, res?.TotalNetWeight),
    exists: typeof acc?.address === 'string' || acc?.create_time !== undefined
  }
}
async function readStake(ctx: StakeCtx, owner: string): Promise<TronStakeState> {
  const net = netOf(ctx)
  const [acc, res, reward] = await Promise.all([
    tronPost<any>(net, '/wallet/getaccount', { address: owner, visible: true }),
    tronPost<any>(net, '/wallet/getaccountresource', { address: owner, visible: true }),
    tronPost<any>(net, '/wallet/getReward', { address: owner, visible: true }).catch(() => null)
  ])
  if (acc?.Error !== undefined) throw new Error('The Tron node returned an error for the wallet')
  return parseTronStake(acc, res, reward)
}

const RES_NAME: Record<TronResource, string> = { ENERGY: 'energy', BANDWIDTH: 'bandwidth' }
const DAY = 86_400_000
const votesText = (n: bigint) => `${n.toLocaleString('en-US')} ${n === 1n ? 'vote' : 'votes'}`

/** The screen from a read state (pure: tests feed it recorded and made-up states). */
export function trxViewOf(st: TronStakeState, srs: TronSr[], p: TronStakeParams, mainnet: boolean, owner: string, now = Date.now()): StakeView {
  const byAddr = new Map(srs.map((s) => [s.address, s]))
  const used = st.votes.reduce((n, v) => n + v.count, 0n)
  const free = st.power > used ? st.power - used : 0n
  const explorer = (a: string) => `https://${mainnet ? '' : 'nile.'}tronscan.org/#/address/${a}`
  const positions: StakePositionView[] = []
  for (const r of ['ENERGY', 'BANDWIDTH'] as TronResource[]) {
    if (!st.frozen[r]) continue
    const per = r === 'ENERGY' ? st.energyPerDay : st.bandwidthPerDay
    positions.push({
      id: 'frozen:' + r,
      title: r === 'ENERGY' ? 'Frozen for energy' : 'Frozen for bandwidth',
      meta: `≈ ${per.toLocaleString('en-US')} ${RES_NAME[r]} a day`,
      state: { text: 'Frozen', tone: 'pos' },
      value: `${trx(st.frozen[r])} TRX`,
      actions: [
        {
          op: 'unfreeze',
          label: 'Unfreeze',
          icon: 'x',
          args: { resource: r },
          amount: { title: 'Unfreeze TRX', button: 'Continue', symbol: 'TRX', decimals: 6, max: formatUnits(st.frozen[r], 6), hints: [`TRX comes back in ${p.unfreezeDays} ${p.unfreezeDays === 1 ? 'day' : 'days'}: that is how long unfreezing takes on Tron. Then withdraw it with the "Withdraw" button.`, 'If you have more votes than frozen TRX, the network reduces them proportionally.'] }
        }
      ],
      hints: [`${per.toLocaleString('en-US')} ${RES_NAME[r]} is restored every day.`, 'Frozen TRX gives the same number of votes: rewards come only for votes you cast.']
    })
  }
  for (const v of st.votes) {
    const sr = byAddr.get(v.address)
    positions.push({
      id: 'vote:' + v.address,
      title: sr?.name || `${v.address.slice(0, 6)}…${v.address.slice(-4)}`,
      meta: [votesText(v.count), sr?.apr !== undefined ? `≈ ${pct(sr.apr)}` : '', sr?.brokerage !== undefined ? `SR takes ${sr.brokerage}%` : ''].filter(Boolean).join(', '),
      state: sr && sr.rank <= TRON_PAID_SRS ? { text: 'Voted', tone: 'pos' } : { text: 'No rewards', tone: 'warn' },
      value: `${v.count.toLocaleString('en-US')} TRX`,
      image: sr?.image,
      actions: [],
      hints: [sr?.brokerage === 100 ? 'This SR keeps all rewards: votes for it earn nothing.' : 'Vote rewards accrue every 6 hours.', 'To change your votes, tap "Vote": new votes replace the old ones.'],
      link: explorer(v.address)
    })
  }
  const nowMs = now
  const ready = st.unfreezing.filter((u) => u.expire <= nowMs)
  const waiting = st.unfreezing.filter((u) => u.expire > nowMs)
  if (st.unfreezing.length) {
    const readySum = ready.reduce((n, u) => n + u.amount, 0n)
    const next = [...waiting].sort((a, b) => a.expire - b.expire)[0]
    positions.push({
      id: 'unfreezing',
      title: 'Unfreezing',
      meta: ready.length ? `${trx(readySum)} TRX ready to withdraw` : next ? `back ${untilText(next.expire, now)}` : undefined,
      state: ready.length ? { text: 'Ready', tone: 'pos' } : { text: 'Pending', tone: 'warn' },
      value: `${trx(st.unfreezing.reduce((n, u) => n + u.amount, 0n))} TRX`,
      actions: ready.length ? [{ op: 'withdraw', label: `Withdraw ${trx(readySum)} TRX`, icon: 'receive', args: {} }] : [],
      hints: st.unfreezing.map((u) => `${trx(u.amount)} TRX (${RES_NAME[u.resource]}): ${u.expire <= nowMs ? 'ready to withdraw' : `back on ${whenText(u.expire)}`}.`)
    })
  }
  if (st.reward > 0n) {
    const at = st.lastWithdraw + DAY
    positions.push({
      id: 'reward',
      title: 'Vote rewards',
      meta: at > now ? `can be claimed ${untilText(at, now)}` : 'ready to claim',
      state: at > now ? { text: 'Accruing', tone: 'warn' } : { text: 'Ready', tone: 'pos' },
      value: `${trx(st.reward)} TRX`,
      actions: at > now ? [] : [{ op: 'claim', label: 'Claim rewards', icon: 'receive', args: {} }],
      hints: ['Rewards can be claimed once a day.']
    })
  }
  const notes: StakeView['notes'] = []
  if (free > 0n && st.votes.length < TRON_MAX_VOTES) notes.push({ level: 'info', message: `${votesText(free)} not cast: they earn no rewards. Tap "Vote".` })
  const staked = st.frozen.ENERGY + st.frozen.BANDWIDTH
  const max = st.balance > FREEZE_RESERVE ? st.balance - FREEZE_RESERVE : 0n
  const votedApr = st.votes.length && used > 0n ? st.votes.reduce((n, v) => n + (byAddr.get(v.address)?.apr ?? 0) * Number(v.count), 0) / Number(used) : undefined
  const pick = pickTronSr(srs)
  const days = `${p.unfreezeDays} ${p.unfreezeDays === 1 ? 'day' : 'days'}`
  return {
    net: 'trx',
    symbol: 'TRX',
    title: 'TRX staking',
    staked: formatUnits(staked, 6),
    sub: ['Stake 2.0', votedApr ? `≈ ${pct(votedApr)} a year for votes` : pick?.apr ? `up to ≈ ${pct(pick.apr)} a year for votes` : ''].filter(Boolean).join(', '),
    positions,
    notes,
    forms: [
      {
        op: 'freeze',
        title: 'Stake TRX',
        button: 'Continue',
        symbol: 'TRX',
        decimals: 6,
        min: '1',
        max: formatUnits(max, 6),
        balance: formatUnits(st.balance, 6),
        validators: true,
        validatorLabel: 'SR to vote for',
        choice: {
          key: 'resource',
          label: 'What to get',
          value: 'ENERGY',
          options: [
            { value: 'ENERGY', label: 'Energy', hint: 'Energy pays for USDT transfers and contract calls.' },
            { value: 'BANDWIDTH', label: 'Bandwidth', hint: 'Bandwidth pays for TRX transfers.' }
          ]
        },
        hints: [`Two signatures: the freeze, then votes for the chosen SR (1 TRX = 1 vote). Rewards come only for votes.`, `Unfreezing takes ${days}, then the TRX is withdrawn in a separate operation.`]
      },
      ...(st.power > 0n
        ? [
            {
              op: 'vote',
              title: 'Vote',
              button: 'Continue',
              symbol: 'TRX',
              decimals: 6,
              noAmount: true,
              validators: true,
              validatorLabel: 'SR',
              choice: {
                key: 'mode',
                label: 'Which votes',
                value: free > 0n ? 'free' : 'all',
                options: [
                  ...(free > 0n ? [{ value: 'free', label: `Unused: ${free}`, hint: 'Your current votes stay as they are.' }] : []),
                  { value: 'all', label: `All: ${st.power}`, hint: 'All votes go to the chosen SR, and the current ones are canceled.' }
                ]
              },
              hints: ['New votes start earning rewards from the next cycle (6 hours).']
            }
          ]
        : [])
    ],
    empty: `No stake yet. Frozen TRX gives energy or bandwidth plus votes, and SRs pay rewards for votes. Unfreezing takes ${days}.`,
    explorer: explorer(owner)
  }
}

export async function trxView(ctx: StakeCtx): Promise<StakeView> {
  if (!ctx.tron) throw new Error('This wallet has no Tron address')
  const st = await readStake(ctx, ctx.tron)
  const [srs, p] = await Promise.all([loadSrs(ctx, st.votes.map((v) => v.address), false), params(ctx)])
  return trxViewOf(st, srs, p, ctx.mainnet, ctx.tron)
}
export const trxValidators = async (ctx: StakeCtx) => tronSrViews(await loadSrs(ctx))

/* ---------------- operations ---------------- */
/** The new vote list: free votes to `sr` (old votes kept), or every vote to `sr`. */
export function nextVotes(st: Pick<TronStakeState, 'votes' | 'power'>, sr: string, mode: 'free' | 'all', extraPower = 0n): { address: string; count: bigint }[] {
  const power = st.power + extraPower
  if (mode === 'all') return power > 0n ? [{ address: sr, count: power }] : []
  const used = st.votes.reduce((n, v) => n + v.count, 0n)
  const free = power - used
  if (free <= 0n) return []
  const out = st.votes.map((v) => ({ ...v }))
  const mine = out.find((v) => v.address === sr)
  if (mine) mine.count += free
  else out.push({ address: sr, count: free })
  if (out.length > TRON_MAX_VOTES) throw new Error(`On Tron you can vote for at most ${TRON_MAX_VOTES} SRs: choose "All votes"`)
  return out
}

export async function trxPlan(req: StakeRequest, ctx: StakeCtx, now = Date.now()): Promise<NetStakePlan> {
  const owner = ctx.tron
  if (!owner) throw new Error('This wallet has no Tron address')
  const net = netOf(ctx)
  const [st, p] = await Promise.all([readStake(ctx, owner), params(ctx)])
  if (!st.exists) throw new Error('The wallet is not activated on Tron yet: receive some TRX to it first')
  const days = `${p.unfreezeDays} ${p.unfreezeDays === 1 ? 'day' : 'days'}`
  const network = ctx.mainnet ? 'Tron' : 'Tron Nile'
  const base = { req, network, testnet: !ctx.mainnet, family: 'tron' as const, symbol: 'TRX', expiresAt: now + 240_000 }
  const build = async (contract: TronContract, x: { title: string; journalTitle: string; changes: NetStakePlan['changes']; details: NetStakePlan['details']; notes: Flag[]; next?: StakeRequest; step?: NetStakePlan['step']; spend?: bigint }): Promise<NetStakePlan> => {
    const prepared = await tronPrepareStake(net, contract)
    if (st.balance < prepared.estimatedFee + (x.spend ?? 0n)) throw new Error('Not enough TRX for the network fee')
    const notes: Flag[] = [{ level: 'info', code: 'tron-node-check', message: 'The Tron node checked the operation with the same rules it uses when writing a block' }, ...x.notes]
    return { ...base, title: x.title, journalTitle: x.journalTitle, changes: x.changes, details: [...x.details, { label: 'Network fee', value: prepared.estimatedFee ? `${trx(prepared.estimatedFee)} TRX for ${prepared.bandwidth} bytes` : `nothing: free bandwidth covers it (${prepared.bandwidth} bytes)` }], flags: notes, fee: prepared.estimatedFee ? `up to ${trx(prepared.estimatedFee)} TRX` : '0 TRX', sign: { family: 'tron', prepared }, next: x.next, step: x.step, spend: x.spend ? { key: 'tron:TRX', amount: x.spend } : undefined }
  }
  const srName = async (a: string) => (await loadSrs(ctx, [a], false).catch(() => [] as TronSr[])).find((s) => s.address === a)

  if (req.op === 'freeze') {
    const amount = parseUnits(String(req.args.amount ?? ''), 6)
    const resource = req.args.resource === 'BANDWIDTH' ? 'BANDWIDTH' : 'ENERGY'
    if (amount < SUN) throw new Error('The freeze minimum is 1 TRX')
    if (amount > st.balance) throw new Error('Not enough TRX')
    const sr = String(req.args.validator ?? '')
    if (sr && !isTronAddress(sr)) throw new Error('Invalid SR address')
    const name = sr ? (await srName(sr))?.name || String(req.args.validatorName || '') : ''
    return build(
      { type: 'FreezeBalanceV2Contract', owner, amount, resource },
      {
        title: 'Freeze TRX',
        journalTitle: `Freeze ${trx(amount)} TRX for ${RES_NAME[resource]}`,
        changes: [{ symbol: 'TRX', amount: '-' + formatUnits(amount, 6) }],
        details: [
          { label: 'You freeze', value: `${trx(amount)} TRX` },
          { label: 'You get', value: `${RES_NAME[resource]} every day and ${votesText(amount / SUN)}` },
          { label: 'Unfreeze', value: `any time, TRX comes back in ${days}` },
          ...(sr ? [{ label: 'Votes', value: `next step: ${name || sr}` }] : [])
        ],
        notes: [{ level: 'info', code: 'tron-freeze', message: `The TRX stays yours, but you cannot spend it until you unfreeze it (it comes back in ${days}). Rewards come only for votes${sr ? ': they are the next step' : ''}` }],
        next: sr ? { net: 'trx', op: 'vote', args: { validator: sr, validatorName: name, mode: 'free', step: '2' } } : undefined,
        step: sr ? { n: 1, of: 2 } : undefined,
        spend: amount
      }
    )
  }

  if (req.op === 'vote') {
    const sr = String(req.args.validator ?? '')
    if (!isTronAddress(sr)) throw new Error('Invalid SR address')
    const mode = req.args.mode === 'all' ? 'all' : 'free'
    const votes = nextVotes(st, sr, mode)
    if (!votes.length) throw new Error(st.power > 0n ? 'All votes are already cast: choose "All votes" to change them' : 'No votes: freeze TRX first')
    const info = await srName(sr)
    const name = info?.name || String(req.args.validatorName || '') || sr
    const add = votes.find((v) => v.address === sr)!.count - (st.votes.find((v) => v.address === sr)?.count ?? 0n)
    const notes: Flag[] = [{ level: 'info', code: 'tron-vote', message: 'The votes replace the whole previous list: the transaction holds the full new list. Rewards start from the next cycle (6 hours)' }]
    if (info?.brokerage === 100) notes.push({ level: 'warn', code: 'tron-broker', message: 'This SR keeps all rewards: votes for it will earn nothing' })
    if (info && info.rank > TRON_PAID_SRS) notes.push({ level: 'warn', code: 'tron-rank', message: 'The SR is below 127th place by votes: no vote rewards' })
    return build(
      { type: 'VoteWitnessContract', owner, votes },
      {
        title: 'Votes for SR',
        journalTitle: `Votes for ${name}: ${add > 0n ? '+' : ''}${add}`,
        changes: [],
        details: [
          { label: 'SR', value: `${name} (${sr})` },
          ...(info?.brokerage !== undefined ? [{ label: 'SR share', value: `${info.brokerage}% of rewards` }] : []),
          ...(info?.apr !== undefined ? [{ label: 'Yield', value: `≈ ${pct(info.apr)} a year, estimated from current votes` }] : []),
          { label: 'New list', value: votes.map((v) => `${v.address === sr ? name : `${v.address.slice(0, 6)}…`}: ${v.count}`).join('; ') }
        ],
        notes,
        step: req.args.step === '2' ? { n: 2, of: 2 } : undefined
      }
    )
  }

  if (req.op === 'unfreeze') {
    const resource = req.args.resource === 'BANDWIDTH' ? 'BANDWIDTH' : 'ENERGY'
    const amount = parseUnits(String(req.args.amount ?? ''), 6)
    if (amount <= 0n) throw new Error('The amount must be greater than zero')
    if (amount > st.frozen[resource]) throw new Error(`Frozen for ${RES_NAME[resource]}: ${trx(st.frozen[resource])} TRX, less than the amount`)
    const used = st.votes.reduce((n, v) => n + v.count, 0n)
    const after = st.power - amount / SUN - (amount % SUN ? 1n : 0n)
    const notes: Flag[] = [{ level: 'info', code: 'tron-unfreeze', message: `TRX comes back in ${days}. Then withdraw it with the "Withdraw" button on the staking screen. ${RES_NAME[resource] === 'energy' ? 'Energy' : 'Bandwidth'} drops right away. The network also withdraws any TRX that is already ready` }]
    if (used > after) notes.push({ level: 'warn', code: 'tron-votes-cut', message: `You will have more votes than frozen TRX: the network reduces each vote proportionally, leaving about ${after > 0n ? after : 0n}. Rewards will go down` })
    return build(
      { type: 'UnfreezeBalanceV2Contract', owner, amount, resource },
      {
        title: 'Unfreeze TRX',
        journalTitle: `Unfreeze ${trx(amount)} TRX`,
        changes: [],
        details: [
          { label: 'You unfreeze', value: `${trx(amount)} TRX (${RES_NAME[resource]})` },
          { label: 'Back in', value: `${days}, around ${whenText(now + p.unfreezeDays * DAY)}` }
        ],
        notes
      }
    )
  }

  if (req.op === 'withdraw') {
    const ready = st.unfreezing.filter((u) => u.expire <= now).reduce((n, u) => n + u.amount, 0n)
    if (!ready) throw new Error('No unfrozen TRX is ready to withdraw yet')
    return build({ type: 'WithdrawExpireUnfreezeContract', owner }, { title: 'Withdraw unfrozen TRX', journalTitle: `Withdraw ${trx(ready)} TRX after unfreezing`, changes: [{ symbol: 'TRX', amount: '+' + formatUnits(ready, 6) }], details: [{ label: 'To wallet', value: `${trx(ready)} TRX` }], notes: [] })
  }

  if (req.op === 'claim') {
    if (!st.reward) throw new Error('No rewards yet')
    if (st.lastWithdraw + DAY > now) throw new Error(`Rewards can be claimed once a day: next time on ${whenText(st.lastWithdraw + DAY)}`)
    return build({ type: 'WithdrawBalanceContract', owner }, { title: 'Claim rewards', journalTitle: `Vote rewards ${trx(st.reward)} TRX`, changes: [{ symbol: 'TRX', amount: '+' + formatUnits(st.reward, 6) }], details: [{ label: 'To wallet', value: `${trx(st.reward)} TRX` }], notes: [] })
  }
  throw new Error('Unknown TRX staking operation')
}

