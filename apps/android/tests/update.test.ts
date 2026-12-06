// The update manifest check: only a manifest signed by the update key, for this app, with a newer version and
// an https file is accepted; everything else is refused before anything is downloaded.
import { ed25519 } from '@noble/curves/ed25519.js'
import { base64 } from '@scure/base'
import { describe, expect, it } from 'vitest'
import { APP_ID, signManifest, verifyManifest, versionCode, type UpdateInfo } from '../src/update-check'

const hex = (b: Uint8Array) => Buffer.from(b).toString('hex')
const secret = hex(ed25519.utils.randomSecretKey())
const pub = hex(ed25519.getPublicKey(Buffer.from(secret, 'hex')))
const info: UpdateInfo = { version: '0.3.1', code: 301, url: 'https://updates.example/android/qwallet-0.3.1.apk', sha256: 'ab'.repeat(32), notes: 'In-app updates' }

describe('update manifest', () => {
  it('versionCode follows the version', () => {
    expect(versionCode('0.3.1')).toBe(301)
    expect(versionCode('1.2.10')).toBe(10210)
    expect(() => versionCode('0.3')).toThrow()
    expect(() => versionCode('0.100.0')).toThrow()
  })

  it('accepts a signed newer version', () => {
    expect(verifyManifest(signManifest(info, secret), pub, 300)).toMatchObject({ version: '0.3.1', code: 301, url: info.url, sha256: info.sha256, notes: info.notes })
  })

  it('offers nothing for the same or an older version (no rollback)', () => {
    expect(verifyManifest(signManifest(info, secret), pub, 301)).toBeNull()
    expect(verifyManifest(signManifest(info, secret), pub, 400)).toBeNull()
  })

  it('refuses another key', () => {
    const other = hex(ed25519.utils.randomSecretKey())
    expect(() => verifyManifest(signManifest(info, other), pub, 300)).toThrow(/signature does not match/)
  })

  it('refuses a changed payload', () => {
    const env = JSON.parse(signManifest(info, secret))
    const p = JSON.parse(Buffer.from(env.payload, 'base64').toString('utf8'))
    p.url = 'https://evil.example/x.apk'
    env.payload = base64.encode(new TextEncoder().encode(JSON.stringify(p)))
    expect(() => verifyManifest(JSON.stringify(env), pub, 300)).toThrow(/signature does not match/)
  })

  it('refuses another app, a version that does not match its code, http and a missing hash', () => {
    const signRaw = (o: object) => {
      const payload = new TextEncoder().encode(JSON.stringify(o))
      return JSON.stringify({ payload: base64.encode(payload), sig: base64.encode(ed25519.sign(payload, Buffer.from(secret, 'hex'))) })
    }
    expect(() => verifyManifest(signRaw({ ...info, app: 'other.app' }), pub, 300)).toThrow(/for another app/)
    expect(() => verifyManifest(signRaw({ ...info, app: APP_ID, code: 999 }), pub, 300)).toThrow(/wrong version/)
    expect(() => verifyManifest(signRaw({ ...info, app: APP_ID, url: 'http://updates.example/a.apk' }), pub, 300)).toThrow(/https/)
    expect(() => verifyManifest(signRaw({ ...info, app: APP_ID, sha256: 'xyz' }), pub, 300)).toThrow(/no file checksum/)
  })

  it('allows http://localhost only for test builds', () => {
    const local = { ...info, url: 'http://localhost:8099/android/a.apk' }
    expect(() => verifyManifest(signManifest(local, secret), pub, 300)).toThrow(/https/)
    expect(verifyManifest(signManifest(local, secret), pub, 300, true)?.url).toBe(local.url)
  })

  it('refuses garbage without throwing anything but a readable error', () => {
    for (const raw of ['', 'null', '{}', '{"payload":1,"sig":2}', '{"payload":"!!","sig":"??"}', 'x'.repeat(30_000)]) expect(() => verifyManifest(raw, pub, 300)).toThrow()
  })
})
