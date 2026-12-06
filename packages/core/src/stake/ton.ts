// TON liquid staking through Tonstakers: TON go to the pool and come back as tsTON, a jetton whose price in TON grows
// every pool round (~18 h); unstaking burns tsTON, and the pool pays TON at once when it has free funds, otherwise
// with a withdrawal NFT that it pays out itself at the end of the round.
//
// Why Tonstakers and not nominator pools: two fixed message bodies that the wallet builds itself (a deposit and a
// TEP-74 burn), a 1 TON minimum, the position read from one get-method, a pool on testnet too, and every failure
// returns the coins (bounceable deposit; a failed burn re-mints the tsTON). TON Whales needs 50 TON, an exact 0.2 TON
// withdrawal sent twice and owner-upgradable code; the official nominator pool is for 10 000 TON and 40 nominators.
//
// Contracts: ton-blockchain/liquid-staking-contract, the commit the mainnet pool reports with get_code_version
// (35d676f6); addresses as in tonstakers-sdk src/constants.ts, read on 14.11.2026 (get_pool_full_data, get_jetton_data).
// The pool's code version is checked before anything is built: an upgrade stops staking until it is reviewed.
import { Address } from '@ton/core'
import '../ton/buffer'
import { formatUnits, parseUnits } from '../sol/tx'
import type { Flag } from '../sol/analyze'
import { TONSTAKERS_LOGO } from './logos'
import { tonAccount, tonCall, tonEstimateFee, tonFriendly, tonGetOk, tonJettonBalance, tonJettonWalletOf, tonParseAddress, tonRunGet, tonSeqno, tonStackCell, tonStackNum, TON_TTL_SECONDS, TONSTAKERS_BURN_ATTACH, TONSTAKERS_DEPOSIT_FEE, type TonNet, type TonPrepared } from '../ton'
import { cachedJson, pct, trimAmount, type NetStakePlan, type StakeCtx, type StakePositionView, type StakeRequest, type StakeView } from './view'

export const TONSTAKERS = {
  main: { pool: 'EQCkWxfyhAkim3g2DjKQQg8T5P4g-Q1-K_jErGcDJZ4i-vqR', master: 'EQC98_qAmNEptUtPc7W6xdHh_ZHrBUFpw5Ft_IzNU20QAJav', codeVersion: 0x35d676f6ac6e35e755ea3c4d7d7cf577627b1cf0n, roundSec: 65_536 },
  // the testnet pool runs older code with the same messages and get-method layout; its rounds are an hour
  test: { pool: 'kQANFsYyYn-GSZ4oajUJmboDURZU-udMHf9JxzO4vYM_hFP3', master: 'kQAiQ2XK7BXePLwemeo-u4wNyjg-wxGeySmaFGEP7R2Mhf4m', codeVersion: 0x77f13c850890517a6b490ef5f109c31b4fa783e7n, roundSec: 3600 }
} as const
const SHARE = 2 ** 24
const NANO = 1_000_000_000n
/** TON the wallet keeps for its own fees when "Max" is pressed. */
const RESERVE = 200_000_000n
const ton = (nano: bigint) => trimAmount(formatUnits(nano, 9))
const netOf = (ctx: StakeCtx): TonNet => ({ testnet: !ctx.mainnet, apiKey: ctx.tonKey })
const cfg = (ctx: StakeCtx) => (ctx.mainnet ? TONSTAKERS.main : TONSTAKERS.test)

/* ---------------- the pool ---------------- */
export interface PoolData {
  state: number
  halted: boolean
  totalBalance: bigint
  optimistic: boolean
  depositsOpen: boolean
  /** share of the profit the pool keeps, a fraction */
  governanceFee: number
  jettonMaster: string
  supply: bigint
  /** the NFT collection that pays this round's delayed withdrawals, if any */
  withdrawalPayout?: string
  requestedForWithdrawal: bigint
  projectedTotalBalance: bigint
  projectedSupply: bigint
}
type Item = [string, any]
const isNull = (it?: Item) => !it || (it[0] === 'list' && !(it[1]?.elements?.length)) || it[0] === 'null'
const addrOf = (it: Item, testnet: boolean) => tonFriendly(tonStackCell(it).beginParse().loadAddress(), testnet, true)

