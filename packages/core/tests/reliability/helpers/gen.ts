// A small seeded generator and property runner (no fast-check: no new dependency in a wallet's supply chain).
// Runs are reproducible: a failure prints the seed and the input. QWALLET_FUZZ_SEED picks another seed and
// QWALLET_FUZZ_SCALE multiplies the number of runs, e.g. a long local run with a random seed.
export class Rng {
  private a: number
  private b: number
  private c: number
  private d: number
  constructor(seed: number) {
    // sfc32, seeded through splitmix32
    let s = seed >>> 0
    const next = () => {
      s = (s + 0x9e3779b9) >>> 0
      let z = s
      z = Math.imul(z ^ (z >>> 16), 0x85ebca6b) >>> 0
      z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35) >>> 0
      return (z ^ (z >>> 16)) >>> 0
    }
    this.a = next()
    this.b = next()
    this.c = next()
    this.d = next()
  }
  u32(): number {
    const t = (((this.a + this.b) >>> 0) + this.d) >>> 0
    this.d = (this.d + 1) >>> 0
    this.a = this.b ^ (this.b >>> 9)
    this.b = (this.c + (this.c << 3)) >>> 0
    this.c = ((this.c << 21) | (this.c >>> 11)) >>> 0
    this.c = (this.c + t) >>> 0
    return t
  }
  /** integer in [min, max] */
  int(min: number, max: number): number {
    return min + (this.u32() % (max - min + 1))
  }
  bool(p = 0.5): boolean {
    return this.u32() / 0x100000000 < p
  }
  pick<T>(list: readonly T[]): T {
    return list[this.int(0, list.length - 1)]
  }
  bytes(n: number): Uint8Array {
    const out = new Uint8Array(n)
    for (let i = 0; i < n; i++) out[i] = this.u32() & 0xff
    return out
  }
  /** a bigint below 2^bits, biased towards edges (0, 1, all ones, powers of ten) */
  big(bits: number): bigint {
    const r = this.int(0, 9)
    const max = (1n << BigInt(bits)) - 1n
    if (r === 0) return 0n
    if (r === 1) return 1n
    if (r === 2) return max
    if (r === 3) {
      const p = 10n ** BigInt(this.int(0, Math.floor(bits * 0.3)))
      return p > max ? max : p
    }
    let v = 0n
    const len = this.int(1, bits)
    for (let i = 0; i < len; i += 32) v = (v << 32n) | BigInt(this.u32())
    return v & ((1n << BigInt(len)) - 1n)
  }
  string(alphabet: string, min: number, max: number): string {
    const n = this.int(min, max)
    let s = ''
    for (let i = 0; i < n; i++) s += alphabet[this.int(0, alphabet.length - 1)]
    return s
  }
}

export const FUZZ_SEED = Number(process.env.QWALLET_FUZZ_SEED || 20261113)
export const FUZZ_SCALE = Number(process.env.QWALLET_FUZZ_SCALE || 1)

const show = (v: unknown) => {
  try {
    return JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? x.toString() + 'n' : x instanceof Uint8Array ? 'hex:' + Buffer.from(x).toString('hex') : x))
  } catch {
    return String(v)
  }
}

/** Runs `prop` on `runs` generated inputs; on the first failure throws with the seed, run number and input. */
export function forAll<T>(gen: (r: Rng) => T, prop: (v: T) => void, o: { runs?: number; seed?: number } = {}) {
  const seed = o.seed ?? FUZZ_SEED
  const runs = Math.round((o.runs ?? 400) * FUZZ_SCALE)
  const rng = new Rng(seed)
  for (let i = 0; i < runs; i++) {
    const v = gen(rng)
    try {
      prop(v)
    } catch (e) {
      const err = new Error(`property failed (seed ${seed}, run ${i}) for input ${show(v).slice(0, 2000)}:\n${(e as Error)?.message || e}`)
      ;(err as any).cause = e
      throw err
    }
  }
}

/** True for the errors our parsers mean to throw; false for crashes (TypeError, RangeError, ...) that only look like rejections. */
export const isPlainError = (e: unknown) => e instanceof Error && e.constructor === Error

export const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
export const HEX = '0123456789abcdef'
