// QWallet error reports: POST /report with a small JSON body. The report is cleaned again here with the
// wallet's own code (known fields only, addresses / keys / long numbers / recovery words cut out, 8 KB at most)
// and appended to one file per day in the private R2 bucket. No IPs are stored; there is no read path over HTTP:
// the owner reads the files with wrangler (see wallet/README.md).
import { CRASH_MAX_BYTES, cleanReport } from '../../../packages/core/src/crash'

/** The parts of Cloudflare's R2 and rate-limit bindings used here (no workers-types dependency). */
export interface R2ObjectLike {
  etag: string
  text(): Promise<string>
}
export interface R2Like {
  get(key: string): Promise<R2ObjectLike | null>
  put(key: string, value: string, opts?: { onlyIf?: { etagMatches?: string }; httpMetadata?: { contentType?: string } }): Promise<unknown | null>
}
export interface Limiter {
  limit(o: { key: string }): Promise<{ success: boolean }>
}
export interface Env {
  REPORTS: R2Like
  /** Cloudflare rate limiting binding: reports per IP per minute (wrangler.toml) */
  PER_IP?: Limiter
}

/** a day's file stops growing here: a flood cannot run up the bill */
export const DAY_CAP_BYTES = 2 * 1024 * 1024
/** per IP and instance (Pages has no rate-limit binding; a Worker can add one as PER_IP) */
export const PER_IP_PER_MINUTE = 6
/** all IPs together, per instance: bounds bucket writes during a flood from many addresses */
export const ALL_PER_MINUTE = 60

const seen = new Map<string, number[]>()
let all: number[] = []
function memoryLimit(ip: string, now: number): boolean {
  all = all.filter((t) => now - t < 60_000)
  if (all.length >= ALL_PER_MINUTE) return false
  const recent = (seen.get(ip) || []).filter((t) => now - t < 60_000)
  if (recent.length >= PER_IP_PER_MINUTE) return false
  recent.push(now)
  all.push(now)
  seen.set(ip, recent)
  if (seen.size > 5000) seen.clear()
  return true
}
export const resetMemoryLimit = () => (seen.clear(), (all = []))

/** The body as text, or null when it is larger than `max` bytes (read in pieces, never more than that). */
async function readCapped(req: Request, max: number): Promise<string | null> {
  if (!req.body) return ''
  const reader = req.body.getReader()
  const parts: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > max) {
      await reader.cancel().catch(() => undefined)
      return null
    }
    parts.push(value)
  }
  const all = new Uint8Array(size)
  let o = 0
  for (const p of parts) {
    all.set(p, o)
    o += p.byteLength
  }
  return new TextDecoder().decode(all)
}

/** Adds a line to the day's file. R2's conditional put makes it safe when two reports arrive at once. */
async function append(bucket: R2Like, key: string, line: string): Promise<boolean> {
  for (let i = 0; i < 6; i++) {
    const cur = await bucket.get(key)
    const text = cur ? await cur.text() : ''
    if (text.length + line.length > DAY_CAP_BYTES) return false
    const ok = await bucket.put(key, text + line, { httpMetadata: { contentType: 'application/x-ndjson; charset=utf-8' }, ...(cur ? { onlyIf: { etagMatches: cur.etag } } : {}) })
    if (ok) return true
    await new Promise((r) => setTimeout(r, 40 * (i + 1) + Math.random() * 40))
  }
  return false
}

const reply = (status: number, text?: string) => new Response(text ?? null, { status, headers: { 'cache-control': 'no-store' } })

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url)
    if (url.pathname !== '/report') return reply(404, 'Not found')
    if (req.method !== 'POST') return new Response('Method not allowed', { status: 405, headers: { allow: 'POST' } })
    const ip = req.headers.get('cf-connecting-ip') || 'unknown'
    if (!memoryLimit(ip, Date.now())) return reply(429, 'Too many reports')
    if (env.PER_IP && !(await env.PER_IP.limit({ key: ip }).catch(() => ({ success: true }))).success) return reply(429, 'Too many reports')
    if (Number(req.headers.get('content-length') || 0) > CRASH_MAX_BYTES) return reply(413, 'Too large')
    const body = await readCapped(req, CRASH_MAX_BYTES)
    if (body === null) return reply(413, 'Too large')
    let raw: unknown
    try {
      raw = JSON.parse(body)
    } catch {
      return reply(400, 'Bad JSON')
    }
    const report = cleanReport(raw)
    if (!report) return reply(400, 'Bad report')
    const now = new Date()
    const line = JSON.stringify({ t: now.toISOString(), ...report }) + '\n'
    const stored = await append(env.REPORTS, `reports/${now.toISOString().slice(0, 10)}.ndjson`, line)
    return reply(stored ? 204 : 503)
  }
}
