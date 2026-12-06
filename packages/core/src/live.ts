// Live balances while the wallet is on screen. Solana pushes changes of the wallet and its token accounts over a
// WebSocket (one connection, a handful of subscriptions); EVM is polled for the active chain only. The apps start
// these when the home screen shows and stop them when it hides, so nothing runs in the background.
import { evmBalances, evmUi } from './evm/ops'
import type { EvmChain, EvmToken } from './evm/chains'
import { TOKEN_2022_PROGRAM, TOKEN_PROGRAM, getAta } from './sol/tx'

/* ---------------- Solana: account subscriptions ---------------- */
/** The part of the WebSocket API used here (browsers and React Native have it). */
export interface WsLike {
  readonly readyState: number
  send(data: string): void
  close(): void
  onopen: ((ev: any) => void) | null
  onmessage: ((ev: { data: any }) => void) | null
  onclose: ((ev: any) => void) | null
  onerror: ((ev: any) => void) | null
}
export type WsFactory = (url: string) => WsLike

/** At most this many account subscriptions per wallet (the wallet itself plus two token accounts per coin). */
export const MAX_SOL_WATCH = 41

const ataCache = new Map<string, string>()
const ata = (owner: string, mint: string, program: string) => {
  const k = owner + mint + program
  let v = ataCache.get(k)
  if (!v) ataCache.set(k, (v = getAta(owner, mint, program)))
  return v
}
/**
 * Accounts to watch: the wallet (SOL) and the associated token accounts of its coins under both token programs
 * (the app does not know which program a coin uses; a missing account costs nothing). `mints` should come most
 * valuable first: the list is cut at MAX_SOL_WATCH.
 */
export function solWatchAccounts(owner: string, mints: string[]): string[] {
  const out = [owner]
  for (const m of [...new Set(mints)]) {
    if (m === 'SOL' || out.length + 2 > MAX_SOL_WATCH) continue
    try {
      out.push(ata(owner, m, TOKEN_PROGRAM), ata(owner, m, TOKEN_2022_PROGRAM))
    } catch {
      /* not a valid mint address: nothing to watch */
    }
  }
  return out
}

export interface SolWatchOptions {
  /** WebSocket addresses, tried in turn */
  urls: string[]
  /** accountSubscribe for each */
  accounts: string[]
  /** logsSubscribe for transactions that mention this address (the wallet): new token accounts, any transfer */
  mentions?: string
  /** called after changes settle */
  onChange: () => void
  /** changes closer together than this are one call */
  debounceMs?: number
  /** a quiet connection gets a ping this often, so proxies do not drop it */
  pingMs?: number
  /** consecutive failed connections before giving up (pull-to-refresh still works) */
  maxFailures?: number
  socket?: WsFactory
}
export interface Watcher {
  close(): void
  /** for tests and the status line */
  readonly state: 'connecting' | 'open' | 'stopped'
}

/** One WebSocket with account (and log) subscriptions; reconnects with a growing pause and moves to the next URL. */
export function watchSolana(o: SolWatchOptions): Watcher {
  const debounceMs = o.debounceMs ?? 1500
  const pingMs = o.pingMs ?? 25_000
  const maxFailures = o.maxFailures ?? 6
  const make: WsFactory = o.socket ?? ((u) => new WebSocket(u) as unknown as WsLike)
  let ws: WsLike | null = null
  let state: Watcher['state'] = 'connecting'
  let urlIndex = 0
  let failures = 0
  let opened = 0
  let wasOpen = false
  let debounce: ReturnType<typeof setTimeout> | undefined
  let ping: ReturnType<typeof setInterval> | undefined
  let retry: ReturnType<typeof setTimeout> | undefined

  const changed = () => {
    if (state === 'stopped') return
    clearTimeout(debounce)
    debounce = setTimeout(() => state !== 'stopped' && o.onChange(), debounceMs)
  }
  const connect = () => {
    if (state === 'stopped') return
    state = 'connecting'
    let sock: WsLike
    try {
      sock = make(o.urls[urlIndex % o.urls.length])
    } catch {
      return dropped()
    }
    ws = sock
    sock.onopen = () => {
      if (ws !== sock) return
      state = 'open'
      opened = Date.now()
      let id = 0
      for (const a of o.accounts) sock.send(JSON.stringify({ jsonrpc: '2.0', id: ++id, method: 'accountSubscribe', params: [a, { encoding: 'base64', commitment: 'confirmed' }] }))
      if (o.mentions) sock.send(JSON.stringify({ jsonrpc: '2.0', id: ++id, method: 'logsSubscribe', params: [{ mentions: [o.mentions] }, { commitment: 'confirmed' }] }))
      // back after a drop: something may have changed meanwhile
      if (wasOpen) changed()
      wasOpen = true
      clearInterval(ping)
      ping = setInterval(() => {
        try {
          sock.send('{"jsonrpc":"2.0","id":0,"method":"ping"}')
        } catch {
          /* closing */
        }
      }, pingMs)
    }
    sock.onmessage = (ev) => {
      if (ws !== sock) return
      let m: any
      try {
        m = JSON.parse(typeof ev.data === 'string' ? ev.data : String(ev.data))
      } catch {
        return
      }
      if (m?.method === 'accountNotification' || m?.method === 'logsNotification') changed()
    }
    sock.onerror = () => undefined
    sock.onclose = () => ws === sock && dropped()
  }
  const dropped = () => {
    clearInterval(ping)
    ws = null
    if (state === 'stopped') return
    // a connection that lived a while is not a failure: the server closed an idle socket
    failures = state === 'open' && Date.now() - opened > 60_000 ? 1 : failures + 1
    if (failures >= maxFailures) {
      state = 'stopped'
      return
    }
    urlIndex++
    state = 'connecting'
    retry = setTimeout(connect, Math.min(2000 * 2 ** (failures - 1), 60_000))
  }
  connect()
  return {
    close() {
      state = 'stopped'
      clearTimeout(debounce)
      clearTimeout(retry)
      clearInterval(ping)
      const s = ws
      ws = null
      try {
        s?.close()
      } catch {
        /* already closed */
      }
    },
    get state() {
      return state
    }
  }
}

