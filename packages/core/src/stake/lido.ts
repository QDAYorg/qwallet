// Ethereum liquid staking through Lido: ETH goes in with submit() and comes back as stETH, whose balance grows every
// day by the rewards. The way out is Lido's withdrawal queue: an exact approval of the stETH to the queue, a request
// (an NFT that stands for it), and once Lido finalizes it, a claim of the ETH. Every step is one transaction the wallet
// builds here and simulates before the preview.
//
// Addresses: https://docs.lido.fi/deployed-contracts/ (protocol v4.1.0), checked on 14.11.2026 by reading name(),
// symbol() and the queue state on-chain. Only mainnet is offered: in Sepolia, the test network this wallet uses,
// Lido's deployment is "fully deprecated" in the same docs, its oracle stopped reporting in 2025 and the withdrawal
// queue is paused (getLastRequestId() = 0); Lido's own test network is Hoodi, which the wallet does not use.
import { encodeFunctionData, parseAbi, type Hex } from 'viem'
import { analyzeEvm, client, type EvmAnalysis, type EvmChange, type EvmTx } from '../evm/ops'
import { getJson } from '../rpc'
import { formatUnits, parseUnits } from '../sol/tx'
import type { Flag } from '../sol/analyze'
import { LIDO_LOGO } from './logos'
import { cachedJson, pct, shortAddr, trimAmount, untilText, whenText, type NetStakePlan, type StakeCtx, type StakePositionView, type StakeRequest, type StakeView } from './view'

export const LIDO_DOCS = 'https://docs.lido.fi/deployed-contracts/'
export const LIDO = {
  chainId: 1,
  /** Lido / stETH (proxy) */
  steth: '0xae7ab96520DE3A18E5e111B5EaAb095312D7fE84',
  /** WithdrawalQueueERC721 (proxy): requests are NFTs called unstETH */
  queue: '0x889edC2eDab5f40e902b864aD4d7AdE8E412F9B1',
  wsteth: '0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0'
} as const
export const LIDO_APR_URL = 'https://eth-api.lido.fi/v1/protocol/steth/apr/sma'
export const LIDO_WQ_URL = 'https://wq-api.lido.fi/v2/request-time'
/** WithdrawalQueue limits per request id (MIN_STETH_WITHDRAWAL_AMOUNT, MAX_STETH_WITHDRAWAL_AMOUNT). */
export const LIDO_MIN_REQUEST = 100n
export const LIDO_MAX_REQUEST = 1000n * 10n ** 18n
/** Gas the wallet keeps for the stake transaction when "Max" is pressed (submit takes about 80 000). */
const STAKE_GAS_RESERVE = 150_000n

export const STETH_ABI = parseAbi([
  'function submit(address _referral) payable returns (uint256)',
  'function balanceOf(address) view returns (uint256)',
  'function allowance(address owner, address spender) view returns (uint256)',
  'function approve(address spender, uint256 amount) returns (bool)',
  'function isStakingPaused() view returns (bool)',
  'function getCurrentStakeLimit() view returns (uint256)'
])
export const QUEUE_ABI = parseAbi([
  'function requestWithdrawals(uint256[] _amounts, address _owner) returns (uint256[] requestIds)',
  'function getWithdrawalRequests(address _owner) view returns (uint256[] requestsIds)',
  'struct WithdrawalRequestStatus { uint256 amountOfStETH; uint256 amountOfShares; address owner; uint256 timestamp; bool isFinalized; bool isClaimed; }',
  'function getWithdrawalStatus(uint256[] _requestIds) view returns (WithdrawalRequestStatus[] statuses)',
  'function getLastCheckpointIndex() view returns (uint256)',
  'function findCheckpointHints(uint256[] _requestIds, uint256 _firstIndex, uint256 _lastIndex) view returns (uint256[] hintIds)',
  'function getClaimableEther(uint256[] _requestIds, uint256[] _hints) view returns (uint256[] claimableEthValues)',
  'function claimWithdrawals(uint256[] _requestIds, uint256[] _hints)',
  'function isPaused() view returns (bool)',
  'function isBunkerModeActive() view returns (bool)'
])

const eth = (wei: bigint) => trimAmount(formatUnits(wei, 18))
const ZERO = '0x0000000000000000000000000000000000000000' as const

