// Fuzzing the parsers that read bytes from websites and nodes: Solana transactions and messages (legacy and v0),
// Tron raw_data, and the address parsers. Malformed input must end in a plain Error (which the apps show), never a
// crash of another kind, a hang, or a "successful" parse that breaks the decoder's own invariants.
import { describe, expect, it } from 'vitest'
import { b58, compileMessage, decodeMessage, fromHex, isBtcAddress, isTronAddress, parseTransaction, resolveKeys, serializeTransaction, tonParseAddress, type Instruction } from '../../src/index'
import { decodeTronRaw, encodeTronRaw } from '../../src/tron/index'
import { B58, forAll, isPlainError, Rng } from './helpers/gen'

const key = (r: Rng) => b58.encode(r.bytes(32))

/** A random but valid set of instructions over a small pool of keys. */
function instructions(r: Rng, payer: string): Instruction[] {
  const pool = [payer, ...Array.from({ length: r.int(1, 8) }, () => key(r))]
  return Array.from({ length: r.int(1, 5) }, () => ({
    programId: key(r),
    keys: Array.from({ length: r.int(0, 5) }, () => ({ pubkey: r.pick(pool), isSigner: r.bool(0.2), isWritable: r.bool() })),
    data: r.bytes(r.int(0, 40))
  }))
}
function validMessage(r: Rng): Uint8Array {
  const payer = key(r)
  const legacy = compileMessage(payer, instructions(r, payer), key(r))
  if (r.bool()) return legacy
  // v0: version prefix + the legacy body + address table lookups
  const lookups = Array.from({ length: r.int(0, 2) }, () => [...b58.decode(key(r)), ...[r.int(0, 3)].flatMap((n) => [n, ...Array.from({ length: n }, () => r.int(0, 20))]), ...[r.int(0, 3)].flatMap((n) => [n, ...Array.from({ length: n }, () => r.int(0, 20))])])
  return Uint8Array.from([0x80, ...legacy, lookups.length, ...lookups.flat()])
}
function mutate(r: Rng, b: Uint8Array): Uint8Array {
  const a = [...b]
  for (let n = r.int(1, 4); n > 0; n--) {
    const i = r.int(0, Math.max(0, a.length - 1))
    const op = r.int(0, 4)
    if (op === 0 && a.length) a[i] ^= 1 << r.int(0, 7)
    else if (op === 1 && a.length) a[i] = r.pick([0, 1, 0x7f, 0x80, 0xff, r.int(0, 255)])
    else if (op === 2) a.splice(i, 0, r.int(0, 255))
    else if (op === 3 && a.length) a.splice(i, 1)
    else a.length = r.int(0, a.length)
  }
  return Uint8Array.from(a)
}
/** Runs `f`; a thrown value must be a plain Error. Returns the result or undefined. */
function safely<T>(f: () => T, input: Uint8Array | string): T | undefined {
  try {
    return f()
  } catch (e) {
    if (!isPlainError(e)) throw new Error(`crash (${(e as Error)?.constructor?.name}: ${(e as Error)?.message}) on ${typeof input === 'string' ? JSON.stringify(input) : Buffer.from(input).toString('hex')}`)
    return undefined
  }
}
function invariants(m: ReturnType<typeof decodeMessage>) {
  const n = m.accountKeys.length
  const loaded = m.lookups.reduce((s, l) => s + l.writable.length + l.readonly.length, 0)
  expect(m.numRequiredSignatures).toBeGreaterThanOrEqual(1)
  expect(m.numRequiredSignatures).toBeLessThanOrEqual(n)
  expect(m.numReadonlySigned).toBeLessThan(m.numRequiredSignatures)
  expect(m.isSigner(0) && m.isWritable(0)).toBe(true) // the fee payer
  for (const k of [...m.accountKeys, m.recentBlockhash]) expect(b58.decode(k)).toHaveLength(32)
  for (const ix of m.instructions) {
    expect(ix.programIdIndex).toBeLessThan(n)
    for (const a of ix.accounts) expect(a).toBeLessThan(n + loaded)
  }
}

