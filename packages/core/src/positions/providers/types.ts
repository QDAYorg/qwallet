import type { Position, PositionKind, Protocol, TokenAmount, UnknownAsset, Wallet } from '../shared/types'

export interface ProviderCtx {
  wallet: Wallet
  keys: { zerion?: string; debank?: string; helius?: string }
}

export interface ProviderResult {
  positions: Position[]
  unknown?: UnknownAsset[]
  note?: string
  /** chain|token keys whose live balance this provider checked (zero included); they override aggregator balances */
  covered?: string[]
}

export interface Provider {
  id: string
  name: string
  /** 'aggregator' results are dropped where a 'native' provider already covers the same protocol on the same chain. */
  tier: 'native' | 'aggregator' | 'wallet'
  /** Return a string to skip with that reason, or null to run. */
  skip(ctx: ProviderCtx): string | null
  run(ctx: ProviderCtx): Promise<ProviderResult>
}

let seq = 0
export function makePosition(
  p: Omit<Position, 'id' | 'usd'> & { usd?: number }
): Position {
  const usd = p.usd ?? p.tokens.reduce((s, t) => s + t.usd, 0) * (p.kind === 'borrow' ? -1 : 1)
  return { ...p, usd, id: `${p.source}:${p.walletId}:${p.chain}:${p.protocol.id}:${p.kind}:${seq++}` }
}

/** Normalize a protocol display name into a slug: "Aave V3" -> "aave", "Kamino Lend" -> "kamino". */
export function protocolSlug(name: string): string {
  const s = name
    .toLowerCase()
    .replace(/\(.*?\)/g, ' ')
    .replace(/[^a-z0-9 ]+/g, ' ')
    .trim()
  const first = s.split(/\s+/)[0] || s
  return first.replace(/v\d+$/, '') || first
}

export function proto(name: string, extra: Partial<Protocol> = {}): Protocol {
  return { ...extra, id: extra.id || protocolSlug(name), name }
}

export const tok = (t: TokenAmount) => t
export type { Position, PositionKind, TokenAmount }

export const llamaLogo = (slug: string) => `https://icons.llamao.fi/icons/protocols/${slug}?w=64&h=64`
