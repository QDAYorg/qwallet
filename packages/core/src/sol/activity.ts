// The Solana part of the history: the wallet's recent transactions read from the chain (RPC, jsonParsed), what each
// moved for this wallet and, for well-known programs, what it was (known.ts). The app keeps the list per wallet and
// network mode and passes it back in, so a transaction is fetched once.
import type { ChainTx, Flow } from '../activity'
import { b58 } from '../bytes'
import { SOL_INFRA, labelSolana, type HistDelta, type TxFacts } from '../known'
import type { Rpc } from '../rpc'
import type { SolAnalysis } from './analyze'
import { TOKEN_2022_PROGRAM, TOKEN_PROGRAM, decodeMessage, formatUnits, type Bytes } from './tx'

const WSOL = 'So11111111111111111111111111111111111111112'
const STAKE_PROGRAM = 'Stake11111111111111111111111111111111111111'
const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`

/** Wrapped SOL counts as SOL: wrapping and unwrapping move nothing. */
function withNative(sol: bigint, tokens: { mint: string; delta: bigint; decimals: number }[]): HistDelta[] {
  let native = sol
  const out: HistDelta[] = []
  for (const t of tokens) {
    if (t.mint === WSOL) native += t.delta
    else if (t.delta !== 0n) out.push({ id: t.mint, delta: t.delta, decimals: t.decimals })
  }
  return native ? [{ id: 'SOL', delta: native, decimals: 9, native: true }, ...out] : out
}

/** What a message the wallet is about to sign does, for the history: its instructions and the simulated changes. */
export function solFactsOfMessage(message: Bytes, an: Pick<SolAnalysis, 'solDelta' | 'tokens' | 'keys'>): TxFacts {
  const m = decodeMessage(message)
  return { top: m.instructions.map((i) => ({ program: i.programId, data: i.data })), accounts: an.keys || m.accountKeys, deltas: withNative(an.solDelta, an.tokens) }
}

type Meta = Map<string, { symbol: string; icon?: string; spam?: boolean }>
interface Parsed {
  tx: Omit<ChainTx, 'changes'>
  deltas: HistDelta[]
  signer: boolean
}

/** One transaction from getTransaction (jsonParsed) as this wallet sees it. */
export function parseSolTx(signature: string, tx: any, owner: string): Parsed | null {
  const msg = tx?.transaction?.message
  const meta = tx?.meta
  if (!msg || !meta) return null
  const accs: { pubkey: string; signer?: boolean }[] = msg.accountKeys.map((k: any) => (typeof k === 'string' ? { pubkey: k } : k))
  const keys = accs.map((k) => k.pubkey)
  const me = keys.indexOf(owner)
  const signer = !!accs[me]?.signer
  let sol = me >= 0 ? BigInt(meta.postBalances?.[me] ?? 0) - BigInt(meta.preBalances?.[me] ?? 0) : 0n
  if (me === 0) sol += BigInt(meta.fee || 0) // the network fee is not what the operation moved
  const tok = new Map<string, { mint: string; delta: bigint; decimals: number }>()
  const add = (b: any, sign: bigint) => {
    if (b?.owner !== owner || !b.uiTokenAmount) return
    const cur = tok.get(b.mint) || { mint: b.mint, delta: 0n, decimals: Number(b.uiTokenAmount.decimals) || 0 }
    cur.delta += sign * BigInt(b.uiTokenAmount.amount || '0')
    tok.set(b.mint, cur)
  }
  for (const b of meta.preTokenBalances || []) add(b, -1n)
  for (const b of meta.postTokenBalances || []) add(b, 1n)
  const deltas = withNative(sol, [...tok.values()])
  const top = (msg.instructions || []).map((ix: any) => {
    let data: Uint8Array | undefined
    try {
      data = typeof ix.data === 'string' ? b58.decode(ix.data) : undefined
    } catch {
      data = undefined
    }
    return { program: String(ix.programId), data, parsed: ix.parsed }
  })
  const facts: TxFacts = { top, accounts: keys, deltas }
  const label = labelSolana(facts)
  let title: string
  let to: string | undefined
  if (label) title = label.text
  else if (top.some((t: any) => t.program === STAKE_PROGRAM)) title = 'SOL staking'
  else if (top.every((t: any) => SOL_INFRA.has(t.program))) {
    const sent = top.map((t: any) => t.parsed).find((p: any) => /^transfer/.test(p?.type || '') && [p.info?.source, p.info?.authority, p.info?.multisigAuthority].includes(owner))
    if (sent) {
      title = 'Transfer'
      const dest = sent.info?.destination
      // a token transfer goes to a token account: its owner is the recipient
      const idx = keys.indexOf(dest)
      to = (meta.postTokenBalances || []).find((b: any) => b.accountIndex === idx)?.owner || dest
    } else if (deltas.some((d) => d.delta > 0n)) title = 'Received'
    else if (top.some((t: any) => t.parsed?.type === 'closeAccount')) title = 'Token account closed'
    else if (top.some((t: any) => /^create/.test(t.parsed?.type || ''))) title = 'Token account created'
    else title = 'Transaction'
  } else title = `Interaction with program ${short(top.find((t: any) => !SOL_INFRA.has(t.program))!.program)}`
  return {
    tx: { id: signature, t: (tx.blockTime ? Number(tx.blockTime) * 1000 : Date.now()), status: meta.err ? 'failed' : 'confirmed', title, protocol: label?.protocol, to },
    deltas,
    signer
  }
}

/** Coins as history lines, names and logos from `meta` (mainnet), a short mint otherwise. */
function flows(deltas: HistDelta[], meta: Meta): Flow[] {
  return deltas.map((d) => {
    const ui = formatUnits(d.delta, d.decimals)
    const m = d.native ? undefined : meta.get(d.id)
    return { symbol: d.native ? 'SOL' : m?.symbol || short(d.id), amount: (d.delta > 0n ? '+' : '') + ui, icon: m?.icon }
  })
}

/**
 * Someone else's transaction that only touched this wallet is shown when it brought something real: not spam
 * tokens, not a few lamports (address poisoning sends dust from look-alike addresses).
 */
function hiddenFor(p: Parsed, meta: Meta): boolean {
  if (p.signer) return false
  if (p.tx.status === 'failed') return true
  const real = p.deltas.filter((d) => (d.native ? d.delta < 0n || d.delta >= 100_000n : !meta.get(d.id)?.spam))
  return !real.length
}

async function mapLimit<T, R>(items: T[], n: number, f: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length)
  let next = 0
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (next < items.length) {
        const i = next++
        out[i] = await f(items[i])
      }
    })
  )
  return out
}

/** The wallet's token accounts, ones holding something first: incoming tokens often touch only the token account. */
async function tokenAccounts(rpc: Rpc, owner: string): Promise<string[]> {
  const lists = await Promise.all(
    [TOKEN_PROGRAM, TOKEN_2022_PROGRAM].map((programId) => rpc<any>('getTokenAccountsByOwner', [owner, { programId }, { encoding: 'jsonParsed', commitment: 'confirmed' }]).then((r) => r?.value || [], () => []))
  )
  const all = lists.flat().map((a: any) => ({ key: String(a.pubkey), held: (a.account?.data?.parsed?.info?.tokenAmount?.amount || '0') !== '0' }))
  return [...all.filter((a) => a.held), ...all.filter((a) => !a.held)].map((a) => a.key)
}

export interface SolActivityOptions {
  /** how many of the newest transactions to look at (25) */
  limit?: number
  /** how many to keep (100) */
  keep?: number
  /** token accounts whose own transactions are read too (12) */
  tokenAccounts?: number
  /** names, logos and the spam flag of mints (mainnet); short mints without it */
  meta?: (mints: string[]) => Promise<Meta>
}

/**
 * The newest Solana transactions of `owner`, merged into `prev` (what the app kept last time). Only transactions not
 * in `prev` are fetched; one that fails to load is tried again next time. Throws when the wallet's own list fails,
 * so the app keeps showing what it has.
 */
export async function solActivity(rpc: Rpc, owner: string, prev: ChainTx[], o: SolActivityOptions = {}): Promise<ChainTx[]> {
  const limit = o.limit ?? 25
  const own = (await rpc<any[]>('getSignaturesForAddress', [owner, { limit, commitment: 'confirmed' }])) || []
  const accs = o.tokenAccounts === 0 ? [] : (await tokenAccounts(rpc, owner).catch(() => [] as string[])).slice(0, o.tokenAccounts ?? 12)
  const more = await mapLimit(accs, 3, (a) => rpc<any[]>('getSignaturesForAddress', [a, { limit: 5, commitment: 'confirmed' }]).then((r) => r || [], () => [] as any[]))
  const sigs = new Map<string, number>()
  for (const s of [...own, ...more.flat()]) if (s?.signature && !sigs.has(s.signature)) sigs.set(s.signature, Number(s.blockTime) || 0)
  const known = new Set(prev.map((c) => c.id))
  const want = [...sigs]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .filter(([sig]) => !known.has(sig))
    .map(([sig]) => sig)
  const parsed = await mapLimit(want, 3, (sig) =>
    rpc<any>('getTransaction', [sig, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 0, commitment: 'confirmed' }]).then(
      (tx) => (tx ? parseSolTx(sig, tx, owner) : null),
      () => null
    )
  )
  const ok = parsed.filter((p): p is Parsed => !!p)
  const mints = [...new Set(ok.flatMap((p) => p.deltas.filter((d) => !d.native).map((d) => d.id)))]
  const meta: Meta = mints.length && o.meta ? await o.meta(mints).catch(() => new Map()) : new Map()
  const fresh: ChainTx[] = ok.map((p) => ({ ...p.tx, changes: flows(p.deltas, meta), ...(hiddenFor(p, meta) ? { hidden: true } : {}) }))
  return [...fresh, ...prev].sort((a, b) => b.t - a.t).slice(0, o.keep ?? 100)
}
