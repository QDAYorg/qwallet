// Error reports: nothing that identifies a wallet leaves the device (addresses of every network, keys, hashes,
// amounts, recovery words, API keys in URLs), the body stays under 8 KB, the sender is opt-in, and the Worker
// cleans again, caps size, rate-limits and appends safely. Addresses come from the standard test phrases.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { deriveKeys, entropyFromWords, extraAddress, words } from '../src/index'
import { CRASH_MAX_BYTES, cleanReport, crashFrom, crashSender, scrubText } from '../src/crash'
import worker, { ALL_PER_MINUTE, DAY_CAP_BYTES, PER_IP_PER_MINUTE, resetMemoryLimit, type R2Like } from '../../../infra/crash-worker/src/index'

const ABOUT = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
const k = deriveKeys(entropyFromWords(ABOUT.split(' ')))
const addrs = {
  sol: k.sol.address,
  evm: k.evm.address,
  btc: extraAddress(k.extra, 'bitcoin', false),
  btcTest: extraAddress(k.extra, 'bitcoin', true),
  tron: extraAddress(k.extra, 'tron', false),
  ton: extraAddress(k.extra, 'ton', false),
  zec: extraAddress(k.extra, 'zcash', false)
}

describe('scrubbing', () => {
  it('cuts the address of every network', () => {
    // the message is in Russian ("transfer to ... failed"): addresses are cut out of non-Latin text too
    for (const [net, a] of Object.entries(addrs)) {
      const out = scrubText(`Перевод на ${a} не прошёл`)
      expect(out, net).not.toContain(a)
      expect(out, net).not.toContain(a.slice(4, 14))
      expect(out).toMatch(/^Перевод на … не прошёл$|^Перевод на 0x… не прошёл$/)
    }
  })

  it('cuts keys, hashes, signatures, serialized transactions and long numbers', () => {
    const priv = Buffer.from(k.evm.key).toString('hex')
    const sig = Array.from({ length: 88 }, (_, i) => '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'[(i * 7) % 58]).join('')
    const tx = Buffer.from(new Uint8Array(200).map((_, i) => (i * 37) % 256)).toString('base64')
    const out = scrubText(`key ${priv} 0x${priv} sig ${sig} tx ${tx} balance 1500000000 lamports, 0.00123456 ETH, uuid 2f1c3a4b-1d2e-4f5a-8b9c-0d1e2f3a4b5c`)
    for (const bad of [priv, sig, tx.slice(0, 30), '1500000000', '00123456', '2f1c3a4b']) expect(out).not.toContain(bad)
    // short numbers stay: they are codes and counts, not balances
    expect(scrubText('HTTP 429 after 3 tries, code -32602')).toBe('HTTP 429 after 3 tries, code -32602')
  })

  it('cuts API keys and passwords in URLs but keeps the host', () => {
    expect(scrubText('fetch https://mainnet.helius-rpc.com/?api-key=abc123 failed')).toBe('fetch https://mainnet.helius-rpc.com/?… failed')
    expect(scrubText('ws wss://user:secret@rpc.example/ws closed')).toBe('ws wss://…@rpc.example/ws closed')
  })

  it('cuts runs of recovery words, keeps ordinary text', () => {
    const phrase = words(new Uint8Array(16).fill(7)).join(' ')
    expect(scrubText(`bad phrase: ${phrase}`)).toBe('bad phrase: …')
    expect(scrubText(`${ABOUT}, then more`)).not.toContain('abandon abandon')
    expect(scrubText('Cannot read properties of undefined')).toBe('Cannot read properties of undefined')
  })

  it('keeps stack positions (long column numbers are not amounts)', () => {
    const stack = 'TypeError: x is not a function\n    at render (chrome-extension://abcdefghijklmnopabcdefghijklmnop/chunks/App-Bq3.js:1:123456)\n    at anonymous (address at index.android.bundle:1:2345678)'
    const out = scrubText(stack)
    expect(out).toContain('App-Bq3.js:1:123456')
    expect(out).toContain('index.android.bundle:1:2345678')
  })
})

