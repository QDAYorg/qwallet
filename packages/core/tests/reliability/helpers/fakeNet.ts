// A fake network for reliability tests: every fetch goes through one handler that can answer, fail, hang,
// lie or return garbage. Nothing reaches the real network: a request without a route throws and is logged,
// so a test can also prove that no unexpected request (a broadcast, say) was made.
import { vi } from 'vitest'

export interface Req {
  url: string
  method: string
  headers: Record<string, string>
  body: string
  /** the parsed body when it is JSON, otherwise undefined */
  json: any
  signal?: AbortSignal | null
}
/**
 * What a route returns: a Response, or a fault.
 * - 'hang': never answers; rejects only when the caller's AbortSignal fires (a real timeout)
 * - 'timeout': rejects at once as if the caller's timeout had fired (fast stand-in for 'hang')
 * - 'reset': the connection drops (fetch rejects with TypeError, like a refused or reset socket)
 */
export type Reply = Response | 'hang' | 'timeout' | 'reset'
export type Handler = (r: Req) => Reply | undefined | Promise<Reply | undefined>

const bigintSafe = (_k: string, v: unknown) => (typeof v === 'bigint' ? v.toString() : v)
export const json = (v: unknown, status = 200) => new Response(JSON.stringify(v, bigintSafe), { status, headers: { 'content-type': 'application/json' } })
export const text = (s: string, status = 200, type = 'text/plain') => new Response(s, { status, headers: { 'content-type': type } })
/** Truncated / not-JSON bodies that public endpoints really send: cut responses, HTML error pages, empty bodies. */
export const GARBAGE = ['{"jsonrpc":"2.0","result":{"value":12', '<html><body>502 Bad Gateway</body></html>', '', 'null', '[]', '{"result":', '\u0000\u0001\u0002']

function hang(signal?: AbortSignal | null): Promise<Response> {
  return new Promise((_, reject) => {
    if (!signal) return
    if (signal.aborted) return reject(signal.reason ?? new DOMException('aborted', 'AbortError'))
    signal.addEventListener('abort', () => reject(signal.reason ?? new DOMException('aborted', 'AbortError')), { once: true })
  })
}

export interface FakeNet {
  /** every request that reached the fake, in order */
  log: Req[]
  /** requests no route answered (they failed; a test should normally expect none) */
  unexpected: Req[]
  /** requests whose URL contains `part` (and, for JSON-RPC, whose method is `method`) */
  hits(part: string, method?: string): Req[]
  restore(): void
}

/**
 * Replaces the global fetch for the current test file. `passthrough` URLs go to the real fetch: only ever used
 * for 127.0.0.1 (a local node behind a fault-injecting proxy).
 */
export function installFakeNet(handler: Handler, opts: { passthrough?: (url: string) => boolean } = {}): FakeNet {
  const real = globalThis.fetch
  const log: Req[] = []
  const unexpected: Req[] = []
  const f = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (opts.passthrough?.(url)) {
      if (!/^https?:\/\/(127\.0\.0\.1|localhost)[:/]/.test(url)) throw new Error('fakeNet: passthrough is only for local nodes: ' + url)
      return real(input, init)
    }
    const method = (init.method || (input instanceof Request ? input.method : 'GET')).toUpperCase()
    let body = typeof init.body === 'string' ? init.body : init.body instanceof Uint8Array ? new TextDecoder().decode(init.body) : ''
    if (!body && input instanceof Request) body = await input.clone().text()
    const headers: Record<string, string> = {}
    new Headers(init.headers || (input instanceof Request ? input.headers : undefined)).forEach((v, k) => (headers[k] = v))
    let parsed: any
    try {
      parsed = body ? JSON.parse(body) : undefined
    } catch {
      parsed = undefined
    }
    const req: Req = { url, method, headers, body, json: parsed, signal: init.signal }
    log.push(req)
    const r = await handler(req)
    if (r === undefined) {
      unexpected.push(req)
      throw new TypeError(`fakeNet: no route for ${method} ${url} ${body.slice(0, 120)}`)
    }
    if (r === 'hang') return hang(init.signal)
    if (r === 'timeout') throw new DOMException('The operation was aborted due to timeout', 'TimeoutError')
    if (r === 'reset') throw new TypeError('fetch failed')
    return r
  })
  vi.stubGlobal('fetch', f)
  return {
    log,
    unexpected,
    hits: (part, m) => log.filter((x) => x.url.includes(part) && (m === undefined || x.json?.method === m)),
    restore: () => vi.unstubAllGlobals()
  }
}

/* ---------------- JSON-RPC routes ---------------- */

/** A JSON-RPC error answer (HTTP 200 with an `error` object, as nodes send it). */
export class RpcFail {
  constructor(
    public code: number,
    public message: string
  ) {}
}
/** A raw reply for one JSON-RPC method: a fault ('hang', 'timeout', 'reset') or a hand-made Response. */
export class Raw {
  constructor(public reply: Reply) {}
}
export type MethodResult = unknown | RpcFail | Raw
export type Methods = Record<string, (params: any[], req: Req) => MethodResult | Promise<MethodResult>>

/** Answers JSON-RPC 2.0 POSTs (single or batch) from `methods`; an unknown method is a JSON-RPC error -32601. */
export function rpcRoute(methods: Methods): (req: Req) => Promise<Reply> {
  const one = async (m: any, req: Req): Promise<{ out?: unknown; raw?: Reply }> => {
    const fn = methods[m?.method]
    if (!fn) return { out: { jsonrpc: '2.0', id: m?.id ?? null, error: { code: -32601, message: `Method not found: ${m?.method}` } } }
    const r = await fn(m.params || [], req)
    if (r instanceof Raw) return { raw: r.reply }
    if (r instanceof RpcFail) return { out: { jsonrpc: '2.0', id: m.id, error: { code: r.code, message: r.message } } }
    return { out: { jsonrpc: '2.0', id: m.id, result: r } }
  }
  return async (req) => {
    if (Array.isArray(req.json)) {
      const outs = await Promise.all(req.json.map((m) => one(m, req)))
      const raw = outs.find((o) => o.raw)
      return raw ? raw.raw! : json(outs.map((o) => o.out))
    }
    const o = await one(req.json, req)
    return o.raw ?? json(o.out)
  }
}
