// The phishing guard must fail closed before its list has been fetched. If `ready()` resolved with no list on a fresh
// install, `check()` would answer "not listed" and guardSite / phishGate would let a listed site connect and sign.
// `ready()` waits for the first download (up to a limit) and keeps retrying while the list is missing.
// Run: npx vitest run packages/core/tests/zz.phishing-failopen.test.ts
import { describe, expect, it } from 'vitest'
import { PhishingGuard } from '../src/phishing'

// fetchPhishList refuses a blocklist under 1000 entries, so pad it like the real list is long
const listed = ['app.uniswap.org.evil.example', ...Array.from({ length: 1000 }, (_, i) => `filler${i}.example`)]
const metamask = JSON.stringify({ blacklist: listed, whitelist: [], fuzzylist: [], tolerance: 1 })

/** A store with no saved list, and a fetcher held open until the test releases it (or failing while "down"). */
function heldFetch() {
  let release!: () => void
  const gate = new Promise<void>((r) => (release = r))
  let down = false
  let calls = 0
  const store = { get: async () => null, set: async () => undefined }
  const fetcher = (async (url: string) => {
    calls++
    if (down) throw new Error('offline')
    await gate
    const body = url.toLowerCase().includes('metamask') ? metamask : ''
    return { ok: true, status: 200, text: async () => body } as unknown as Response
  }) as unknown as typeof fetch
  return { store, fetcher, release: () => release(), setDown: (v: boolean) => (down = v), calls: () => calls }
}

describe('phishing list: the first run waits for the list', () => {
  const url = 'https://app.uniswap.org.evil.example/login'

  it('ready() waits for the first download, so a listed site is caught right after install', async () => {
    const { store, fetcher, release } = heldFetch()
    const guard = new PhishingGuard(store, fetcher)
    const ready = guard.ready()
    setTimeout(release, 20)
    await ready
    expect(guard.check(url)).toMatchObject({ listed: true, kind: 'blocklist' })
  })

  it('a download that never answers does not hang requests: ready() gives up after the wait', async () => {
    const { store, fetcher } = heldFetch()
    const guard = new PhishingGuard(store, fetcher, 50)
    const t0 = Date.now()
    await guard.ready()
    expect(Date.now() - t0).toBeLessThan(2000)
    expect(guard.list).toBeNull()
  })

  it('while the list is missing, the next request tries again (at most once a minute)', async () => {
    const h = heldFetch()
    h.setDown(true)
    const guard = new PhishingGuard(h.store, h.fetcher, 50)
    await guard.ready()
    const first = h.calls()
    await guard.ready() // within the minute: no new attempt
    expect(h.calls()).toBe(first)
    ;(guard as any).tried = Date.now() - 61_000
    h.setDown(false)
    h.release()
    await guard.ready()
    expect(h.calls()).toBeGreaterThan(first)
    expect(guard.check(url).listed).toBe(true)
  })
})