describe('report', () => {
  const base = { platform: 'android' as const, version: '0.3.3', os: 'Android 15', device: 'Google Pixel 8', where: 'js', fatal: true }

  it('keeps known fields only, scrubbed and cut to size', () => {
    const r = cleanReport({ ...base, message: `boom at ${addrs.sol}`, stack: 'Error: boom\n' + '    at f (index.android.bundle:1:2)\n'.repeat(200), balance: '12 SOL', address: addrs.evm, seed: ABOUT })!
    expect(Object.keys(r).sort()).toEqual(['device', 'fatal', 'message', 'os', 'platform', 'stack', 'version', 'where'])
    expect(JSON.stringify(r)).not.toContain(addrs.sol)
    expect(JSON.stringify(r)).not.toContain(addrs.evm)
    expect(JSON.stringify(r)).not.toContain('abandon')
    expect(r.stack!.split('\n').length).toBeLessThanOrEqual(40)
    expect(new TextEncoder().encode(JSON.stringify(r)).length).toBeLessThan(CRASH_MAX_BYTES)
  })

  it('stays under 8 KB whatever comes in', () => {
    // Cyrillic letters take two bytes each in UTF-8
    const r = cleanReport({ ...base, message: 'я'.repeat(5000), stack: 'ж'.repeat(20000), os: 'x'.repeat(500), device: 'y'.repeat(500) })!
    expect(new TextEncoder().encode(JSON.stringify(r)).length).toBeLessThan(CRASH_MAX_BYTES)
    expect(r.message.length).toBeLessThanOrEqual(500)
  })

  it('refuses reports without a message or with an unknown platform; odd versions become ?', () => {
    expect(cleanReport({ ...base, message: '' })).toBeNull()
    expect(cleanReport({ ...base, message: 'x', platform: 'ios' })).toBeNull()
    expect(cleanReport(null)).toBeNull()
    expect(cleanReport({ ...base, message: 'x', version: '<script>' })!.version).toBe('?')
  })

  it('reads any thrown value', () => {
    expect(crashFrom(new TypeError('bad'), base)!.message).toBe('TypeError: bad')
    expect(crashFrom('plain', base)!.message).toBe('plain')
    expect(crashFrom({ message: 'obj' }, base)!.message).toBe('obj')
  })
})

describe('sender', () => {
  const r = cleanReport({ platform: 'extension', version: '0.1.0', message: 'x' })!
  it('sends nothing while reports are off', async () => {
    const post = vi.fn(async () => undefined)
    const send = crashSender({ enabled: () => false, post })
    expect(await send(r)).toBe(false)
    expect(post).not.toHaveBeenCalled()
  })
  it('sends each distinct error once, at most N per session, and never throws', async () => {
    const post = vi.fn(async () => undefined)
    const send = crashSender({ enabled: async () => true, post, max: 2 })
    expect(await send(r)).toBe(true)
    expect(await send(r)).toBe(false)
    expect(await send({ ...r, message: 'y' })).toBe(true)
    expect(await send({ ...r, message: 'z' })).toBe(false)
    expect(post).toHaveBeenCalledTimes(2)
    const failing = crashSender({ enabled: () => true, post: async () => Promise.reject(new Error('offline')) })
    expect(await failing(r)).toBe(false)
  })
})

/** An R2 bucket in memory with etags and conditional puts. */
function bucket() {
  const store = new Map<string, { body: string; etag: string }>()
  let n = 0
  const b: R2Like & { store: typeof store; race?: () => void } = {
    store,
    async get(key) {
      const v = store.get(key)
      return v ? { etag: v.etag, text: async () => v.body } : null
    },
    async put(key, value, opts) {
      b.race?.()
      const cur = store.get(key)
      if (opts?.onlyIf?.etagMatches !== undefined && cur?.etag !== opts.onlyIf.etagMatches) return null
      store.set(key, { body: value, etag: 'e' + ++n })
      return {}
    }
  }
  return b
}
const post = (body: unknown, ip = '203.0.113.7', path = '/report') => new Request('https://crash.example' + path, { method: 'POST', headers: { 'content-type': 'application/json', 'cf-connecting-ip': ip }, body: typeof body === 'string' ? body : JSON.stringify(body) })
const day = () => `reports/${new Date().toISOString().slice(0, 10)}.ndjson`

