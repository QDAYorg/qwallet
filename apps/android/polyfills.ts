// Must be imported before anything else: React Native lacks some web APIs the wallet core uses.
import 'react-native-get-random-values'
import { Buffer } from 'buffer'

const g = globalThis as any
g.Buffer ??= Buffer
// Hermes ignores Symbol.species for typed arrays, so Buffer#subarray returns a plain Uint8Array without
// Buffer methods; @ton/core calls .copy() on such results while it loads. Keep the Buffer prototype.
const sub = Uint8Array.prototype.subarray
Buffer.prototype.subarray = function (this: Buffer, start?: number, end?: number) {
  return Object.setPrototypeOf(sub.call(this, start, end), Buffer.prototype)
} as any

if (typeof g.TextDecoder === 'undefined') {
  // minimal UTF-8 decoder (Hermes may not ship TextDecoder)
  g.TextDecoder = class {
    decode(input?: ArrayBuffer | ArrayBufferView) {
      if (!input) return ''
      const b = input instanceof ArrayBuffer ? new Uint8Array(input) : new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
      let s = ''
      for (let i = 0; i < b.length; ) {
        const c = b[i++]
        if (c < 0x80) s += String.fromCharCode(c)
        else if (c < 0xe0) s += String.fromCharCode(((c & 0x1f) << 6) | (b[i++] & 0x3f))
        else if (c < 0xf0) s += String.fromCharCode(((c & 0x0f) << 12) | ((b[i++] & 0x3f) << 6) | (b[i++] & 0x3f))
        else {
          const cp = (((c & 0x07) << 18) | ((b[i++] & 0x3f) << 12) | ((b[i++] & 0x3f) << 6) | (b[i++] & 0x3f)) - 0x10000
          s += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff))
        }
      }
      return s
    }
  }
}