describe('Solana transaction codec', () => {
  it('compile -> decode keeps every instruction, account and flag', () => {
    forAll(
      (r) => {
        const payer = key(r)
        return { payer, ixs: instructions(r, payer), bh: key(r) }
      },
      ({ payer, ixs, bh }) => {
        const m = decodeMessage(compileMessage(payer, ixs, bh))
        invariants(m)
        expect(m.accountKeys[0]).toBe(payer)
        expect(m.recentBlockhash).toBe(bh)
        expect(m.instructions.map((i) => ({ programId: i.programId, keys: i.accounts.map((a) => m.accountKeys[a]), data: i.data }))).toEqual(ixs.map((i) => ({ programId: i.programId, keys: i.keys.map((k) => k.pubkey), data: i.data })))
        for (const i of ixs)
          for (const k of i.keys) {
            const idx = m.accountKeys.indexOf(k.pubkey)
            if (k.isSigner) expect(m.isSigner(idx)).toBe(true)
            if (k.isWritable) expect(m.isWritable(idx)).toBe(true)
          }
      }
    )
  })

  it('serialize -> parseTransaction gives back the signatures and the message', () => {
    forAll(
      (r) => ({ sigs: Array.from({ length: r.int(0, 6) }, () => r.bytes(64)), msg: validMessage(r) }),
      ({ sigs, msg }) => {
        const p = parseTransaction(serializeTransaction(sigs, msg))
        expect(p.signatures).toEqual(sigs)
        expect(p.message).toEqual(msg)
      }
    )
  })

  it('random bytes: a plain Error or a message that keeps the invariants, never a crash', () => {
    forAll(
      (r) => r.bytes(r.int(0, r.bool(0.8) ? 200 : 1300)),
      (b) => {
        const m = safely(() => decodeMessage(b), b)
        if (m) invariants(m)
        safely(() => parseTransaction(b), b)
      },
      { runs: 3000 }
    )
  })

  it('mutated real messages (legacy and v0): a plain Error or a message that keeps the invariants', () => {
    forAll(
      (r) => mutate(r, validMessage(r)),
      (b) => {
        const m = safely(() => decodeMessage(b), b)
        if (!m) return
        invariants(m)
        // resolving lookups against tables of any size either works or is a plain Error
        const tables = new Map(m.lookups.map((l, i) => [l.account, Array.from({ length: i * 7 }, () => b58.encode(new Uint8Array(32).fill(i + 1)))]))
        safely(() => resolveKeys(m, tables), b)
      },
      { runs: 3000 }
    )
  })

  it('mutated wire transactions: parseTransaction never reads past the end or invents signatures', () => {
    forAll(
      (r) => mutate(r, serializeTransaction(Array.from({ length: r.int(0, 3) }, () => r.bytes(64)), validMessage(r))),
      (b) => {
        const p = safely(() => parseTransaction(b), b)
        if (!p) return
        expect(p.signatures.every((s) => s.length === 64)).toBe(true)
        expect(p.signatures.length * 64 + p.message.length).toBeLessThanOrEqual(b.length)
      },
      { runs: 2000 }
    )
  })
})

describe('Tron raw_data decoder', () => {
  // node-built transfer (see tron.test.ts)
  const NODE =
    '0a02a7322208bfd099d3aca8c38540b8a48c899d345a67080112630a2d747970652e676f6f676c65617069732e636f6d2f70726f746f636f6c2e5472616e73666572436f6e747261637412320a1541c8599111f29c1e1e061265b4af93ea1f274ad78a121541b6e708a39781c96bd399c7657780ff9fe9f052a818c0843d70bfe688899d34'

  it('random and mutated bytes: a plain Error, or a canonical transaction that re-encodes to the same bytes', () => {
    forAll(
      (r) => (r.bool(0.3) ? r.bytes(r.int(0, 300)) : mutate(r, fromHex(NODE))),
      (b) => {
        const d = safely(() => decodeTronRaw(b), b)
        if (d) expect(encodeTronRaw(d)).toEqual(b)
      },
      { runs: 3000 }
    )
  })
})

describe('address parsers never crash on garbage', () => {
  it('Bitcoin, Tron and TON parsers answer "no" to random strings instead of throwing', () => {
    const alphabet = B58 + '0OIl+/-_=:qpzry9x8gf2tvdw0s3jn54khce6mua7l' + 'ÀЖ€​ '
    forAll(
      (r) => r.pick(['bc1', 'tb1', 'T', 'UQ', 'EQ', '0:', '-1:', '']) + r.string(alphabet, 0, 100),
      (s) => {
        expect(() => isBtcAddress(s, false)).not.toThrow()
        expect(() => isBtcAddress(s, true)).not.toThrow()
        expect(() => isTronAddress(s)).not.toThrow()
        expect(() => tonParseAddress(s)).not.toThrow()
      },
      { runs: 3000 }
    )
  })
})
