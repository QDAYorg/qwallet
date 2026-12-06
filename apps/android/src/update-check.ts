// The update manifest and its check, kept free of React Native so it can be tested on its own.
// The manifest is an envelope { payload, sig }: `payload` is base64 of UTF-8 JSON, `sig` is base64 of an
// Ed25519 signature over exactly those bytes, made with the update key (scripts/make-update-key.ps1).
// Nothing in it is trusted before the signature checks out.
import { ed25519 } from '@noble/curves/ed25519.js'
import { base64, hex } from '@scure/base'

export const APP_ID = 'xyz.qdaynft.wallet'

export interface UpdateInfo {
  /** 0.3.1 */
  version: string
  /** Android versionCode; must be higher than the installed one */
  code: number
  /** where the APK is */
  url: string
  /** SHA-256 of the APK, hex */
  sha256: string
  /** what changed, a line or two */
  notes: string
  date?: string
  /** came from the beta manifest (set by the app, not part of the signed payload) */
  beta?: boolean
}

export class UpdateError extends Error {}

/** Settings → About → Beta versions. */
export type UpdateChannel = 'stable' | 'beta'
/**
 * Manifests to read. Stable: android/latest.json. Beta: android/beta.json and latest.json from the same place, the
 * newer wins, so a stable release published after a beta reaches beta users too. Both are signed with the same key.
 */
export function manifestUrls(stable: string, channel: UpdateChannel): { url: string; beta: boolean }[] {
  const beta = stable.replace(/\/latest\.json(?=$|[?#])/, '/beta.json')
  return channel === 'beta' && beta !== stable ? [{ url: beta, beta: true }, { url: stable, beta: false }] : [{ url: stable, beta: false }]
}
/** The newest of the checked manifests (null when none is newer than the app); on a tie the stable one. */
export function pickUpdate(found: { info: UpdateInfo | null; beta: boolean }[]): UpdateInfo | null {
  let best: UpdateInfo | null = null
  for (const f of found) {
    if (!f.info) continue
    if (!best || f.info.code > best.code || (f.info.code === best.code && !f.beta)) best = { ...f.info, beta: f.beta || undefined }
  }
  return best
}

/** versionCode from a version: 0.3.1 → 301, 1.2.10 → 10210. */
export const versionCode = (v: string) => {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(v)
  if (!m || +m[2] > 99 || +m[3] > 99) throw new UpdateError('The version must look like 0.3.1')
  return +m[1] * 10000 + +m[2] * 100 + +m[3]
}

/**
 * Checks a downloaded manifest. Returns the update when it is signed by `publicKeyHex`, is for this app and
 * is newer than `currentCode`; null when there is nothing newer (an older or equal version is never offered,
 * so a replayed old manifest cannot roll the app back). Throws when the manifest is broken or not signed.
 * `allowLocal` lets test builds use http://localhost.
 */
export function verifyManifest(raw: string, publicKeyHex: string, currentCode: number, allowLocal = false): UpdateInfo | null {
  if (raw.length > 20_000) throw new UpdateError('The update manifest is too large')
  let env: { payload?: unknown; sig?: unknown }
  try {
    env = JSON.parse(raw)
  } catch {
    throw new UpdateError('The update manifest is damaged')
  }
  if (typeof env?.payload !== 'string' || typeof env?.sig !== 'string') throw new UpdateError('The update manifest is damaged')
  let payload: Uint8Array, sig: Uint8Array, pub: Uint8Array
  try {
    payload = base64.decode(env.payload)
    sig = base64.decode(env.sig)
    pub = hex.decode(publicKeyHex.toLowerCase())
  } catch {
    throw new UpdateError('The update manifest is damaged')
  }
  if (pub.length !== 32 || sig.length !== 64 || !ed25519.verify(sig, payload, pub)) throw new UpdateError('The update signature does not match: nothing was downloaded')
  let m: any
  try {
    m = JSON.parse(new TextDecoder().decode(payload))
  } catch {
    throw new UpdateError('The update manifest is damaged')
  }
  if (m?.app !== APP_ID) throw new UpdateError('This update is for another app')
  if (typeof m.version !== 'string' || !Number.isSafeInteger(m.code) || m.code <= 0 || versionCode(m.version) !== m.code) throw new UpdateError('The manifest has a wrong version')
  if (typeof m.sha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(m.sha256)) throw new UpdateError('The manifest has no file checksum')
  const local = allowLocal && /^http:\/\/(localhost|127\.0\.0\.1):\d+\//.test(m.url)
  if (typeof m.url !== 'string' || !(/^https:\/\/[^\s]+$/.test(m.url) || local)) throw new UpdateError('Updates can only be downloaded over https')
  if (m.code <= currentCode) return null
  return { version: m.version, code: m.code, url: m.url, sha256: m.sha256.toLowerCase(), notes: typeof m.notes === 'string' ? m.notes.slice(0, 500) : '', date: typeof m.date === 'string' ? m.date : undefined }
}

/** The signed envelope for a manifest (used by the publishing script and the tests). */
export function signManifest(info: UpdateInfo, secretKeyHex: string): string {
  const payload = new TextEncoder().encode(JSON.stringify({ app: APP_ID, ...info }))
  const sig = ed25519.sign(payload, hex.decode(secretKeyHex.toLowerCase()))
  return JSON.stringify({ payload: base64.encode(payload), sig: base64.encode(sig) })
}
