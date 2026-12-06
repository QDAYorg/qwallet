// Background side of the security and token features: the phishing list in front of website requests, send by
// name, tokens added by address, the spam flag and the approvals manager. background.ts hooks these in with a few
// lines; everything that needs the wallet's internals comes through BgCtx.
import {
  evmChain,
  evmHoldings,
  isSpamToken,
  jsonRpc,
  knownOn,
  lastShown,
  nameKind,
  nameMismatch,
  phishingMessage,
  PhishingGuard,
  readTokenMeta,
  resolveName,
  revokeTx,
  scanApprovals,
  setCustomTokens,
  spenderLabel,
  type EvmChain,
  type EvmHolding,
  type EvmToken,
  type EvmTx,
  type KnownTokens,
  type TextStore
} from '@qwallet/core'
import { NET_LABEL, type Asset, type Preview, type Settings } from './shared'

const local = chrome.storage.local

/* ---------------- phishing ---------------- */
const store: TextStore = {
  get: async (k) => {
    const v = (await local.get(k))[k]
    return typeof v === 'string' ? v : null
  },
  set: (k, v) => local.set({ [k]: v })
}
export const phishing = new PhishingGuard(store)
void phishing.ready()
chrome.alarms?.create('qwallet-phishing', { periodInMinutes: 12 * 60 })
chrome.alarms?.onAlarm.addListener((a) => a.name === 'qwallet-phishing' && void phishing.ready().then(() => phishing.maybeRefresh()))

/** Requests that ask the person for something: a listed site gets the warning window for these. */
const ASKS = /^(connect|signMessage|signTransaction|signAndSendTransaction|eth_requestAccounts|wallet_requestPermissions|wallet_switchEthereumChain|wallet_addEthereumChain|personal_sign|eth_sign|eth_signTypedData(_v[34])?|eth_sendTransaction)$/
/** The warning window is shown once a minute per site; further requests are refused silently. */
const warned = new Map<string, number>()

export interface BgCtx {
  settings: () => Promise<Settings>
  /** the active wallet's EVM address */
  evmAddress: () => Promise<`0x${string}`>
  /** shows a preview in the approval window (or the side panel) and waits for the person */
  ask: (p: Preview, run: () => Promise<unknown>) => Promise<unknown>
  /** builds the preview of an own EVM transaction (simulation, fee, password rules) and keeps it for "confirm" */
  prepareEvm: (tx: EvmTx, title: string) => Promise<Preview>
}

const refused = (message: string) => Object.assign(new Error(message), { code: 4100 })

/**
 * A site on the phishing list gets nothing: every request is refused, and for a connect or a signature the person
 * sees why in the wallet's window. The lookup is in memory: no delay for other sites.
 */
export async function guardSite(url: string, chain: 'solana' | 'evm', method: string, ctx: BgCtx) {
  await phishing.ready()
  const v = phishing.check(url)
  if (!v.listed) return
  const origin = new URL(url).origin
  // once a minute per site, whatever subdomain the page moves to
  const key = v.host.split('.').slice(-2).join('.')
  if (ASKS.test(method) && Date.now() - (warned.get(key) || 0) > 60_000) {
    warned.set(key, Date.now())
    const s = await ctx.settings()
    void ctx.ask({ id: crypto.randomUUID(), kind: 'connect', title: 'Phishing site', origin, network: NET_LABEL(s), chain, changes: [], flags: [{ level: 'block', message: phishingMessage(v) }], level: 'block', needPassword: false }, async () => undefined).catch(() => undefined)
  }
  throw refused('QWallet does not work with this site: it is on the phishing list')
}

/* ---------------- send by name ---------------- */
const nameOpts = (s: Settings) => ({ solRpc: jsonRpc(s.solMainRpc || 'https://solana-rpc.publicnode.com'), testnet: !s.mainnet })

/** prepareSend with a name in the "to" field: the name is resolved here, the preview shows it with the address. */
export async function sendByName<T extends { chain: string; to: string }>(m: T, prepare: (m: T) => Promise<Preview>, ctx: BgCtx): Promise<Preview> {
  const input = String(m.to || '').trim()
  if (!nameKind(input)) return prepare(m)
  const wrong = nameMismatch(input, m.chain)
  if (wrong) throw new Error(wrong)
  const r = await resolveName(input, nameOpts(await ctx.settings()))
  const p = await prepare({ ...m, to: r.address })
  // the same object is kept for "confirm": the name goes into both
  if (p.to) p.to.name = r.name
  p.flags.push({ level: 'info', message: `The name ${r.name} (${r.via}) points to ${r.address}` })
  if (r.note) p.flags.push({ level: 'info', message: r.note })
  return p
}

/* ---------------- tokens ---------------- */
const CUSTOM = 'customTokens'
async function customMap(): Promise<Record<number, EvmToken[]>> {
  const v = (await local.get(CUSTOM))[CUSTOM]
  return v && typeof v === 'object' ? (v as Record<number, EvmToken[]>) : {}
}
/**
 * The wallet's coins on one EVM chain, with the person's own tokens (read from storage each time: the worker
 * restarts) and the tokens the last list showed there (read again even when the explorer does not answer).
 */
