// Update channels: stable reads latest.json; beta reads beta.json and latest.json from the same place and takes
// the newer, so a stable release made after a beta still reaches beta phones. Both pass the same signature check.
import { ed25519 } from '@noble/curves/ed25519.js'
import { describe, expect, it } from 'vitest'
import { manifestUrls, pickUpdate, signManifest, verifyManifest, type UpdateInfo } from '../src/update-check'
import config from '../update.config.json'

const hex = (b: Uint8Array) => Buffer.from(b).toString('hex')
const secret = hex(ed25519.utils.randomSecretKey())
const pub = hex(ed25519.getPublicKey(Buffer.from(secret, 'hex')))
const info = (version: string, code: number): UpdateInfo => ({ version, code, url: `https://updates.example/android/qwallet-${version}.apk`, sha256: 'cd'.repeat(32), notes: '' })
const BASE = 'https://pub-x.r2.dev/android/latest.json'

describe('update channel', () => {
  it('stable reads latest.json only', () => {
    expect(manifestUrls(BASE, 'stable')).toEqual([{ url: BASE, beta: false }])
  })

  it('beta reads beta.json next to latest.json, and latest.json too', () => {
    expect(manifestUrls(BASE, 'beta')).toEqual([
      { url: 'https://pub-x.r2.dev/android/beta.json', beta: true },
      { url: BASE, beta: false }
    ])
    expect(manifestUrls(BASE + '?v=1', 'beta')[0].url).toBe('https://pub-x.r2.dev/android/beta.json?v=1')
    // the real config points at latest.json, so beta has a place to look
    expect(manifestUrls(config.manifestUrl, 'beta')[0].url).toMatch(/\/android\/beta\.json$/)
  })

  it('a manifest address that is not latest.json gets no beta', () => {
    expect(manifestUrls('https://x.example/m.json', 'beta')).toEqual([{ url: 'https://x.example/m.json', beta: false }])
  })

  it('the newer one wins and is marked beta; on a tie the stable one', () => {
    expect(pickUpdate([{ info: info('0.4.0', 400), beta: true }, { info: info('0.3.5', 305), beta: false }])).toMatchObject({ version: '0.4.0', beta: true })
    expect(pickUpdate([{ info: info('0.4.0', 400), beta: true }, { info: info('0.4.1', 401), beta: false }])).toMatchObject({ version: '0.4.1' })
    expect(pickUpdate([{ info: info('0.4.0', 400), beta: true }, { info: info('0.4.0', 400), beta: false }])!.beta).toBeUndefined()
    // no beta published (404) or nothing newer
    expect(pickUpdate([{ info: null, beta: true }, { info: info('0.3.5', 305), beta: false }])).toMatchObject({ version: '0.3.5' })
    expect(pickUpdate([{ info: null, beta: true }, { info: null, beta: false }])).toBeNull()
  })

  it('a beta manifest goes through the same check: a phone never rolls back when it leaves beta', () => {
    const beta = verifyManifest(signManifest(info('0.4.0', 400), secret), pub, 305)
    // after leaving beta on 0.4.0 the stable 0.3.6 is older: nothing is offered
    const stable = verifyManifest(signManifest(info('0.3.6', 306), secret), pub, 400)
    expect(beta?.code).toBe(400)
    expect(stable).toBeNull()
    expect(() => verifyManifest(signManifest(info('0.4.0', 400), hex(ed25519.utils.randomSecretKey())), pub, 305)).toThrow(/signature does not match/)
  })
})