/* ---------------- EVM: a light poll of the active chain ---------------- */
/** The asset fields both apps share. */
export interface LiveAsset {
  chain: string
  chainId?: number
  chainName: string
  id: string
  symbol: string
  decimals: number
  amount: string
  ui: string
  usd?: number
  change24h?: number
  icon?: string
}

const EVM_ADDR = /^0x[0-9a-fA-F]{40}$/
/**
 * The tokens a poll of `chain` reads: its built-in list plus every token the list already shows there (found by an
 * explorer, added by the person, bought in a swap). Polling the built-in list alone would drop those from Home.
 */
export function liveTokens(chain: EvmChain, shown: readonly LiveAsset[]): EvmToken[] {
  const out = new Map<string, EvmToken>()
  for (const t of chain.tokens) out.set(t.address.toLowerCase(), t)
  for (const a of shown)
    if (a.chain === 'evm' && a.chainId === chain.id && EVM_ADDR.test(a.id) && !out.has(a.id.toLowerCase()) && Number.isInteger(a.decimals)) out.set(a.id.toLowerCase(), { address: a.id as `0x${string}`, symbol: a.symbol, decimals: a.decimals })
  return [...out.values()]
}

/** Native coin and `tokens` (the chain's known ones unless told otherwise) in one multicall, shaped like the apps' assets. */
export async function evmLiveAssets(chain: EvmChain, owner: `0x${string}`, tokens: readonly EvmToken[] = chain.tokens): Promise<LiveAsset[]> {
  return (await evmBalances({ ...chain, tokens: [...tokens] }, owner)).map((b) => ({ chain: 'evm', chainId: b.chainId, chainName: chain.name, id: b.token, symbol: b.symbol, decimals: b.decimals, amount: b.amount.toString(), ui: evmUi(b.amount, b.decimals) }))
}

/**
 * Puts fresh balances of one EVM chain into the list. Coins keep their place, logo and 24-hour change; the dollar
 * value follows the new amount at the last known price. `polled` names what the poll read (the native coin and
 * the token addresses): a coin of this chain it did not read stays as it is, one it read and did not find is gone.
 * Without `polled` every coin of the chain counts as read. Returns `prev` itself when nothing changed, so a quiet
 * poll does not redraw the screen.
 */
export function mergeChain<A extends LiveAsset>(prev: A[], fresh: LiveAsset[], chainId: number, polled?: Iterable<string>): A[] {
  const read = polled ? new Set([...polled].map((x) => x.toLowerCase())) : null
  const mine = (a: LiveAsset) => a.chain === 'evm' && a.chainId === chainId
  const covered = (a: LiveAsset) => mine(a) && (!read || read.has(a.id.toLowerCase()))
  const old = new Map(prev.filter(covered).map((a) => [a.id, a]))
  const next = fresh.filter(mine)
  if (next.length === old.size && next.every((f) => old.get(f.id)?.amount === f.amount)) return prev
  // price per coin: this coin's last one, else the same symbol elsewhere (ETH on Base and on Ethereum)
  const unit = (a: LiveAsset) => (a.usd !== undefined && Number(a.ui) > 0 ? a.usd / Number(a.ui) : undefined)
  const bySymbol = new Map<string, number>()
  for (const a of prev) if (unit(a) !== undefined && !bySymbol.has(a.symbol)) bySymbol.set(a.symbol, unit(a)!)
  const priced = (f: LiveAsset): A => {
    const was = old.get(f.id)
    if (was?.amount === f.amount) return was
    const p = (was && unit(was)) ?? bySymbol.get(f.symbol)
    return { ...(was ?? {}), ...f, icon: was?.icon ?? f.icon, change24h: was?.change24h ?? f.change24h, usd: p !== undefined ? Number(f.ui) * p : undefined } as A
  }
  const out: A[] = []
  let placed = false
  for (const a of prev) {
    if (!covered(a)) out.push(a)
    else if (!placed) {
      // the chain's coins stay where its first coin was
      out.push(...next.map(priced))
      placed = true
    }
  }
  if (!placed) out.push(...next.map(priced))
  return out
}

/* ---------------- small timing helper ---------------- */
/** Runs `fn` at most once per `ms`; a call inside the pause runs once when it ends. */
export function throttle(fn: () => void, ms: number): (() => void) & { cancel(): void } {
  let last = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  const run = () => {
    timer = undefined
    last = Date.now()
    fn()
  }
  const t = () => {
    if (timer) return
    const wait = last + ms - Date.now()
    if (wait <= 0) run()
    else timer = setTimeout(run, wait)
  }
  t.cancel = () => {
    clearTimeout(timer)
    timer = undefined
  }
  return t
}
