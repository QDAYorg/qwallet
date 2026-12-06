// Logos and names for the staking screens, each from one public list read in a single request and kept for days:
// - BNB Chain: the validator directory that bnbchain.org's own staking page takes its logos from
//   (github.com/bnb-chain/bsc-validator-directory, <network>/validators/<operator>/logo.png); one request to GitHub's
//   tree API says which operators have a logo, so the screen never asks for pictures that do not exist.
//   On 14.11.2026: 52 of the 56 mainnet validators had one, 7 of the 39 on the testnet.
// - Tron: Tronscan's list of SRs (api/pagewitness, the top 160 by votes): the name an SR goes by and its logo. The node
//   only knows the SR's URL, and some are not even links ("antinvestmentgroup" is Ant Investment Group).
// - Lido and Tonstakers are single protocols: their logo from DefiLlama's icon service, as the DeFi tab shows them.
// Only https pictures are passed on; a missing or broken one leaves the letter avatar. These lists are nice to have:
// a screen waits for one at most a few seconds, and a failed one is not asked again for a while.
import { getJson } from '../rpc'
import { cachedJson, type StakeCtx } from './view'

export const LIDO_LOGO = 'https://icons.llamao.fi/icons/protocols/lido?w=128&h=128'
export const TONSTAKERS_LOGO = 'https://icons.llamao.fi/icons/protocols/tonstakers-lsd?w=128&h=128'

