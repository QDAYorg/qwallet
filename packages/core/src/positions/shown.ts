// What the DeFi tab shows of a portfolio, small enough to keep between visits: the positions in protocols, with the
// fields the list draws. A protocol that fails on a refresh keeps its positions from the last time for a day (as a
// slow network keeps its last coins on Home), so a position does not vanish because one API was down.
// The numbers read from the wallet's history (what was put in, earned, since when) are slow to get: they are kept
// with each position and carried to every later refresh of the same position that has none of its own (one whose
// history run failed or found nothing new), so a refresh never blanks a number that was known.
import type { Portfolio, Position } from './shared/types'

export interface ShownToken {
  symbol: string
  logo?: string
  /** mint / contract, when the provider knows it */
  address?: string
  amount?: number
}
export interface ShownPosition {
  /** this refresh's id (providers number their positions per run) */
  id: string
  /** the same position on every refresh: provider, network, protocol, kind, label and tokens */
  key: string
  /** provider that read it ('wallet-token': a balance row no provider covers, see holdings.ts) */
  source: string
  chain: string
  kind: Position['kind']
  label?: string
  usd: number
  apy?: number
  /** from the wallet's history (history.ts computeEarned) or the protocol's own API; undefined when unknown */
  earned?: number
  invested?: number
  /** unix seconds of the first deposit found in the history */
  since?: number
  protocol: { id: string; name: string; logo?: string; url?: string }
  tokens: ShownToken[]
  /** the token in the wallet this position is (a receipt, a yield token, an LST): "chain|mint" (holdings.ts) */
  held?: string
  /** points or XP the position earns (the position screen) */
  points?: ShownPoints[]
  /** the provider's own facts: LTV, liquidation, expiry, rewards share (the position screen) */
  details?: { label: string; value: string; tone?: 'good' | 'bad' | 'warn' }[]
  /** when a provider last reported it (ms) */
  seenAt: number
}
export interface ShownPoints {
  program: string
  multiplier?: number
  perDay?: number
  total?: number
  url?: string
  note?: string
}
export interface ShownPortfolio {
  at: number
  positions: ShownPosition[]
  /** providers that failed on the last refresh */
  failed: string[]
  /** how each provider did on the last refresh (names and short notes, for "Did not answer" and checks) */
  sources?: { id: string; name: string; state: 'ok' | 'error' | 'skipped'; note?: string }[]
  /** positions shown from an earlier refresh because their provider failed this time */
  kept: number
  /** every token in the wallet a DeFi position stands for, small ones included: Home does not list these */
  held: string[]
  /** when the history numbers were last worked out (ms); missing while only the positions are fresh */
  earnedAt?: number
  /** no Solana node with the wallet's whole history was there: Solana positions show «—» (or older numbers) */
  noSolHistory?: boolean
}
/** a failed provider's positions are kept this long from when it last reported them */
export const KEEP_FAILED_MS = 24 * 3600_000
/** positions worth less than this are not listed */
export const MIN_SHOWN_USD = 0.5

const tokenKey = (chain: string, address: string) => `${chain}|${chain === 'solana' ? address : address.toLowerCase()}`

/** The wallet token a position stands for: its receipt, or the token itself for a yield token the wallet holds. */
export function heldToken(x: Position): string | undefined {
  if (x.kind === 'wallet') return undefined
  const t = x.receiptMint || x.shareToken || ((x.source === 'solana-wallet' || x.source === 'evm-wallet') && x.tokens.length === 1 ? x.tokens[0].address : undefined)
  return t ? tokenKey(x.chain, t) : undefined
}
/** Stable identity of a position between refreshes. */
export function positionKey(x: { source: string; chain: string; protocol: { id: string }; kind: string; label?: string; tokens: { symbol: string; address?: string }[] }): string {
  return [x.source, x.chain, x.protocol.id, x.kind, x.label || '', x.tokens.map((t) => t.address || t.symbol).join('+')].join('|')
}

const shownOf = (x: Position, now: number): ShownPosition => ({
  id: x.id,
  key: positionKey(x),
  source: x.source,
  chain: x.chain,
  kind: x.kind,
  label: x.label,
  usd: x.usd,
  apy: x.apy,
  earned: x.earned,
  invested: x.invested,
  since: x.since,
  protocol: { id: x.protocol.id, name: x.protocol.name, logo: x.protocol.logo, url: x.protocol.url },
  tokens: x.tokens.map((t) => ({ symbol: t.symbol, logo: t.logo, address: t.address, amount: t.amount })),
  held: heldToken(x),
  ...(x.points?.length ? { points: x.points.map((q) => ({ program: q.program, multiplier: q.multiplier, perDay: q.perDay, total: q.total, url: q.url, note: q.note })) } : {}),
  ...(x.details?.length ? { details: x.details.map((d) => ({ label: d.label, value: d.value, tone: d.tone })) } : {}),
  seenAt: now
})

/** earned off by more than this share of what was put in looks like a history that missed something (history.ts) */
const IMPLAUSIBLE = 0.6

/**
 * Gives each position of `next` that has no history numbers the ones `prev` had for the same position, with earned
 * at today's value: a refresh whose history run failed, stopped halfway or found nothing new never blanks what was
 * known. A position's own numbers (a fresh history run, the protocol's API) win; a missing date is still taken.
 * Old numbers that no longer fit the value (most of it withdrawn since) are not carried. Changes `next` in place.
 */
export function carryNumbers(next: ShownPosition[], prev?: ShownPosition[] | null): ShownPosition[] {
  if (!prev?.length) return next
  const before = new Map(prev.map((x) => [x.key, x]))
  for (const x of next) {
    const b = before.get(x.key)
    if (!b || x.kind === 'borrow') continue
    if (x.invested === undefined && x.earned === undefined && b.invested !== undefined && b.invested > 0) {
      const earned = x.usd - b.invested
      if (Math.abs(earned) > b.invested * IMPLAUSIBLE) continue
      x.invested = b.invested
      x.earned = earned
      x.since ??= b.since
    } else if (x.since === undefined && b.since !== undefined && (x.invested !== undefined || x.earned !== undefined || b.invested === undefined)) x.since = b.since
  }
  return next
}

/**
 * The positions to list from a fresh portfolio, with a failed provider's last ones from `prev`. `earned`: the
 * portfolio went through computeEarned, so its history numbers are the current ones. A position without numbers of
 * its own keeps the ones `prev` had for it (carryNumbers), with earned brought to today's value.
 */
export function shownPortfolio(p: Portfolio, prev?: ShownPortfolio | null, now = Date.now(), o: { earned?: boolean } = {}): ShownPortfolio {
  const all = p.positions.filter((x) => x.kind !== 'wallet')
  const positions = carryNumbers(
    all.filter((x) => Math.abs(x.usd) >= MIN_SHOWN_USD).map((x) => shownOf(x, now)),
    prev?.positions
  )
  const failed = [...new Set(p.sources.filter((x) => x.state === 'error').map((x) => x.id))]
  const have = new Set(positions.map((x) => x.key))
  const kept = (prev?.positions || []).filter((x) => failed.includes(x.source) && !have.has(x.key) && now - x.seenAt >= 0 && now - x.seenAt < KEEP_FAILED_MS)
  const held = [...new Set([...all.map(heldToken), ...kept.map((x) => x.held)].filter((x): x is string => !!x))]
  const sources = p.sources.map((x) => ({ id: x.id, name: x.name, state: x.state, note: x.note?.slice(0, 120) }))
  return { at: now, positions: [...positions, ...kept], failed, sources, kept: kept.length, held, earnedAt: o.earned ? now : prev?.earnedAt }
}