/* ---------------- Lido's public data ---------------- */
/** stETH yearly yield (fraction) from Lido's API: the 7-day simple moving average, already net of Lido's 10% fee. */
export function parseLidoApr(json: any): number | undefined {
  const x = Number(json?.data?.smaApr)
  return Number.isFinite(x) && x > 0 && x < 50 ? x / 100 : undefined
}
export const lidoApr = (ctx: StakeCtx) => cachedJson(ctx, 'eth:apr', 6 * 3600_000, async () => parseLidoApr(await getJson(LIDO_APR_URL, { timeoutMs: 12_000, retries: 1 }))).catch(() => undefined)

/** Lido's estimate of when pending requests finalize (ms since epoch), by id; finalized ones are left out. */
export function parseWaitTimes(json: unknown, ids: bigint[]): Map<string, number> {
  const out = new Map<string, number>()
  if (!Array.isArray(json)) return out
  json.forEach((r: any, i) => {
    const at = Date.parse(String(r?.requestInfo?.finalizationAt ?? ''))
    const id = r?.requestInfo?.requestId ?? (ids[i] !== undefined ? String(ids[i]) : undefined)
    if (r?.status === 'calculated' && Number.isFinite(at) && id !== undefined) out.set(String(id), at)
  })
  return out
}
async function waitTimes(ctx: StakeCtx, ids: bigint[]): Promise<Map<string, number>> {
  if (!ids.length) return new Map()
  const list = ids.slice(0, 20)
  const key = 'eth:wq:' + list.join(',')
  const rows = await cachedJson(ctx, key, 10 * 60_000, () => getJson(`${LIDO_WQ_URL}?${list.map((i) => `ids=${i}`).join('&')}`, { timeoutMs: 10_000, retries: 0 })).catch(() => null)
  return parseWaitTimes(rows, list)
}

/* ---------------- reading the position ---------------- */
export interface LidoRequest {
  id: bigint
  amountOfStETH: bigint
  owner: string
  timestamp: bigint
  isFinalized: boolean
  isClaimed: boolean
  /** ETH it pays out now (finalized, not claimed) */
  claimable?: bigint
  hint?: bigint
}
export interface LidoState {
  steth: bigint
  ethBalance: bigint
  requests: LidoRequest[]
  stakingPaused: boolean
  stakeLimit: bigint
  queuePaused: boolean
  bunker: boolean
  maxFeePerGas: bigint
}

const read = <T>(fn: string, args: unknown[] = [], abi: any = STETH_ABI, address: `0x${string}` = LIDO.steth) => client(LIDO.chainId).readContract({ address, abi, functionName: fn as any, args: args as any }) as Promise<T>
const q = <T>(fn: string, args: unknown[] = []) => read<T>(fn, args, QUEUE_ABI, LIDO.queue)

/** Hints and the ETH each finalized request pays: what claimWithdrawals needs. */
async function claimInfo(ids: bigint[]): Promise<{ ids: bigint[]; hints: bigint[]; claimable: bigint[] }> {
  const sorted = [...ids].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  if (!sorted.length) return { ids: [], hints: [], claimable: [] }
  const last = await q<bigint>('getLastCheckpointIndex')
  const hints = await q<readonly bigint[]>('findCheckpointHints', [sorted, 1n, last])
  const claimable = await q<readonly bigint[]>('getClaimableEther', [sorted, hints])
  return { ids: sorted, hints: [...hints], claimable: [...claimable] }
}

export async function lidoState(owner: `0x${string}`): Promise<LidoState> {
  const c = client(LIDO.chainId)
  const [steth, ethBalance, ids, stakingPaused, stakeLimit, queuePaused, bunker, fees] = await Promise.all([
    read<bigint>('balanceOf', [owner]),
    c.getBalance({ address: owner }),
    q<readonly bigint[]>('getWithdrawalRequests', [owner]),
    read<boolean>('isStakingPaused'),
    read<bigint>('getCurrentStakeLimit'),
    q<boolean>('isPaused'),
    q<boolean>('isBunkerModeActive'),
    c.estimateFeesPerGas().catch(() => ({ maxFeePerGas: 50n * 10n ** 9n }))
  ])
  let requests: LidoRequest[] = []
  if (ids.length) {
    const st = await q<readonly { amountOfStETH: bigint; owner: string; timestamp: bigint; isFinalized: boolean; isClaimed: boolean }[]>('getWithdrawalStatus', [ids])
    requests = ids.map((id, i) => ({ id, amountOfStETH: st[i].amountOfStETH, owner: st[i].owner, timestamp: st[i].timestamp, isFinalized: st[i].isFinalized, isClaimed: st[i].isClaimed })).filter((r) => !r.isClaimed)
    const ready = requests.filter((r) => r.isFinalized)
    if (ready.length) {
      const ci = await claimInfo(ready.map((r) => r.id))
      ci.ids.forEach((id, i) => {
        const r = requests.find((x) => x.id === id)!
        r.claimable = ci.claimable[i]
        r.hint = ci.hints[i]
      })
    }
  }
  return { steth, ethBalance, requests, stakingPaused, stakeLimit, queuePaused, bunker, maxFeePerGas: fees.maxFeePerGas ?? 50n * 10n ** 9n }
}

