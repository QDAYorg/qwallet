// The history list both apps draw: the wallet's own journal (what it signed) merged with transactions read from the
// chain, and the words of each row: what it was ("Kamino: deposit"), what moved ("4 USDC to Kamino"), which site.
import { siteOf } from './known'

/** A coin that moved: signed amount in token units ("-4", "+0.5"). */
export interface Flow {
  symbol: string
  amount: string
  icon?: string
}
/** A transaction of the wallet read from the chain (Solana), as the history keeps it. */
export interface ChainTx {
  /** signature */
  id: string
  /** block time, ms */
  t: number
  status: 'confirmed' | 'failed'
  /** "Kamino: deposit", "Received", "Transfer", "Interaction with program Abcd…wxyz" */
  title: string
  /** the protocol's name when a known program did it */
  protocol?: string
  /** what left and came to this wallet, the network fee left out */
  changes: Flow[]
  /** who got a plain transfer this wallet sent */
  to?: string
  /** not shown (someone else's transaction that only touched this wallet, spam, dust); kept so it is not fetched again */
  hidden?: boolean
}
/** The fields of a journal entry (either app's) the history row reads. */
export interface JournalLike {
  kind: string
  title: string
  hash?: string
  t: number
  /** the site that asked for it and its readable name («Kamino») */
  origin?: string
  siteName?: string
  /** "Kamino: deposit" and "Kamino", worked out when it was signed */
  label?: string
  protocol?: string
  changes?: Flow[]
  /** a card top-up: what went where, in words («10 USDC → Solana») */
  flow?: string
}

const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`

/** A token amount for a history line: whole digits kept, the fraction cut to what a person reads (no rounding up). */
export function shortAmount(ui: string): string {
  const v = ui.replace(/^[+-]/, '')
  const [w, f = ''] = v.split('.')
  let out: string
  if (w.replace(/^0+/, '').length >= 4) out = f ? `${w}.${f.slice(0, 2)}` : w
  else if (w.replace(/^0+/, '')) out = f ? `${w}.${f.slice(0, 4)}` : w
  else {
    const lead = (f.match(/^0*/) || [''])[0].length
    out = `0.${f.slice(0, lead + 3)}`
  }
  return out.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '')
}

const isZero = (a: string) => !/[1-9]/.test(a)
/**
 * What moved, in words: "1.5 SOL to 262.18 USDC" for one coin for another; "4 USDC, 0.00203 SOL to Kamino" when the
 * coins went to a protocol (or an address) and nothing came back; "+5 USDC from Kamino" for coins that came from it.
 */
export function flowText(changes: Flow[], to?: string): string {
  const live = changes.filter((c) => !isZero(c.amount))
  // SOL next to a token is mostly rent for new accounts: the token goes first
  const order = (l: Flow[]) => [...l].sort((a, b) => Number(a.symbol === 'SOL') - Number(b.symbol === 'SOL'))
  const outs = order(live.filter((c) => c.amount.startsWith('-')))
  const ins = order(live.filter((c) => !c.amount.startsWith('-')))
  const v = (c: Flow) => `${shortAmount(c.amount)} ${c.symbol}`
  if (outs.length === 1 && ins.length === 1) return `${v(outs[0])} to ${v(ins[0])}`
  const parts: string[] = []
  if (outs.length) parts.push(to ? `${outs.map(v).join(', ')} to ${to}` : outs.map((c) => '-' + v(c)).join(', '))
  if (ins.length) parts.push(ins.map((c) => '+' + v(c)).join(', ') + (to && !outs.length ? ` from ${to}` : ''))
  return parts.join(', ')
}

/** «Kamino · app.kamino.finance» for a known app, the host alone otherwise. */
export function siteLine(origin: string, name?: string): string {
  const s = siteOf(origin)
  const n = name || s.name
  return n ? `${n} · ${s.host}` : s.host
}

const SITE_TITLE = 'Site request'
/**
 * The words of one history row. A protocol label (from the signed transaction, or from the chain for older entries)
 * becomes the title and the coins go to the line under it; the wallet's own transfers and staking keep their title.
 */
export function activityText(j: JournalLike | undefined, c?: ChainTx): { title: string; flow?: string; site?: string } {
  if (!j) {
    if (!c) return { title: '' }
    const flow = c.changes.length ? flowText(c.changes, c.protocol || (c.to ? short(c.to) : undefined)) : undefined
    return { title: c.title, flow }
  }
  // a card top-up keeps its own words: "KAST card top-up", and what went to it
  if (j.kind === 'card') return { title: j.title, flow: j.flow }
  const site = j.origin ? siteLine(j.origin, j.siteName) : undefined
  const own = j.kind === 'send' || j.kind === 'stake'
  const label = j.label || (c?.protocol ? c.title : undefined)
  const protocol = j.protocol || c?.protocol
  const changes = j.changes?.length ? j.changes : c?.changes
  const flowOf = () => (changes?.length ? flowText(changes, protocol) : j.title && j.title.toLowerCase() !== SITE_TITLE.toLowerCase() ? j.title : undefined)
  if (label && !own) return { title: label, flow: flowOf(), site }
  if (j.kind === 'dapp' || j.origin) return { title: SITE_TITLE, flow: flowOf(), site }
  return { title: j.title, site }
}

/** Journal entries and chain transactions in one list, newest first; a transaction the journal has is one row. */
export function mergeActivity<J extends { id: string; hash?: string; t: number }>(journal: J[], chain: ChainTx[]): { key: string; t: number; j?: J; c?: ChainTx }[] {
  const byId = new Map(chain.map((c) => [c.id, c]))
  const used = new Set<string>()
  const rows: { key: string; t: number; j?: J; c?: ChainTx }[] = journal.map((j) => {
    const c = j.hash ? byId.get(j.hash) : undefined
    if (c) used.add(c.id)
    return { key: 'j' + j.id, t: j.t, j, c }
  })
  for (const c of chain) if (!used.has(c.id) && !c.hidden) rows.push({ key: 'c' + c.id, t: c.t, c })
  return rows.sort((a, b) => b.t - a.t)
}
