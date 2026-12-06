// Small HTTP helpers: timeouts, retries on 429/5xx, and a concurrency limiter.
import { timeoutSignal } from '../rpc'

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string
  ) {
    super(message)
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export async function getJson<T = any>(
  url: string,
  init: RequestInit & { timeoutMs?: number; retries?: number } = {}
): Promise<T> {
  const { timeoutMs = 25000, retries = 2, ...rest } = init
  let lastErr: unknown
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, {
        ...rest,
        headers: { accept: 'application/json', ...(rest.headers || {}) },
        signal: timeoutSignal(timeoutMs)
      })
      if (res.status === 429 || res.status >= 500) {
        lastErr = new HttpError(res.status, `HTTP ${res.status}`)
        await sleep(600 * (attempt + 1) ** 2)
        continue
      }
      const text = await res.text()
      if (!res.ok) throw new HttpError(res.status, `HTTP ${res.status}: ${text.slice(0, 160)}`)
      return JSON.parse(text) as T
    } catch (e) {
      lastErr = e
      if (e instanceof HttpError && e.status < 500 && e.status !== 429) throw e
      if (attempt < retries) await sleep(500 * (attempt + 1))
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr))
}

export function postJson<T = any>(url: string, body: unknown, init: RequestInit & { timeoutMs?: number; retries?: number } = {}) {
  return getJson<T>(url, {
    ...init,
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(init.headers || {}) },
    body: JSON.stringify(body)
  })
}

/** Run async jobs with at most `limit` in flight. */
export async function pool<T, R>(items: T[], limit: number, fn: (item: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length)
  let next = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++
      out[i] = await fn(items[i], i)
    }
  })
  await Promise.all(workers)
  return out
}

export function chunk<T>(arr: T[], size: number): T[][] {
  const res: T[][] = []
  for (let i = 0; i < arr.length; i += size) res.push(arr.slice(i, i + size))
  return res
}

export const num = (v: unknown): number => {
  const n = typeof v === 'number' ? v : parseFloat(String(v ?? ''))
  return Number.isFinite(n) ? n : 0
}