/* ---------------- the screen ---------------- */
export function lidoMainnetOnly(): StakeView {
  return {
    net: 'eth',
    symbol: 'ETH',
    title: 'ETH staking',
    staked: '0',
    positions: [],
    notes: [{ level: 'info', message: 'Lido works only on mainnet. On the Sepolia testnet its contracts are outdated and the withdrawal queue is stopped.' }],
    forms: [],
    mainnetOnly: true,
    empty: ''
  }
}

/** The view from a read state (pure: the tests feed it recorded and made-up states). */
export function lidoViewOf(st: LidoState, owner: string, apr?: number, waits = new Map<string, number>(), now = Date.now()): StakeView {
  const reserve = st.maxFeePerGas * STAKE_GAS_RESERVE
  const max = st.ethBalance > reserve ? st.ethBalance - reserve : 0n
  const aprText = apr !== undefined ? `≈ ${pct(apr)} a year` : undefined
  const positions: StakePositionView[] = []
  if (st.steth > 0n)
    positions.push({
      id: 'steth',
      title: 'stETH',
      meta: ['Lido', aprText].filter(Boolean).join(', '),
      state: { text: 'Earning rewards', tone: 'pos' },
      value: `${eth(st.steth)} stETH`,
      image: LIDO_LOGO,
      actions: st.queuePaused
        ? []
        : [
            {
              op: 'request',
              label: 'Unstake',
              icon: 'x',
              args: {},
              amount: {
                title: 'Unstake from Lido',
                button: 'Continue',
                symbol: 'stETH',
                decimals: 18,
                max: formatUnits(st.steth, 18),
                hints: ['Unstaking goes through the Lido queue: usually 1 to 5 days. When the request is ready, claim the ETH in a separate operation.', 'The wallet asks for two signatures: an approval for the Lido queue for exactly this amount of stETH, then the request itself.']
              }
            }
          ],
      hints: ['Rewards are already in the balance: stETH grows every day.', 'If you need ETH right away, swap stETH in "Swap" at the market rate.'],
      link: `https://etherscan.io/token/${LIDO.steth}?a=${owner}`
    })
  for (const r of st.requests) {
    const ready = r.isFinalized
    const wait = waits.get(String(r.id))
    positions.push({
      id: 'req:' + r.id,
      title: `Withdrawal request #${r.id}`,
      meta: ready ? 'ETH ready to claim' : wait ? `ready ${untilText(wait, now)}` : 'usually 1 to 5 days',
      state: ready ? { text: 'Ready', tone: 'pos' } : { text: 'In queue', tone: 'warn' },
      image: LIDO_LOGO,
      value: `${eth(ready && r.claimable !== undefined ? r.claimable : r.amountOfStETH)} ETH`,
      actions: ready && r.claimable ? [{ op: 'claim', label: 'Claim ETH', icon: 'receive', args: { ids: String(r.id) } }] : [],
      hints: [`Created ${whenText(Number(r.timestamp) * 1000)}.`, ...(ready ? [] : [wait ? `Lido expects to process it on ${whenText(wait)}.` : 'The time depends on the Lido queue.', 'This amount no longer earns rewards.'])],
      link: `https://etherscan.io/nft/${LIDO.queue}/${r.id}`
    })
  }
  const notes: StakeView['notes'] = []
  if (st.stakingPaused || st.stakeLimit === 0n) notes.push({ level: 'block', message: 'Lido is not accepting new ETH right now: the protocol has paused staking.' })
  if (st.queuePaused) notes.push({ level: 'warn', message: 'The Lido withdrawal queue is paused: new requests are not accepted right now.' })
  if (st.bunker) notes.push({ level: 'warn', message: 'Lido is in protective mode: withdrawal requests take longer than usual.' })
  return {
    net: 'eth',
    symbol: 'ETH',
    title: 'ETH staking',
    staked: formatUnits(st.steth, 18),
    sub: ['Lido', aprText].filter(Boolean).join(', '),
    positions,
    notes,
    forms:
      st.stakingPaused || st.stakeLimit === 0n
        ? []
        : [
            {
              op: 'stake',
              title: 'Stake ETH',
              button: 'Continue',
              symbol: 'ETH',
              decimals: 18,
              max: formatUnits(max, 18),
              balance: formatUnits(st.ethBalance, 18),
              hints: ['You get stETH at almost 1 to 1. Its balance grows every day by the rewards.', `Lido takes 10% of rewards${aprText ? `, the yield of ${aprText} is after that` : ''}. The wallet keeps some ETH for gas.`]
            }
          ],
    empty: 'No stake yet. ETH in Lido becomes stETH, which grows by the rewards every day, and you can unstake through the Lido queue.',
    explorer: `https://etherscan.io/address/${owner}`
  }
}