export async function holdingsFor(chain: EvmChain, owner: `0x${string}`, last: Asset[] = []): Promise<EvmHolding[]> {
  setCustomTokens(await customMap())
  const known = (await local.get(KNOWN_TOKENS))[KNOWN_TOKENS] as KnownTokens | undefined
  return evmHoldings(chain, owner, lastShown(chain.id, last), knownOn(known, owner, chain.id))
}
/** Tokens bought through the wallet's own swaps and bridges, per wallet (rememberToken): always read afterwards. */
export const KNOWN_TOKENS = 'knownTokens'
/** Dollar value, logo and spam flag of an EVM coin; a symbol price only for the built-in tokens (never a found "USDC"). */
export function evmAssetExtras(b: EvmHolding, ui: string, px: Record<string, number>, ch: Record<string, number>): Pick<Asset, 'usd' | 'change24h' | 'name' | 'icon' | 'spam'> {
  const bySymbol = !b.found && !b.custom
  const price = b.price ?? (bySymbol ? px[b.symbol] : undefined)
  return { usd: price !== undefined ? Number(ui) * price : undefined, change24h: bySymbol ? ch[b.symbol] : undefined, name: b.name, icon: b.icon, spam: b.spam }
}
/** Solana: hidden when Jupiter does not verify it, it has no price and its name or symbol is an advert. */
export const solSpam = (mint: string, m?: { symbol?: string; name?: string; usd?: number; verified?: boolean }) =>
  mint !== 'SOL' && !!m && isSpamToken({ symbol: m.symbol, name: m.name, priced: !!m.usd, verified: m.verified }) ? true : undefined

/* ---------------- popup commands ---------------- */
type Handler = (m: Record<string, any>, ctx: BgCtx) => Promise<unknown>
export const securityHandlers: Record<string, Handler> = {
  async resolveName(m, ctx) {
    const input = String(m.input || '').trim()
    const wrong = nameMismatch(input, String(m.chain || ''))
    if (wrong) throw new Error(wrong)
    return resolveName(input, nameOpts(await ctx.settings()))
  },
  async 'tokens:list'() {
    return customMap()
  },
  async 'tokens:add'(m) {
    const chainId = Number(m.chainId)
    if (!evmChain(chainId)) throw new Error('Unknown network')
    const t = await readTokenMeta(chainId, String(m.address || ''))
    const map = await customMap()
    const list = map[chainId] || []
    if (list.some((x) => x.address.toLowerCase() === t.address.toLowerCase()) || evmChain(chainId)!.tokens.some((x) => x.address.toLowerCase() === t.address.toLowerCase())) throw new Error('This token is already on the list')
    map[chainId] = [...list, { address: t.address, symbol: t.symbol, decimals: t.decimals }]
    await local.set({ [CUSTOM]: map })
    return { token: t, map }
  },
  async 'tokens:remove'(m) {
    const map = await customMap()
    const chainId = Number(m.chainId)
    map[chainId] = (map[chainId] || []).filter((x) => x.address.toLowerCase() !== String(m.address).toLowerCase())
    await local.set({ [CUSTOM]: map })
    return map
  },
  async 'approvals:scan'(m, ctx) {
    const chainId = Number(m.chainId)
    const scan = await scanApprovals(chainId, await ctx.evmAddress(), Array.isArray(m.tokens) ? m.tokens.map(String) : [])
    // bigint does not cross chrome messaging
    return { ...scan, rows: scan.rows.map((r) => ({ ...r, allowance: r.allowance?.toString() })) }
  },
  async 'approvals:revoke'(m, ctx) {
    const r = m.row || {}
    const chainId = Number(r.chainId)
    const token = String(r.token || '')
    const spender = String(r.spender || '')
    if (!evmChain(chainId) || !/^0x[0-9a-fA-F]{40}$/.test(token) || !/^0x[0-9a-fA-F]{40}$/.test(spender) || (r.kind !== 'erc20' && r.kind !== 'nft')) throw new Error('Invalid approval')
    const tx = revokeTx(await ctx.evmAddress(), { chainId, kind: r.kind, token: token as `0x${string}`, spender: spender as `0x${string}` })
    const who = spenderLabel(chainId, spender) || `${spender.slice(0, 6)}…${spender.slice(-4)}`
    const p = await ctx.prepareEvm(tx, `Revoke: ${String(r.symbol || r.name || 'token').slice(0, 16)} from ${who}`)
    return { ...p, title: 'Revoke approval', to: undefined, details: [{ label: 'Token', value: token }, { label: 'Revoked from', value: spenderLabel(chainId, spender) ? `${spenderLabel(chainId, spender)} (${spender})` : spender }, ...(p.details || [])] }
  }
}
