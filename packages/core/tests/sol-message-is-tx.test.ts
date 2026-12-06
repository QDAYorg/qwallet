// Solana signMessage must never sign transaction bytes: an ed25519 signature over a transaction message is that
// transaction's signature, so a site could get a transaction signed while showing it as a message.
import { describe, expect, it } from 'vitest'
import { b58, compileMessage, ix, solMessageIsTransaction } from '../src'
import { ABANDON, keysOf } from './reliability/helpers/phrases'

const me = keysOf(ABANDON, 0).sol.address
const you = keysOf(ABANDON, 1).sol.address
const BH = b58.encode(new Uint8Array(32).fill(9))
const enc = (s: string) => new TextEncoder().encode(s)

describe('solMessageIsTransaction', () => {
  it('a compiled transfer message is a transaction', () => {
    expect(solMessageIsTransaction(compileMessage(me, [ix.systemTransfer(me, you, 1n)], BH), me)).toBe(true)
  })
  it('a message paying from another account is still refused', () => {
    expect(solMessageIsTransaction(compileMessage(you, [ix.systemTransfer(you, me, 1n)], BH), me)).toBe(true)
  })
  it('plain sign-in text is not', () => {
    expect(solMessageIsTransaction(enc('Sign in to example.com\nNonce: 8f2a'), me)).toBe(false)
  })
  it('an off-chain message (0xff "solana offchain" header) is not', () => {
    const m = new Uint8Array([0xff, ...enc('solana offchain'), 0, 0, 1, ...enc('hello')])
    expect(solMessageIsTransaction(m, me)).toBe(false)
  })
  it('unparseable bytes that carry the signer key are refused', () => {
    const key = b58.decode(me)
    expect(solMessageIsTransaction(new Uint8Array([0, 0, 0, 7, ...key, 1, 2, 3]), me)).toBe(true)
  })
})
