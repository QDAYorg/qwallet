// All addresses here are synthetic (generated from a fixed seed), not real wallets.
import { describe, expect, it } from 'vitest'
import { base58Decode, base58Encode, checkRecipient, endMatch, toChecksum, type KnownAddress, type RecipientContext } from '../src/rules'

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'

// deterministic PRNG so the fixtures never change
function rng(seed: number) {
  let s = seed >>> 0
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0
    return s
  }
}
function solAddress(seed: number): string {
  const r = rng(seed)
  const bytes = new Uint8Array(32).map(() => r() & 0xff)
  bytes[0] |= 0x80 // keep the encoding at full length
  return base58Encode(bytes)
}
/** Same first `keepStart` and last `keepEnd` characters, different middle, still a valid 32-byte address. */
function solLookalike(addr: string, keepStart: number, keepEnd: number, seed = 7): string {
  const r = rng(seed)
  for (let attempt = 0; attempt < 1000; attempt++) {
    const chars = addr.split('')
    for (let i = keepStart; i < addr.length - keepEnd; i++) {
      let c = B58[r() % 58]
      while (c === addr[i]) c = B58[r() % 58]
      chars[i] = c
    }
    const out = chars.join('')
    if (base58Decode(out)?.length === 32) return out
  }
  throw new Error('could not build a look-alike')
}
function evmAddress(seed: number): string {
  const r = rng(seed)
  let h = ''
  for (let i = 0; i < 40; i++) h += (r() % 16).toString(16)
  return toChecksum('0x' + h)
}
function evmLookalike(addr: string, keepStart: number, keepEnd: number): string {
  const body = addr.slice(2).toLowerCase().split('')
  for (let i = keepStart; i < 40 - keepEnd; i++) body[i] = body[i] === 'a' ? 'b' : 'a'
  return toChecksum('0x' + body.join(''))
}

const EXCHANGE_SOL = solAddress(1)
const FRIEND_SOL = solAddress(2)
const OWN_SOL = solAddress(3)
const solCtx = (over: Partial<RecipientContext> = {}): RecipientContext => ({
  chain: 'solana',
  known: [
    { address: EXCHANGE_SOL, label: 'Exchange', source: 'book' },
    { address: FRIEND_SOL, label: 'Friend', source: 'sent' },
    { address: OWN_SOL, label: 'My second', source: 'own' }
  ],
  poisoners: new Set(),
  ...over
})

describe('fixtures', () => {
  it('generates valid, distinct Solana addresses', () => {
    for (const a of [EXCHANGE_SOL, FRIEND_SOL, OWN_SOL]) expect(base58Decode(a)?.length).toBe(32)
    expect(new Set([EXCHANGE_SOL, FRIEND_SOL, OWN_SOL]).size).toBe(3)
  })
  it('look-alike keeps the ends and changes the middle', () => {
    const fake = solLookalike(EXCHANGE_SOL, 4, 4)
    expect(fake).not.toBe(EXCHANGE_SOL)
    expect(fake.slice(0, 4)).toBe(EXCHANGE_SOL.slice(0, 4))
    expect(fake.slice(-4)).toBe(EXCHANGE_SOL.slice(-4))
  })
})

