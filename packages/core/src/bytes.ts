// Byte helpers that work the same in a service worker, an extension page, React Native and Node.
import { base58, base64 } from '@scure/base'

export const b58 = base58
export const toB64 = (b: Uint8Array) => base64.encode(b)
export const fromB64 = (s: string) => base64.decode(s)
export const utf8 = (s: string) => new TextEncoder().encode(s)
export const fromUtf8 = (b: Uint8Array) => new TextDecoder().decode(b)
export const toHex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')
export const fromHex = (h: string) => {
  const s = h.startsWith('0x') ? h.slice(2) : h
  if (s.length % 2 || /[^0-9a-f]/i.test(s)) throw new Error('bad hex')
  return Uint8Array.from(s.match(/../g) || [], (x) => parseInt(x, 16))
}
export const concat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let o = 0
  for (const p of parts) {
    out.set(p, o)
    o += p.length
  }
  return out
}
export const wipe = (...arrs: (Uint8Array | undefined | null)[]) => arrs.forEach((a) => a?.fill(0))
export const eqBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i])
