// Property tests for amounts: what the user types becomes exactly the base units that are signed, and base units
// are shown without float rounding. Seeded and reproducible (see helpers/gen.ts).
import { formatUnits as viemFormat } from 'viem'
import { describe, expect, it } from 'vitest'
import { evmUi, formatBtc, formatUnits, parseUnits, transferTx } from '../../src/index'
import { forAll, isPlainError } from './helpers/gen'

const FROM = '0x9858EfFD232B4033E47d90003D41EC34EcaEda94'
const TO = '0x6Fac4D18c912343BF86fa7049364Dd4E424Ab9C0'
const TOKEN = '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238'
const evmRaw = (amount: string, decimals: number) => -transferTx(11155111, FROM, TO, TOKEN, amount, decimals).expect![0].delta
const CANON = /^\d+(\.\d*[1-9])?$/

describe('amount parsing and formatting (Solana / Bitcoin / Tron / TON path: parseUnits, formatUnits)', () => {
  it('round trip: parse(format(x)) = x for 0 to 2^256, 0 to 30 decimals; the text is plain digits, no exponent', () => {
    forAll(
      (r) => ({ raw: r.big(256), d: r.int(0, 30) }),
      ({ raw, d }) => {
        const s = formatUnits(raw, d)
        expect(s).toMatch(CANON)
        expect(parseUnits(s, d)).toBe(raw)
      }
    )
  })

  it('a comma works as the decimal point; spaces around and leading/trailing zeros do not change the value', () => {
    forAll(
      (r) => ({ raw: r.big(128), d: r.int(1, 24), lead: r.int(0, 3), trail: r.int(0, 3) }),
      ({ raw, d, lead, trail }) => {
        const s = formatUnits(raw, d)
        const [w, f = ''] = s.split('.')
        const padded = '0'.repeat(lead) + w + (f || trail ? '.' + (f + '0'.repeat(trail)).slice(0, d) : '')
        expect(parseUnits(` ${padded.replace('.', ',')}\n`, d)).toBe(raw)
      }
    )
  })

  it('more decimals than the token has is an error, never a rounded amount', () => {
    forAll(
      (r) => ({ w: r.int(0, 10_000), d: r.int(0, 18), extra: r.string('0123456789', 0, 6) + r.pick(['1', '5', '9']) }),
      ({ w, d, extra }) => {
        const s = `${w}.${'0'.repeat(d)}${extra}`
        expect(() => parseUnits(s, d)).toThrow(/decimal places/)
      }
    )
  })

  it('anything that is not a plain decimal number is refused with an Error (never a crash, never a guess)', () => {
    const odd = ['', ' ', '.', ',', '.5', '5.', '-1', '+1', '1e3', '1E-3', '0x10', 'NaN', 'Infinity', '1 000', '1_000', '1,000.5', '1.2.3', '١٢', '１２', '1​2', '٫5', '--1', '1..2']
    for (const s of odd) {
      let err: unknown
      try {
        parseUnits(s, 9)
      } catch (e) {
        err = e
      }
      expect(isPlainError(err), `input ${JSON.stringify(s)}`).toBe(true)
    }
    forAll(
      (r) => r.string('0123456789.,-+eExX _ ', 0, 12),
      (s) => {
        let v: bigint | undefined
        let err: unknown
        try {
          v = parseUnits(s, 6)
        } catch (e) {
          err = e
        }
        const plain = /^\d+([.,]\d+)?$/.test(s.trim())
        if (err) expect(isPlainError(err)).toBe(true)
        if (v !== undefined) {
          expect(plain).toBe(true) // accepted only plain numbers...
          expect(v).toBe(parseUnits(s.trim().replace(',', '.'), 6)) // ...with the obvious value
        }
      }
    )
  })

  it('a thousands separator is read as a decimal comma ("1,000" = 1): an amount can come out smaller than meant, never larger', () => {
    expect(parseUnits('1,000', 6)).toBe(1_000_000n)
    expect(parseUnits('1,5', 6)).toBe(1_500_000n)
    expect(() => parseUnits('1,000,000', 6)).toThrow()
  })

  it('huge and tiny values', () => {
    const max = 2n ** 256n - 1n
    expect(parseUnits(formatUnits(max, 18), 18)).toBe(max)
    expect(formatUnits(1n, 30)).toBe('0.' + '0'.repeat(29) + '1')
    expect(formatUnits(-1n, 9)).toBe('-0.000000001')
    expect(formatUnits(0n, 0)).toBe('0')
  })

  it('Bitcoin formatting and EVM (viem) formatting agree with formatUnits', () => {
    forAll(
      (r) => ({ raw: r.big(80) * (r.bool() ? -1n : 1n), d: r.int(0, 30) }),
      ({ raw, d }) => {
        expect(formatBtc(raw)).toBe(formatUnits(raw, 8))
        expect(evmUi(raw, d)).toBe(formatUnits(raw, d))
        expect(viemFormat(raw, d)).toBe(formatUnits(raw, d))
      }
    )
  })
})

describe('EVM amount parsing (transferTx, viem parseUnits)', () => {
  it('agrees with parseUnits for every amount that has at most the token decimals', () => {
    forAll(
      (r) => ({ raw: r.big(200) + 1n, d: r.pick([0, 6, 8, 18]) }),
      ({ raw, d }) => {
        const s = formatUnits(raw, d)
        expect(evmRaw(s, d)).toBe(raw)
        expect(evmRaw(s.replace('.', ','), d)).toBe(raw)
      }
    )
  })

  it('refuses zero, negatives and non-numbers', () => {
    for (const s of ['0', '0.000', '-1', 'abc', '1e3', '0x1', '']) expect(() => evmRaw(s, 6), JSON.stringify(s)).toThrow()
  })

  // Extra decimals are refused, not rounded (rounding would send 1.000001 USDC for 1.0000005).
  it('more decimals than the token has are refused, as in Solana / Tron / TON', () => {
    expect(() => evmRaw('1.0000005', 6)).toThrow(/decimal places/)
    expect(() => evmRaw('0.0000004', 6)).toThrow(/decimal places/)
    expect(() => parseUnits('1.0000005', 6)).toThrow(/decimal places/)
    expect(evmRaw('1.000001', 6)).toBe(1_000_001n)
  })
})