export async function lidoView(ctx: StakeCtx): Promise<StakeView> {
  if (!ctx.mainnet) return lidoMainnetOnly()
  if (!ctx.evm) throw new Error('This wallet has no EVM address')
  const [st, apr] = await Promise.all([lidoState(ctx.evm), lidoApr(ctx)])
  const waits = await waitTimes(ctx, st.requests.filter((r) => !r.isFinalized).map((r) => r.id))
  return lidoViewOf(st, ctx.evm, apr, waits)
}

/* ---------------- operations ---------------- */
/** Amounts per request id: Lido takes at most 1000 stETH in one. */
export function splitRequest(amount: bigint): bigint[] {
  if (amount < LIDO_MIN_REQUEST) throw new Error('The amount is too small for a Lido request')
  const out: bigint[] = []
  let left = amount
  while (left > LIDO_MAX_REQUEST) {
    out.push(LIDO_MAX_REQUEST)
    left -= LIDO_MAX_REQUEST
  }
  // a tail below the minimum is merged into the previous part
  if (left < LIDO_MIN_REQUEST && out.length) {
    out[out.length - 1] -= LIDO_MIN_REQUEST
    left += LIDO_MIN_REQUEST
  }
  out.push(left)
  return out
}

const isSteth = (c: EvmChange) => c.token !== 'native' && c.token.toLowerCase() === LIDO.steth.toLowerCase()
const isQueueNft = (c: EvmChange) => c.token !== 'native' && c.token.toLowerCase() === LIDO.queue.toLowerCase()
const native = (a: EvmAnalysis) => a.changes.filter((c) => c.token === 'native').reduce((n, c) => n + c.delta, 0n)
const stethDelta = (a: EvmAnalysis) => a.changes.filter(isSteth).reduce((n, c) => n + c.delta, 0n)

/**
 * The simulation must show what the wallet built: nothing but the expected ETH and stETH moves (stETH may be 1–2 wei
 * short: Lido rounds shares down). Anything else blocks the operation.
 */
export function checkLidoSimulation(op: 'stake' | 'approve' | 'request' | 'claim', amount: bigint, a: EvmAnalysis): Flag[] {
  if (a.error) return []
  const bad = (what: string): Flag[] => [{ level: 'block', code: 'lido-sim', message: `The simulation does not match what the wallet built: ${what}. Signing canceled` }]
  const others = a.changes.filter((c) => c.token !== 'native' && !isSteth(c) && !isQueueNft(c))
  if (others.length) return bad(`other tokens change (${others.map((c) => c.symbol).join(', ')})`)
  const n = native(a)
  const s = stethDelta(a)
  const close = (x: bigint, want: bigint) => x <= want && x >= want - 2n
  if (op === 'stake') return n === -amount && close(s, amount) ? [] : bad('ETH and stETH do not match the amount')
  if (op === 'approve') return n === 0n && s === 0n ? [] : bad('the approval moves funds')
  if (op === 'request') return n === 0n && close(-s, amount) ? [] : bad('the wrong amount of stETH leaves the wallet')
  return n === amount && s === 0n ? [] : bad('the wrong amount of ETH arrives')
}

