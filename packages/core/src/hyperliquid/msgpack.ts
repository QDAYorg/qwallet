// A minimal MessagePack encoder, byte for byte what Hyperliquid hashes: the Python SDK hashes an L1 action as
// `msgpack.packb(action)` (hyperliquid-python-sdk, hyperliquid/utils/signing.py, action_hash), i.e. msgpack-python
// >= 1.0 defaults: the smallest integer form (unsigned for non-negative), str8 allowed, bin for bytes, map keys in
// insertion order. Spec: https://github.com/msgpack/msgpack/blob/master/spec.md
// Object fields that are `undefined` are left out (an optional field the action does not have); anything the spec
// cannot carry exactly (NaN, a fraction where an integer is meant) is the caller's to avoid: prices and sizes travel
// as strings in Hyperliquid's wire format.

export type Packable = null | boolean | number | bigint | string | Uint8Array | Packable[] | { [k: string]: Packable | undefined }

const utf8 = new TextEncoder()

class Out {
  private buf = new Uint8Array(256)
  private n = 0
  private room(k: number) {
    if (this.n + k <= this.buf.length) return
    let size = this.buf.length * 2
    while (size < this.n + k) size *= 2
    const b = new Uint8Array(size)
    b.set(this.buf.subarray(0, this.n))
    this.buf = b
  }
  byte(x: number) {
    this.room(1)
    this.buf[this.n++] = x & 0xff
  }
  /** big-endian unsigned integer of `len` bytes */
  uint(x: bigint, len: number) {
    this.room(len)
    for (let i = len - 1; i >= 0; i--) {
      this.buf[this.n + i] = Number(x & 0xffn)
      x >>= 8n
    }
    this.n += len
  }
  bytes(b: Uint8Array) {
    this.room(b.length)
    this.buf.set(b, this.n)
    this.n += b.length
  }
  done() {
    return this.buf.slice(0, this.n)
  }
}

function int(o: Out, v: bigint) {
  if (v >= 0n) {
    if (v < 128n) return o.byte(Number(v))
    if (v < 0x100n) return o.byte(0xcc), o.uint(v, 1)
    if (v < 0x10000n) return o.byte(0xcd), o.uint(v, 2)
    if (v < 0x100000000n) return o.byte(0xce), o.uint(v, 4)
    if (v < 0x10000000000000000n) return o.byte(0xcf), o.uint(v, 8)
    throw new Error('msgpack: integer too large')
  }
  if (v >= -32n) return o.byte(Number(v) & 0xff)
  if (v >= -0x80n) return o.byte(0xd0), o.uint(BigInt.asUintN(8, v), 1)
  if (v >= -0x8000n) return o.byte(0xd1), o.uint(BigInt.asUintN(16, v), 2)
  if (v >= -0x80000000n) return o.byte(0xd2), o.uint(BigInt.asUintN(32, v), 4)
  if (v >= -0x8000000000000000n) return o.byte(0xd3), o.uint(BigInt.asUintN(64, v), 8)
  throw new Error('msgpack: integer too small')
}

function head(o: Out, n: number, fix: number | null, fixMax: number, c8: number | null, c16: number, c32: number) {
  if (fix !== null && n <= fixMax) return o.byte(fix | n)
  if (c8 !== null && n < 0x100) return o.byte(c8), o.uint(BigInt(n), 1)
  if (n < 0x10000) return o.byte(c16), o.uint(BigInt(n), 2)
  return o.byte(c32), o.uint(BigInt(n), 4)
}

function put(o: Out, v: Packable | undefined) {
  if (v === undefined) throw new Error('msgpack: undefined value')
  if (v === null) return o.byte(0xc0)
  if (v === true) return o.byte(0xc3)
  if (v === false) return o.byte(0xc2)
  if (typeof v === 'bigint') return int(o, v)
  if (typeof v === 'number') {
    if (Number.isInteger(v)) {
      if (!Number.isSafeInteger(v)) throw new Error('msgpack: unsafe integer, pass a bigint')
      return int(o, BigInt(v))
    }
    if (!Number.isFinite(v)) throw new Error('msgpack: not a finite number')
    // float 64, as msgpack-python packs a Python float
    o.byte(0xcb)
    const b = new Uint8Array(8)
    new DataView(b.buffer).setFloat64(0, v)
    return o.bytes(b)
  }
  if (typeof v === 'string') {
    const b = utf8.encode(v)
    head(o, b.length, 0xa0, 31, 0xd9, 0xda, 0xdb)
    return o.bytes(b)
  }
  if (v instanceof Uint8Array) {
    head(o, v.length, null, 0, 0xc4, 0xc5, 0xc6)
    return o.bytes(v)
  }
  if (Array.isArray(v)) {
    head(o, v.length, 0x90, 15, null, 0xdc, 0xdd)
    for (const x of v) put(o, x)
    return
  }
  const keys = Object.keys(v).filter((k) => v[k] !== undefined)
  head(o, keys.length, 0x80, 15, null, 0xde, 0xdf)
  for (const k of keys) {
    put(o, k)
    put(o, v[k])
  }
}

/** MessagePack bytes of `v`, in the form msgpack-python's packb gives. */
export function packb(v: Packable): Uint8Array {
  const o = new Out()
  put(o, v)
  return o.done()
}
