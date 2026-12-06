// Property tests for recipient checks (rules.ts checkRecipient + the chain hooks): valid addresses pass the format
// check, broken ones never do, a look-alike of a known address is never "ok", and invisible or foreign characters
// never slip through. Seeded and reproducible (see helpers/gen.ts).
import { Address } from '@ton/core'
import { describe, expect, it } from 'vitest'
import { b58, checkRecipient, endMatch, extraRecipientHooks, toChecksum, toHex, type Chain, type KnownAddress, type RecipientContext } from '../../src/index'
import { B58, forAll, HEX, Rng } from './helpers/gen'
import { ABANDON, keysOf } from './helpers/phrases'

const ctx = (chain: Chain, known: KnownAddress[] = [], extra: Partial<RecipientContext> = {}): RecipientContext => ({ chain, known, poisoners: new Set(), ...(chain === 'bitcoin' || chain === 'tron' || chain === 'ton' ? extraRecipientHooks(chain, false) : {}), ...extra })
const book = (address: string, label = 'From the book'): KnownAddress => ({ address, label, source: 'book' })
const solAddr = (r: Rng) => b58.encode(r.bytes(32))
const evmAddr = (r: Rng) => toChecksum('0x' + toHex(r.bytes(20)))
const INVISIBLE = ['​', '‌', '‍', '⁠', '﻿', '‮', '­']
const HOMOGLYPH: Record<string, string> = { a: 'а', e: 'е', o: 'о', c: 'с', p: 'р', x: 'х', A: 'А', B: 'В', E: 'Е', C: 'С', '0': 'О', '1': 'ӏ' } // a Latin character and its Cyrillic look-alike

describe('format checks', () => {
  it('Solana: any 32 bytes in base58 passes; other lengths and non-base58 characters are blocked', () => {
    forAll(
      (r) => ({ ok: solAddr(r), short: b58.encode(r.bytes(r.pick([31, 33, 16, 64]))), bad: solAddr(r).replace(/./, r.pick(['0', 'O', 'I', 'l'])) }),
      ({ ok, short, bad }) => {
        expect(checkRecipient(ok, ctx('solana')).code).toBe('new')
        expect(checkRecipient(short, ctx('solana')).level).toBe('block')
        expect(checkRecipient(bad, ctx('solana')).level).toBe('block')
      }
    )
  })

  it('EVM: checksummed, all-lower and all-upper forms pass; one letter with the wrong case is caught as a checksum error', () => {
    forAll(
      (r) => ({ a: evmAddr(r), i: r.int(2, 41) }),
      ({ a, i }) => {
        expect(checkRecipient(a, ctx('evm')).code).toBe('new')
        expect(checkRecipient(a.toLowerCase(), ctx('evm')).code).toBe('new')
        expect(checkRecipient('0x' + a.slice(2).toUpperCase(), ctx('evm')).code).toBe('new')
        if (!/[a-f]/i.test(a[i])) return
        const flipped = a.slice(0, i) + (a[i] === a[i].toLowerCase() ? a[i].toUpperCase() : a[i].toLowerCase()) + a.slice(i + 1)
        const body = flipped.slice(2)
        if (body === body.toLowerCase() || body === body.toUpperCase()) return // a single-case form is valid by EIP-55
        expect(checkRecipient(flipped, ctx('evm')).code).toBe('bad-checksum')
      }
    )
  })

  it('invisible characters and look-alike letters inside an address are always blocked, on every chain', () => {
    const k = keysOf(ABANDON, 0)
    const own: [Chain, string][] = [['solana', k.sol.address], ['evm', k.evm.address], ['bitcoin', k.extra.btcMain.address], ['tron', k.extra.tron.address], ['ton', k.extra.ton.main]]
    forAll(
      (r) => {
        const [chain, a] = r.pick(own)
        const i = r.int(1, a.length - 1)
        const swappable = [...a].map((ch, j) => [ch, j] as const).filter(([ch]) => HOMOGLYPH[ch])
        if (r.bool() || !swappable.length) return { chain, a, edited: a.slice(0, i) + r.pick(INVISIBLE) + a.slice(i) }
        const [ch, j] = r.pick(swappable)
        return { chain, a, edited: a.slice(0, j) + HOMOGLYPH[ch] + a.slice(j + 1) }
      },
      ({ chain, a, edited }) => {
        const v = checkRecipient(edited, ctx(chain, [book(a)]))
        expect(v.level).toBe('block')
        expect(v.code).not.toBe('known')
      }
    )
  })

  it('the same account in another spelling is recognised: EVM case, Bitcoin upper case, TON raw / bounceable / non-bounceable', () => {
    const k = keysOf(ABANDON, 0)
    expect(checkRecipient(k.evm.address.toLowerCase(), ctx('evm', [book(k.evm.address)])).code).toBe('known')
    expect(checkRecipient(k.extra.btcMain.address.toUpperCase(), ctx('bitcoin', [book(k.extra.btcMain.address)])).code).toBe('known')
    const ton = Address.parse(k.extra.ton.main)
    for (const form of [ton.toRawString(), ton.toString({ bounceable: true }), ton.toString({ bounceable: false, urlSafe: false })]) expect(checkRecipient(form, ctx('ton', [book(k.extra.ton.main)])).code, form).toBe('known')
    expect(checkRecipient(`  ${k.sol.address}\n`, ctx('solana', [book(k.sol.address)])).code).toBe('known')
  })
})