/** The simulation's changes as the preview shows them; the queue's NFT is one request ticket per id. */
function shown(a: EvmAnalysis): NetStakePlan['changes'] {
  return a.changes.map((c) => (isQueueNft(c) ? { symbol: 'Lido request NFT', amount: (c.delta > 0n ? '+' : '') + c.delta.toString() } : { symbol: isSteth(c) ? 'stETH' : c.symbol, amount: (c.delta > 0n ? '+' : '') + formatUnits(c.delta, c.decimals) }))
}

const tx = (from: `0x${string}`, to: `0x${string}`, data: Hex, value: bigint, expect: EvmChange[]): EvmTx => ({ chainId: LIDO.chainId, from, to, value, data, expect })
const stethChange = (delta: bigint): EvmChange => ({ token: LIDO.steth, symbol: 'stETH', decimals: 18, delta })

export async function lidoPlan(req: StakeRequest, ctx: StakeCtx, now = Date.now()): Promise<NetStakePlan> {
  if (!ctx.mainnet) throw new Error('Lido works only on mainnet')
  const owner = ctx.evm
  if (!owner) throw new Error('This wallet has no EVM address')
  const base = { req, network: 'Ethereum', testnet: false, family: 'evm' as const, chainId: LIDO.chainId, expiresAt: now + 90_000 }
  const finish = (t: EvmTx, an: EvmAnalysis, op: 'stake' | 'approve' | 'request' | 'claim', amount: bigint, p: { title: string; journalTitle: string; symbol: string; details: NetStakePlan['details']; notes: Flag[]; next?: StakeRequest; step?: NetStakePlan['step'] }): NetStakePlan => {
    const flags = [...an.flags, ...checkLidoSimulation(op, amount, an), ...p.notes]
    const blocked = flags.some((f) => f.level === 'block')
    return { ...base, title: p.title, journalTitle: p.journalTitle, symbol: p.symbol, details: p.details, flags, changes: shown(an), fee: `up to ${eth(an.feeWei)} ETH`, sign: blocked ? undefined : { family: 'evm', tx: t, analysis: an }, next: blocked ? undefined : p.next, step: p.step }
  }

  if (req.op === 'stake') {
    const amount = parseUnits(String(req.args.amount ?? ''), 18)
    if (amount <= 0n) throw new Error('The amount must be greater than zero')
    const [paused, limit, apr] = await Promise.all([read<boolean>('isStakingPaused'), read<bigint>('getCurrentStakeLimit'), lidoApr(ctx)])
    if (paused || limit === 0n) throw new Error('Lido is not accepting new ETH right now: the protocol has paused staking')
    if (amount > limit) throw new Error(`Lido accepts at most ${eth(limit)} ETH at a time right now`)
    const t = tx(owner, LIDO.steth, encodeFunctionData({ abi: STETH_ABI, functionName: 'submit', args: [ZERO] }), amount, [{ token: 'native', symbol: 'ETH', decimals: 18, delta: -amount }, stethChange(amount)])
    const an = await analyzeEvm(t)
    return finish(t, an, 'stake', amount, {
      title: 'ETH staking in Lido',
      journalTitle: `Stake ${eth(amount)} ETH in Lido`,
      symbol: 'ETH',
      details: [
        { label: 'Protocol', value: `Lido, stETH contract ${LIDO.steth}` },
        { label: 'You give', value: `${eth(amount)} ETH` },
        { label: 'You get', value: `≈ ${eth(amount)} stETH (Lido rounds down by 1 to 2 wei)` },
        ...(apr !== undefined ? [{ label: 'Yield', value: `≈ ${pct(apr)} a year, 7-day average from Lido, after the 10% Lido fee` }] : [])
      ],
      notes: [
        { level: 'info', code: 'lido-token', message: 'stETH stays in this wallet and grows by the rewards every day. To get ETH back, use the Lido withdrawal queue (usually 1 to 5 days) or swap the stETH' },
        { level: 'info', code: 'lido-risk', message: 'The ETH is held in Lido contracts: you carry the protocol risk, as with any staking' }
      ]
    })
  }

  if (req.op === 'request') {
    const amount = parseUnits(String(req.args.amount ?? ''), 18)
    if (amount <= 0n) throw new Error('The amount must be greater than zero')
    const [balance, allowance, paused, bunker] = await Promise.all([read<bigint>('balanceOf', [owner]), read<bigint>('allowance', [owner, LIDO.queue]), q<boolean>('isPaused'), q<boolean>('isBunkerModeActive')])
    if (paused) throw new Error('The Lido withdrawal queue is paused right now: requests are not accepted')
    // never more than a fresh balance: the queue would revert with BALANCE_EXCEEDED
    if (amount > balance) throw new Error(`The wallet has ${eth(balance)} stETH: less than the amount to unstake`)
    const parts = splitRequest(amount)
    const extra: Flag[] = bunker ? [{ level: 'warn', code: 'lido-bunker', message: 'Lido is in protective mode: the request may take much longer than usual' }] : []
    if (allowance < amount) {
      const t = tx(owner, LIDO.steth, encodeFunctionData({ abi: STETH_ABI, functionName: 'approve', args: [LIDO.queue, amount] }), 0n, [])
      const an = await analyzeEvm(t)
      return finish(t, an, 'approve', amount, {
        title: 'Approval for unstake',
        journalTitle: `Approval for ${eth(amount)} stETH for the Lido queue`,
        symbol: 'stETH',
        details: [
          { label: 'Approved spender', value: `Lido withdrawal queue ${LIDO.queue}` },
          { label: 'Amount', value: `${eth(amount)} stETH, exactly for this unstake` }
        ],
        notes: [{ level: 'info', code: 'lido-approve', message: 'Step 1 of 2: the Lido queue can take exactly this amount of stETH. The wallet never gives unlimited approvals. The withdrawal request is the next step' }, ...extra],
        next: req,
        step: { n: 1, of: 2 }
      })
    }
    const t = tx(owner, LIDO.queue, encodeFunctionData({ abi: QUEUE_ABI, functionName: 'requestWithdrawals', args: [parts, owner] }), 0n, [stethChange(-amount)])
    const an = await analyzeEvm(t)
    return finish(t, an, 'request', amount, {
      title: 'Unstake from Lido',
      journalTitle: `Withdrawal request for ${eth(amount)} stETH from Lido`,
      symbol: 'stETH',
      details: [
        { label: 'You give', value: `${eth(amount)} stETH to the Lido queue` },
        { label: 'Requests', value: parts.length === 1 ? '1 (NFT to this wallet)' : `${parts.length}: Lido takes up to 1000 stETH per request` },
        { label: 'Queue', value: LIDO.queue }
      ],
      notes: [{ level: 'info', code: 'lido-queue', message: 'Rewards on this amount stop. The ETH becomes available when Lido processes the request (usually 1 to 5 days). Then a "Claim ETH" button appears on the staking screen' }, ...extra]
    })
  }

  if (req.op === 'claim') {
    const want = String(req.args.ids ?? '')
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean)
    if (!want.length || want.some((x) => !/^\d{1,30}$/.test(x))) throw new Error('Invalid request number')
    const ids = want.map((x) => BigInt(x))
    const st = await q<readonly { amountOfStETH: bigint; owner: string; isFinalized: boolean; isClaimed: boolean }[]>('getWithdrawalStatus', [ids])
    st.forEach((r, i) => {
      if (r.owner.toLowerCase() !== owner.toLowerCase()) throw new Error(`Request #${ids[i]} belongs to another address`)
      if (r.isClaimed) throw new Error(`The ETH for request #${ids[i]} has already been claimed`)
      if (!r.isFinalized) throw new Error(`Request #${ids[i]} is still in the Lido queue`)
    })
    const ci = await claimInfo(ids)
    const total = ci.claimable.reduce((n, x) => n + x, 0n)
    if (total <= 0n) throw new Error('There is nothing to claim for this request')
    const t = tx(owner, LIDO.queue, encodeFunctionData({ abi: QUEUE_ABI, functionName: 'claimWithdrawals', args: [ci.ids, ci.hints] }), 0n, [{ token: 'native', symbol: 'ETH', decimals: 18, delta: total }])
    const an = await analyzeEvm(t)
    return finish(t, an, 'claim', total, {
      title: 'Claim ETH from Lido',
      journalTitle: `Claim ${eth(total)} ETH from Lido`,
      symbol: 'ETH',
      details: [
        { label: 'Requests', value: ci.ids.map((i) => '#' + i).join(', ') },
        { label: 'You get', value: `${eth(total)} ETH` },
        { label: 'Queue', value: shortAddr(LIDO.queue) }
      ],
      notes: [{ level: 'info', code: 'lido-claim', message: 'The ETH from the ready request goes to this wallet, and the request NFT is burned' }]
    })
  }
  throw new Error('Unknown Lido operation')
}