describe('Solana recipients', () => {
  it('exact match with the book is ok and shows the label', () => {
    const v = checkRecipient(EXCHANGE_SOL, solCtx())
    expect(v.level).toBe('ok')
    expect(v.similarTo?.label).toBe('Exchange')
  })

  it('first 4 and last 4 equal, middle different: blocked as a look-alike', () => {
    const v = checkRecipient(solLookalike(EXCHANGE_SOL, 4, 4), solCtx())
    expect(v).toMatchObject({ level: 'block', code: 'lookalike' })
    expect(v.similarTo?.label).toBe('Exchange')
  })

  it('longer matching ends (6+6) are blocked too', () => {
    expect(checkRecipient(solLookalike(FRIEND_SOL, 6, 6), solCtx()).code).toBe('lookalike')
  })

  it('only the first 4 match: warning, not block', () => {
    const v = checkRecipient(solLookalike(EXCHANGE_SOL, 4, 0), solCtx())
    expect(v).toMatchObject({ level: 'warn', code: 'similar' })
  })

  it('3 + 3 match: warning', () => {
    const v = checkRecipient(solLookalike(EXCHANGE_SOL, 3, 3), solCtx())
    expect(v).toMatchObject({ level: 'warn', code: 'similar' })
  })

  it('an address that sent dust is blocked even if it looks unrelated', () => {
    const duster = solAddress(99)
    expect(checkRecipient(duster, solCtx({ poisoners: new Set([duster]) }))).toMatchObject({ level: 'block', code: 'poisoner' })
  })

  it('a duster stays blocked even if it was put in the book without acknowledging the warning', () => {
    const duster = solAddress(99)
    const known: KnownAddress[] = [...solCtx().known, { address: duster, label: 'Planted', source: 'book' }]
    expect(checkRecipient(duster, solCtx({ known, poisoners: new Set([duster]) })).code).toBe('poisoner')
  })

  it('the user can deliberately allow a duster through the address book', () => {
    const duster = solAddress(99)
    const known: KnownAddress[] = [...solCtx().known, { address: duster, label: 'Checked', source: 'book', acknowledgedSimilar: true }]
    expect(checkRecipient(duster, solCtx({ known, poisoners: new Set([duster]) })).level).toBe('ok')
  })

  it('case-only differences still count as a look-alike', () => {
    // Flip the case of one middle letter whose other case is also in base58 (no I, O, l in the alphabet).
    // Try known addresses from several seeds until the result still decodes to 32 bytes.
    const flipCase = (c: string) => (c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase())
    let pair: { real: string; fake: string } | null = null
    for (let seed = 1; seed < 200 && !pair; seed++) {
      const real = solAddress(seed)
      for (let i = 8; i < real.length - 8 && !pair; i++) {
        const c = real[i]
        if (flipCase(c) === c || !B58.includes(flipCase(c))) continue
        const fake = real.slice(0, i) + flipCase(c) + real.slice(i + 1)
        if (base58Decode(fake)?.length === 32) pair = { real, fake }
      }
    }
    expect(pair).not.toBeNull()
    const ctx = solCtx({ known: [{ address: pair!.real, label: 'Exchange', source: 'book' }] })
    expect(checkRecipient(pair!.fake, ctx)).toMatchObject({ level: 'block', code: 'lookalike' })
  })

  it('new address: warning "new recipient"', () => {
    expect(checkRecipient(solAddress(50), solCtx())).toMatchObject({ level: 'warn', code: 'new' })
  })

  it('a token mint or a program is blocked', () => {
    const mint = solAddress(77)
    expect(checkRecipient(mint, solCtx({ isMintOrProgram: (a) => a === mint })).code).toBe('mint-or-program')
  })

  it('a PDA (off-curve) gets a warning', () => {
    const pda = solAddress(78)
    expect(checkRecipient(pda, solCtx({ isOffCurve: (a) => a === pda })).code).toBe('off-curve')
  })

  it('rejects garbage, wrong length and characters outside base58', () => {
    expect(checkRecipient('not an address', solCtx()).code).toBe('invalid')
    expect(checkRecipient(EXCHANGE_SOL.slice(0, 20), solCtx()).code).toBe('invalid')
    expect(checkRecipient(EXCHANGE_SOL.slice(0, -1) + '0', solCtx()).code).toBe('invalid') // 0 is not in base58
  })

  it('trims spaces around a pasted address', () => {
    expect(checkRecipient(`  ${EXCHANGE_SOL}\n`, solCtx()).level).toBe('ok')
  })
})

describe('EVM recipients', () => {
  const EX = evmAddress(10)
  const evmCtx = (over: Partial<RecipientContext> = {}): RecipientContext => ({
    chain: 'evm',
    known: [{ address: EX, label: 'Exchange', source: 'book' }],
    poisoners: new Set(),
    ...over
  })

  it('exact match ignores case', () => {
    expect(checkRecipient(EX.toLowerCase(), evmCtx()).level).toBe('ok')
  })

  it('look-alike with the same first and last 4 hex chars is blocked', () => {
    expect(checkRecipient(evmLookalike(EX, 4, 4), evmCtx()).code).toBe('lookalike')
  })

  it('look-alike written in lower case is still caught', () => {
    expect(checkRecipient(evmLookalike(EX, 5, 5).toLowerCase(), evmCtx()).code).toBe('lookalike')
  })

  it('a broken EIP-55 checksum is blocked', () => {
    const body = EX.slice(2)
    const i = body.search(/[a-f]/)
    const broken = '0x' + body.slice(0, i) + body[i].toUpperCase() + body.slice(i + 1)
    expect(checkRecipient(broken, evmCtx()).code).toBe('bad-checksum')
  })

  it('sending a token to its own contract is blocked', () => {
    const usdc = evmAddress(11)
    expect(checkRecipient(usdc, evmCtx({ tokenAddress: usdc })).code).toBe('token-contract')
  })

  it('zero address is blocked', () => {
    expect(checkRecipient('0x' + '0'.repeat(40), evmCtx()).code).toBe('zero-address')
  })

  it('a contract recipient gets a warning', () => {
    const c = evmAddress(12)
    expect(checkRecipient(c, evmCtx({ hasContractCode: (a) => a.toLowerCase() === c.toLowerCase() })).code).toBe('contract')
  })

  it('a zero-value "transfer" sender (poisoner) is blocked', () => {
    const p = evmAddress(13)
    expect(checkRecipient(p, evmCtx({ poisoners: new Set([p.toLowerCase()]) })).code).toBe('poisoner')
  })
})

describe('endMatch', () => {
  it('counts the 0x-less hex body for EVM', () => {
    expect(endMatch('0xabcd0000000000000000000000000000000000ef', '0xABCD1111111111111111111111111111111111EF', 'evm')).toEqual({ prefix: 4, suffix: 2 })
  })
})