describe('crash worker', () => {
  beforeEach(() => resetMemoryLimit())

  it('stores a cleaned report as one line of the day’s file', async () => {
    const R = bucket()
    const res = await worker.fetch(post({ platform: 'android', version: '0.3.3', message: `send to ${addrs.tron} failed`, stack: 'at x (a.js:1:2)', extra: 'dropped' }), { REPORTS: R })
    expect(res.status).toBe(204)
    const lines = R.store.get(day())!.body.trim().split('\n').map((l) => JSON.parse(l))
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatchObject({ platform: 'android', version: '0.3.3', message: 'send to … failed' })
    expect(lines[0].extra).toBeUndefined()
    expect(R.store.get(day())!.body).not.toContain('203.0.113.7')
  })

  it('refuses other paths and methods, bad JSON, bad reports and bodies over 8 KB', async () => {
    const R = bucket()
    expect((await worker.fetch(new Request('https://crash.example/reports'), { REPORTS: R })).status).toBe(404)
    expect((await worker.fetch(new Request('https://crash.example/report'), { REPORTS: R })).status).toBe(405)
    expect((await worker.fetch(post('{nope', '1.1.1.1'), { REPORTS: R })).status).toBe(400)
    expect((await worker.fetch(post({ platform: 'android', version: '1' }, '1.1.1.2'), { REPORTS: R })).status).toBe(400)
    expect((await worker.fetch(post({ platform: 'android', version: '1', message: 'x'.repeat(CRASH_MAX_BYTES) }, '1.1.1.3'), { REPORTS: R })).status).toBe(413)
    expect(R.store.size).toBe(0)
  })

  it('rate-limits per IP, with the binding and without it', async () => {
    const R = bucket()
    const ok = { platform: 'extension', version: '0.1.0', message: 'x' }
    for (let i = 0; i < PER_IP_PER_MINUTE; i++) expect((await worker.fetch(post(ok), { REPORTS: R })).status).toBe(204)
    expect((await worker.fetch(post(ok), { REPORTS: R })).status).toBe(429)
    expect((await worker.fetch(post(ok, '198.51.100.1'), { REPORTS: R })).status).toBe(204)
    const PER_IP = { limit: async () => ({ success: false }) }
    expect((await worker.fetch(post(ok, '198.51.100.2'), { REPORTS: R, PER_IP })).status).toBe(429)
  })

  it('caps all reports per minute, whatever the IPs (a flood from many addresses)', async () => {
    const R = bucket()
    const ok = { platform: 'extension', version: '0.1.0', message: 'x' }
    const codes: number[] = []
    for (let i = 0; i < ALL_PER_MINUTE + 3; i++) codes.push((await worker.fetch(post(ok, `192.0.2.${i}`), { REPORTS: R })).status)
    expect(codes.filter((c) => c === 204)).toHaveLength(ALL_PER_MINUTE)
    expect(codes.slice(-3)).toEqual([429, 429, 429])
  })

  it('the Pages route hands the request to the same handler', async () => {
    const { onRequest } = await import('../../../infra/crash-worker/functions/report')
    const R = bucket()
    const res = await onRequest({ request: post({ platform: 'android', version: '1', message: `to ${addrs.sol}` }), env: { REPORTS: R } })
    expect(res.status).toBe(204)
    expect(R.store.get(day())!.body).toContain('"message":"to …"')
  })

  it('two reports at once both land (conditional put), and a full day stops growing', async () => {
    const R = bucket()
    await worker.fetch(post({ platform: 'android', version: '1', message: 'first' }, '10.0.0.1'), { REPORTS: R })
    // another write sneaks in between this request's read and its write, once
    let once = true
    R.race = () => {
      if (!once) return
      once = false
      const cur = R.store.get(day())!
      R.store.set(day(), { body: cur.body + JSON.stringify({ message: 'concurrent' }) + '\n', etag: 'other' })
    }
    expect((await worker.fetch(post({ platform: 'android', version: '1', message: 'second' }, '10.0.0.2'), { REPORTS: R })).status).toBe(204)
    expect(R.store.get(day())!.body.trim().split('\n').map((l) => JSON.parse(l).message)).toEqual(['first', 'concurrent', 'second'])
    R.race = undefined
    R.store.set(day(), { body: 'x'.repeat(DAY_CAP_BYTES), etag: 'full' })
    expect((await worker.fetch(post({ platform: 'android', version: '1', message: 'third' }, '10.0.0.3'), { REPORTS: R })).status).toBe(503)
  })
})