describe('look-alikes and poisoners', () => {
  it('same first 4 and last 4 characters as a known address, another middle: blocked (Solana, EVM)', () => {
    forAll(
      (r) => {
        if (r.bool()) {
          const k = solAddr(r)
          return { chain: 'solana' as const, k, a: k.slice(0, 4) + r.string(B58, k.length - 8, k.length - 8) + k.slice(-4) }
        }
        const k = evmAddr(r).toLowerCase()
        return { chain: 'evm' as const, k, a: k.slice(0, 6) + r.string(HEX, 32, 32) + k.slice(-4) }
      },
      ({ chain, k, a }) => {
        if (a === k) return
        const v = checkRecipient(a, ctx(chain, [book(k), book(chain === 'evm' ? evmAddr(new Rng(1)) : solAddr(new Rng(1)), 'other')]))
        expect(v.level).toBe('block') // 'lookalike', or 'invalid' when the edit broke the encoding
        if (v.code !== 'invalid') expect(v.code).toBe('lookalike')
      }
    )
  })

  it('"ok" only ever means "exactly an address the user knows"; everything else needs a second look', () => {
    forAll(
      (r) => {
        const chain = r.pick(['solana', 'evm'] as const)
        const gen = chain === 'solana' ? solAddr : evmAddr
        const known = Array.from({ length: r.int(0, 6) }, () => book(gen(r)))
        return { chain, known, a: r.bool(0.3) && known.length ? r.pick(known).address : gen(r) }
      },
      ({ chain, known, a }) => {
        const v = checkRecipient(a, ctx(chain, known))
        expect(v.level === 'ok').toBe(known.some((k) => k.address.toLowerCase() === a.toLowerCase()))
      }
    )
  })

  it('a known dust sender is blocked unless the user added it on purpose', () => {
    forAll(
      (r) => solAddr(r),
      (a) => {
        expect(checkRecipient(a, ctx('solana', [], { poisoners: new Set([a]) })).code).toBe('poisoner')
        expect(checkRecipient(a, ctx('solana', [{ ...book(a), acknowledgedSimilar: true }], { poisoners: new Set([a]) })).code).toBe('known')
        expect(checkRecipient(a, ctx('solana', [], { self: a })).code).toBe('self')
      }
    )
  })
})

/* TON user-friendly address: base64url(tag, workchain, 32-byte hash, CRC16-XMODEM of the first 34 bytes) */
function crc16(data: Uint8Array) {
  let crc = 0
  for (const b of data) {
    crc ^= b << 8
    for (let i = 0; i < 8; i++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff
  }
  return crc
}
function friendly(tag: number, hash: Uint8Array) {
  const body = Uint8Array.from([tag, 0, ...hash])
  const c = crc16(body)
  return Buffer.from([...body, c >> 8, c & 0xff]).toString('base64url')
}

describe('TON look-alikes', () => {
  // The rule compares the visible forms too, not only the raw ones: a match there is a block, not just a warning.
  it('a TON address that matches the first 4 and last 4 visible characters (after UQ) is blocked, as in other chains', () => {
    const k = keysOf(ABANDON, 0).extra.ton.main // UQ… non-bounceable, mainnet
    const hk = Uint8Array.from(Address.parse(k).hash)
    expect(friendly(0x51, hk)).toBe(k) // our encoder is the real one
    // an attacker's vanity address: hash bytes 0-2 (characters 2-5) and byte 31 + the CRC (last 4 characters) equal,
    // everything else different; two middle bytes are searched so the CRC matches too
    const rng = new Rng(7)
    const h = rng.bytes(32)
    h.set(hk.slice(0, 3), 0)
    h[31] = hk[31]
    h[30] = hk[30] ^ 0x01
    let twin = ''
    for (let x = 0; x < 65536 && !twin.endsWith(k.slice(-4)); x++) {
      h[15] = x >> 8
      h[16] = x & 0xff
      twin = friendly(0x51, h)
    }
    expect(twin.slice(0, 6)).toBe(k.slice(0, 6))
    expect(twin.slice(-4)).toBe(k.slice(-4))
    expect(twin).not.toBe(k)
    const seen = endMatch(twin, k, 'ton') // what the user compares on screen
    expect(seen.prefix >= 4 && seen.suffix >= 4).toBe(true)
    const v = checkRecipient(twin, ctx('ton', [book(k, 'My TON')]))
    // the raw forms (0:<hex>) barely match at the end; the user-friendly forms the person compares do
    expect(v.level).toBe('block')
    expect(v.code).toBe('lookalike')
    // the same twin typed in its bounceable EQ… form, against a book entry stored as UQ…, is caught too
    const eq = Address.parse(twin).toString({ urlSafe: true, bounceable: true, testOnly: false })
    expect(checkRecipient(eq, ctx('ton', [book(k, 'My TON')])).code).toBe('lookalike')
  })
})