/** get_pool_full_data (pool.func; 30 entries, the order in the repo's docs/get-method-interface.md). */
export function parsePoolData(stack: Item[], testnet: boolean): PoolData {
  if (stack.length < 30) throw new Error('The Tonstakers pool returned incomplete data')
  const n = (i: number) => tonStackNum(stack[i])
  return {
    state: Number(n(0)),
    halted: n(1) !== 0n,
    totalBalance: n(2),
    optimistic: n(4) !== 0n,
    depositsOpen: n(5) !== 0n,
    governanceFee: Number(n(11)) / SHARE,
    jettonMaster: addrOf(stack[12], testnet),
    supply: n(13),
    withdrawalPayout: isNull(stack[16]) ? undefined : addrOf(stack[16], testnet),
    requestedForWithdrawal: n(17),
    projectedTotalBalance: n(28),
    projectedSupply: n(29)
  }
}

/** Yearly yield from the current round: the pool's expected balance after it over the balance now, per round, compounded. */
export function poolApy(p: Pick<PoolData, 'totalBalance' | 'projectedTotalBalance' | 'supply' | 'projectedSupply'>, roundSec: number): number | undefined {
  if (!(p.totalBalance > 0n && p.supply > 0n && p.projectedSupply > 0n)) return undefined
  // per tsTON, so deposits and withdrawals during the round do not count as yield
  const now = Number(p.totalBalance) / Number(p.supply)
  const next = Number(p.projectedTotalBalance) / Number(p.projectedSupply)
  const r = next / now
  if (!(r >= 1 && r < 1.01)) return undefined
  return Math.pow(r, (365 * 86_400) / roundSec) - 1
}
/** TON for `jettons` tsTON at the current rate (what an immediate withdrawal pays, floor). */
export const tonForTsTon = (jettons: bigint, p: Pick<PoolData, 'totalBalance' | 'supply'>) => (p.supply > 0n ? (jettons * p.totalBalance) / p.supply : 0n)
/** tsTON a deposit of `amount` TON mints (the pool mints at the projected rate). */
export const tsTonForTon = (amount: bigint, p: Pick<PoolData, 'projectedTotalBalance' | 'projectedSupply'>) => (p.projectedTotalBalance > 0n ? (amount * p.projectedSupply) / p.projectedTotalBalance : 0n)

async function poolData(ctx: StakeCtx): Promise<PoolData> {
  const net = netOf(ctx)
  const r = await tonRunGet(net, Address.parse(cfg(ctx).pool), 'get_pool_full_data')
  if (!tonGetOk(r.exit)) throw new Error('The Tonstakers pool did not respond')
  const d = parsePoolData(r.stack, net.testnet)
  if (!Address.parse(d.jettonMaster).equals(Address.parse(cfg(ctx).master))) throw new Error('The Tonstakers pool issues a different tsTON than the one the wallet knows: staking is stopped')
  return d
}
/** The pool's code version must be the one this wallet was written for (an upgrade is a new contract to review). */
async function checkVersion(ctx: StakeCtx) {
  const r = await tonRunGet(netOf(ctx), Address.parse(cfg(ctx).pool), 'get_code_version')
  const v = tonGetOk(r.exit) && r.stack.length ? tonStackNum(r.stack[0]) : -1n
  if (v !== cfg(ctx).codeVersion) throw new Error('The Tonstakers pool updated its code. The wallet does not send TON to it until the new version is checked')
}

/** The wallet's tsTON wallet and balance; the jetton wallet must say it belongs to this owner and this master. */
async function tsTon(ctx: StakeCtx, owner: string): Promise<{ wallet: string; balance: bigint }> {
  const net = netOf(ctx)
  const jw = await tonJettonWalletOf(net, Address.parse(cfg(ctx).master), Address.parse(owner))
  const balance = (await tonJettonBalance(net, jw)) ?? 0n
  return { wallet: tonFriendly(jw, net.testnet, true), balance }
}

/** Delayed withdrawals: this wallet's NFTs in the pool's payout collection (toncenter v3 index). */
async function bills(ctx: StakeCtx, owner: string, collection?: string): Promise<number> {
  if (!collection) return 0
  const r = await tonCall<any>(netOf(ctx), '/v3/nft/items', { owner_address: owner, collection_address: collection, limit: 50 }).catch(() => null)
  return Array.isArray(r?.nft_items) ? r.nft_items.length : 0
}