/** A picture link the apps may load: https only, no spaces or quotes. */
export const httpsImage = (x: unknown) => (typeof x === 'string' && x.length <= 300 && /^https:\/\/[^\s"'<>\\]+$/.test(x) ? x : undefined)

const hostOf = (u: string) => {
  try {
    const h = new URL(u).host.replace(/^www\./, '')
    return h.includes('.') ? h : undefined
  } catch {
    return undefined
  }
}
/** A name for the screen: without control and direction-changing characters, spaces collapsed, a link shown as its host. */
export function cleanName(x: unknown, max = 40): string | undefined {
  if (typeof x !== 'string') return undefined
  const s = x
    .replace(/[\u0000-\u001f\u007f-\u009f­؜᠎​-‏‪-‮⁠-⁯﻿]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  const name = /^https?:\/\//i.test(s) ? hostOf(s) : s
  return name ? name.slice(0, max).trim() : undefined
}

/* ---------------- a list the screen can do without ---------------- */
const failed = new Map<string, number>()
const running = new Map<string, Promise<unknown>>()
const RETRY_AFTER = 10 * 60_000
/**
 * Loads a list that only decorates the screen: one request at a time per key, nothing for 10 minutes after a failure,
 * and the caller waits at most `wait` ms (a slower answer still lands in the cache for the next screen).
 */
async function optional<T>(key: string, load: () => Promise<T>, wait = 3000): Promise<T | undefined> {
  const at = failed.get(key)
  if (at !== undefined && Date.now() - at < RETRY_AFTER) return undefined
  let p = running.get(key) as Promise<T | undefined> | undefined
  if (!p) {
    p = load()
      .catch(() => (failed.set(key, Date.now()), undefined))
      .finally(() => running.delete(key))
    running.set(key, p)
  }
  let stop = () => undefined as void
  const late = new Promise<undefined>((ok) => {
    const t = setTimeout(() => ok(undefined), wait)
    stop = () => clearTimeout(t)
  })
  try {
    return await Promise.race([p, late])
  } finally {
    stop()
  }
}
/** Forgets failures and requests in flight (tests). */
export function forgetStakeLogos() {
  failed.clear()
  running.clear()
}

/* ---------------- BNB Chain: the validator directory ---------------- */
export const BNB_DIRECTORY = 'https://raw.githubusercontent.com/bnb-chain/bsc-validator-directory/main'
export const BNB_DIRECTORY_TREE = 'https://api.github.com/repos/bnb-chain/bsc-validator-directory/git/trees/main?recursive=1'
const BNB_LOGO_TTL = 7 * 86_400_000
/** Operators with a logo in the directory, as the folders are spelled (the picture links are case-sensitive). */
export interface BnbLogoDirs {
  main: string[]
  test: string[]
}
/** GitHub's recursive tree of the directory: the operators that have <network>/validators/<operator>/logo.png. */
export function parseBnbDirectory(json: any): BnbLogoDirs {
  const out: BnbLogoDirs = { main: [], test: [] }
  for (const t of Array.isArray(json?.tree) ? json.tree : []) {
    const m = typeof t?.path === 'string' && t.type === 'blob' ? /^(mainnet|testnet)\/validators\/(0x[0-9a-fA-F]{40})\/logo\.png$/.exec(t.path) : null
    if (m) (m[1] === 'mainnet' ? out.main : out.test).push(m[2])
  }
  // an answer without a single logo is not the directory: it is not kept
  if (!out.main.length && !out.test.length) throw new Error('The BNB Chain validator catalog has no logos')
  return out
}
/** Operator address in lower case → its logo, for one network. */
export function bnbLogoMap(d: BnbLogoDirs, mainnet: boolean): Map<string, string> {
  const net = mainnet ? 'mainnet' : 'testnet'
  return new Map((mainnet ? d.main : d.test).map((a) => [a.toLowerCase(), `${BNB_DIRECTORY}/${net}/validators/${a}/logo.png`]))
}
/** The directory (both networks in one request), kept 7 days; undefined while it is not there. */
export async function bnbLogos(ctx: StakeCtx): Promise<Map<string, string> | undefined> {
  const d = await optional('bnb:logos', () => cachedJson(ctx, 'bnb:logos', BNB_LOGO_TTL, async () => parseBnbDirectory(await getJson(BNB_DIRECTORY_TREE, { timeoutMs: 10_000, retries: 0 }))))
  return d ? bnbLogoMap(d, ctx.mainnet) : undefined
}
/** The list with the logos the directory has. */
export function withBnbLogos<T extends { operator: string; image?: string }>(list: T[], logos?: Map<string, string>): T[] {
  if (!logos?.size) return list
  return list.map((v) => {
    const image = logos.get(v.operator.toLowerCase())
    return image ? { ...v, image } : v
  })
}

/* ---------------- Tron: Tronscan's list of SRs ---------------- */
export const tronscanSrsUrl = (mainnet: boolean) => `https://${mainnet ? 'apilist.tronscanapi.com' : 'nileapi.tronscan.org'}/api/pagewitness?witnesstype=0&start=0&limit=160`
const TRON_INFO_TTL = 24 * 3600_000
export interface SrInfo {
  name?: string
  image?: string
}
/** Tronscan's SRs: address → the name it goes by and its logo (only the ones that have either). */
export function parseTronscanSrs(json: any): Record<string, SrInfo> {
  const out: Record<string, SrInfo> = {}
  for (const w of Array.isArray(json?.data) ? json.data : []) {
    const a = w?.address
    if (typeof a !== 'string' || !/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(a)) continue
    const name = cleanName(w.name)
    const image = httpsImage(w.logoUrl)
    if (name || image) out[a] = { ...(name ? { name } : {}), ...(image ? { image } : {}) }
  }
  if (!Object.keys(out).length) throw new Error('Tronscan did not send the SR list')
  return out
}
/** Names and logos of the SRs, kept a day; undefined while they are not there. */
export const tronSrInfo = (ctx: StakeCtx) => {
  const key = `trx:srinfo:${ctx.mainnet ? 'main' : 'test'}`
  return optional(key, () => cachedJson(ctx, key, TRON_INFO_TTL, async () => parseTronscanSrs(await getJson(tronscanSrsUrl(ctx.mainnet), { timeoutMs: 10_000, retries: 0 }))))
}
/** An SR with the name and logo Tronscan knows it by (the node's own name stays when Tronscan has none). */
export function withSrInfo<T extends { address: string; name: string; image?: string }>(sr: T, info?: Record<string, SrInfo>): T {
  const i = info?.[sr.address]
  return i ? { ...sr, name: i.name || sr.name, ...(i.image ? { image: i.image } : {}) } : sr
}