/* ---------------- the screen ---------------- */
export interface TonStakeState {
  balance: bigint
  tsTon: bigint
  pool: PoolData
  bills: number
}
export function tonViewOf(st: TonStakeState, mainnet: boolean, owner: string): StakeView {
  const p = st.pool
  // test rounds last an hour and their projections are not real yields: no estimate there, as for SOL
  const apy = mainnet ? poolApy(p, TONSTAKERS.main.roundSec) : undefined
  const value = tonForTsTon(st.tsTon, p)
  const fee = `${Math.round(p.governanceFee * 100)}%`
  const rate = p.supply > 0n ? Number(p.totalBalance) / Number(p.supply) : undefined
  const positions: StakePositionView[] = []
  if (st.tsTon > 0n)
    positions.push({
      id: 'tston',
      title: 'tsTON',
      meta: [`≈ ${ton(value)} TON`, apy !== undefined ? `≈ ${pct(apy)} a year` : ''].filter(Boolean).join(', '),
      state: { text: 'Earning rewards', tone: 'pos' },
      value: `${ton(st.tsTon)} tsTON`,
      image: TONSTAKERS_LOGO,
      actions: [
        {
          op: 'unstake',
          label: 'Unstake',
          icon: 'x',
          args: {},
          amount: {
            title: 'Unstake from Tonstakers',
            button: 'Continue',
            symbol: 'tsTON',
            decimals: 9,
            max: formatUnits(st.tsTon, 9),
            hints: ['If the pool has free TON, it arrives right away. Otherwise you get a request NFT, and the pool pays out TON at the end of the round (up to 18 hours).', 'Unstaking sends 1.05 TON for processing: almost all of it comes back.']
          }
        }
      ],
      hints: [rate ? `1 tsTON = ${rate.toFixed(4)} TON: the rate grows every pool round (about 18 hours).` : 'The tsTON to TON rate grows every pool round.', `Tonstakers takes ${fee} of rewards. The yield is after that.`],
      link: `https://${mainnet ? '' : 'testnet.'}tonviewer.com/${owner}/jetton/${cfg({ mainnet }).master}`
    })
  if (st.bills)
    positions.push({
      id: 'bills',
      title: 'Unstake at the end of the round',
      meta: `Request NFTs: ${st.bills}`,
      state: { text: 'Pending', tone: 'warn' },
      value: 'TON arrives on its own',
      image: TONSTAKERS_LOGO,
      actions: [],
      hints: ['The pool pays TON to the request NFT holder at the end of the current round, usually within 18 hours. You do not need to do anything.'],
      link: `https://${mainnet ? '' : 'testnet.'}tonviewer.com/${owner}`
    })
  const notes: StakeView['notes'] = []
  if (p.halted || p.state !== 0) notes.push({ level: 'block', message: 'The Tonstakers pool is stopped right now: staking and unstaking are unavailable.' })
  else if (!p.depositsOpen) notes.push({ level: 'warn', message: 'The Tonstakers pool is not accepting new TON right now.' })
  const max = st.balance > TONSTAKERS_DEPOSIT_FEE + RESERVE ? st.balance - TONSTAKERS_DEPOSIT_FEE - RESERVE : 0n
  const canStake = !p.halted && p.state === 0 && p.depositsOpen
  return {
    net: 'ton',
    symbol: 'TON',
    title: 'TON staking',
    staked: formatUnits(value, 9),
    sub: ['Tonstakers', apy !== undefined ? `≈ ${pct(apy)} a year` : ''].filter(Boolean).join(', '),
    positions,
    notes,
    forms: canStake
      ? [
          {
            op: 'stake',
            title: 'Stake TON',
            button: 'Continue',
            symbol: 'TON',
            decimals: 9,
            min: '1',
            max: formatUnits(max, 9),
            balance: formatUnits(st.balance, 9),
            hints: ['You get tsTON: it stays in the wallet and gains value against TON every pool round (about 18 hours).', 'Another 1 TON goes to the pool for processing: almost all of it comes back right away.', `Tonstakers takes ${fee} of rewards${apy !== undefined ? `. ≈ ${pct(apy)} a year is an estimate from the current round, after that fee` : ''}.`]
          }
        ]
      : [],
    empty: 'No stake yet. TON in Tonstakers becomes tsTON, which gains value every pool round, and you can unstake at any time.',
    explorer: `https://${mainnet ? '' : 'testnet.'}tonviewer.com/${owner}`
  }
}

export async function tonStakeView(ctx: StakeCtx): Promise<StakeView> {
  const owner = ctx.ton
  if (!owner) throw new Error('This wallet has no TON address')
  const net = netOf(ctx)
  // toncenter without a key allows about one request a second: the pool's data is kept for a minute
  const pool = await cachedJson(ctx, `ton:pool:${net.testnet ? 'test' : 'main'}`, 60_000, async () => JSON.parse(JSON.stringify(await poolData(ctx), (_k, v) => (typeof v === 'bigint' ? '#' + v : v))))
  const p = JSON.parse(JSON.stringify(pool), (_k, v) => (typeof v === 'string' && /^#-?\d+$/.test(v) ? BigInt(v.slice(1)) : v)) as PoolData
  const acc = await tonAccount(net, Address.parse(owner))
  const t = await tsTon(ctx, owner)
  const b = await bills(ctx, owner, p.withdrawalPayout)
  return tonViewOf({ balance: acc.balance, tsTon: t.balance, pool: p, bills: b }, ctx.mainnet, owner)
}

/* ---------------- operations ---------------- */
/** A message of this wallet carrying a Tonstakers body; fee by toncenter's emulation (the wallet's own part). */
async function prepareMsg(ctx: StakeCtx, m: Pick<TonPrepared, 'to' | 'assetId' | 'amount' | 'jettonWallet' | 'attachedTon' | 'stake'>): Promise<{ p: TonPrepared; walletBalance: bigint }> {
  const owner = ctx.ton!
  const net = netOf(ctx)
  const from = Address.parse(owner)
  const acc = await tonAccount(net, from)
  if (acc.state === 'frozen') throw new Error('The TON wallet is frozen for unpaid storage fees')
  if (acc.balance === 0n) throw new Error('The wallet has no TON')
  const deploy = acc.state !== 'active'
  const seqno = deploy ? 0 : await tonSeqno(net, from)
  const p: TonPrepared = { from: owner, seqno, deploy, validUntil: acc.now + TON_TTL_SECONDS, estimatedFee: 0n, bounce: true, ...m }
  p.estimatedFee = await tonEstimateFee(net, p, ctx.tonPub)
  return { p, walletBalance: acc.balance }
}

export async function tonStakePlan(req: StakeRequest, ctx: StakeCtx, now = Date.now()): Promise<NetStakePlan> {
  const owner = ctx.ton
  if (!owner || !tonParseAddress(owner)) throw new Error('This wallet has no TON address')
  const c = cfg(ctx)
  const network = ctx.mainnet ? 'TON' : 'TON Testnet'
  const base = { req, network, testnet: !ctx.mainnet, family: 'ton' as const, symbol: 'TON', expiresAt: now + 90_000 }
  await checkVersion(ctx)
  const pool = await poolData(ctx)
  if (pool.halted || pool.state !== 0) throw new Error('The Tonstakers pool is stopped right now')
  const fee = `${Math.round(pool.governanceFee * 100)}%`
  const finish = (p: TonPrepared, x: { title: string; journalTitle: string; changes: NetStakePlan['changes']; details: NetStakePlan['details']; notes: Flag[]; spend: bigint }): NetStakePlan => ({
    ...base,
    title: x.title,
    journalTitle: x.journalTitle,
    changes: x.changes,
    details: x.details,
    flags: [...(p.deploy ? [{ level: 'info' as const, code: 'ton-deploy', message: 'This is the wallet\'s first operation on TON: the network activates the wallet along with it' }] : []), ...x.notes],
    fee: `up to ${ton(p.estimatedFee)} TON`,
    sign: { family: 'ton', prepared: p },
    spend: { key: 'ton:TON', amount: x.spend }
  })

  if (req.op === 'stake') {
    const amount = parseUnits(String(req.args.amount ?? ''), 9)
    if (amount < NANO) throw new Error('The Tonstakers staking minimum is 1 TON')
    if (!pool.depositsOpen) throw new Error('The Tonstakers pool is not accepting new TON right now')
    const out = tsTonForTon(amount, pool)
    if (out <= 0n) throw new Error('The amount is too small for the pool')
    const { p, walletBalance } = await prepareMsg(ctx, { to: c.pool, assetId: 'TON', amount, stake: { kind: 'deposit' } })
    if (walletBalance < amount + TONSTAKERS_DEPOSIT_FEE + p.estimatedFee) throw new Error(`Not enough TON: besides the amount you need 1 TON for pool processing and the network fee`)
    return finish(p, {
      title: 'TON staking in Tonstakers',
      journalTitle: `Stake ${ton(amount)} TON in Tonstakers`,
      changes: [
        { symbol: 'TON', amount: '-' + formatUnits(amount + TONSTAKERS_DEPOSIT_FEE, 9) },
        { symbol: 'tsTON', amount: '+' + formatUnits(out, 9) }
      ],
      details: [
        { label: 'Pool', value: `Tonstakers ${c.pool}` },
        { label: 'To stake', value: `${ton(amount)} TON` },
        { label: 'For processing', value: '1 TON, almost all of it comes back right away' },
        { label: 'You get', value: `${ton(out)} tsTON at the pool rate` }
      ],
      notes: [
        { level: 'info', code: 'ton-pool', message: `tsTON stays in this wallet, and its rate to TON grows every round (about 18 hours). Tonstakers takes ${fee} of rewards` },
        { level: 'info', code: 'ton-bounce', message: 'If the pool does not accept the TON, the message bounces back with it: it is sent as bounceable' }
      ],
      spend: amount + TONSTAKERS_DEPOSIT_FEE
    })
  }

  if (req.op === 'unstake') {
    const amount = parseUnits(String(req.args.amount ?? ''), 9)
    if (amount <= 0n) throw new Error('The amount must be greater than zero')
    const t = await tsTon(ctx, owner)
    if (amount > t.balance) throw new Error(`The wallet has ${ton(t.balance)} tsTON: less than the amount to unstake`)
    const payout = tonForTsTon(amount, pool)
    const poolTon = BigInt((await tonCall<string>(netOf(ctx), '/v2/getAddressBalance', { address: c.pool })) ?? '0')
    // the pool pays at once when its free balance (minus a 10 TON reserve) covers it; else a withdrawal NFT
    const instant = pool.optimistic && poolTon - 10n * NANO > payout
    const { p, walletBalance } = await prepareMsg(ctx, { to: c.pool, assetId: c.master, amount, jettonWallet: t.wallet, attachedTon: TONSTAKERS_BURN_ATTACH, stake: { kind: 'burn', waitTillRoundEnd: false, fillOrKill: false } })
    if (walletBalance < TONSTAKERS_BURN_ATTACH + p.estimatedFee) throw new Error('Not enough TON: unstaking needs 1.05 TON for processing')
    return finish(p, {
      title: 'Unstake from Tonstakers',
      journalTitle: `Unstake ${ton(amount)} tsTON from Tonstakers`,
      changes: [
        { symbol: 'tsTON', amount: '-' + formatUnits(amount, 9) },
        ...(instant ? [{ symbol: 'TON', amount: '+' + formatUnits(payout, 9) }] : [])
      ],
      details: [
        { label: 'You unstake', value: `${ton(amount)} tsTON` },
        { label: instant ? 'You get now' : 'You get at the end of the round', value: `≈ ${ton(payout)} TON at the pool rate` },
        { label: 'For processing', value: '1.05 TON, almost all of it comes back' },
        { label: 'tsTON wallet', value: t.wallet }
      ],
      notes: [
        instant
          ? { level: 'info', code: 'ton-instant', message: 'The pool has free TON right now: it arrives right away. If there is not enough by the time the block is written, you get a request NFT instead, and the pool pays it at the end of the round' }
          : { level: 'info', code: 'ton-bill', message: 'The pool is low on free TON right now: you get a request NFT, and the pool pays TON for it at the end of the round (up to 18 hours)' },
        { level: 'info', code: 'ton-burn', message: 'The tsTON is burned in your tsTON wallet. If the pool refuses, the tsTON comes back and only the fee is lost' }
      ],
      spend: TONSTAKERS_BURN_ATTACH
    })
  }
  throw new Error('Unknown TON staking operation')
}

