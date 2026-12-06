import { describe, expect, it } from 'vitest'
import { ed25519 } from '@noble/curves/ed25519.js'
import { mnemonicToSeedSync } from '@scure/bip39'
import { b58, compileMessage, decodeMessage, deriveKeys, entropyFromWords, ix, open, resolveKeys, seal, slip10, toHex, words, WrongPassword, parseTransaction, serializeTransaction } from '../src/index'

describe('keys', () => {
  it('SLIP-0010 vector 1 and BIP39 Trezor vector', () => {
    const seed = Uint8Array.from(Array.from({ length: 16 }, (_, i) => i))
    expect(toHex(slip10(seed, 'm').key)).toBe('2b4be7f19ee27bbf30c667b642d5f4aa69fd169872f8fc3059c08ebae2eb19e7')
    expect(toHex(slip10(seed, "m/0'/1'").key)).toBe('b1d0bad404bf35da785a64ca1ac54b2617211d2777696fbffaf208f746ae84f2')
    expect(toHex(mnemonicToSeedSync('abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about', 'TREZOR'))).toMatch(/^c55257c360c07c72/)
  })
  it('EVM path gives the known anvil account 0', () => {
    const e = entropyFromWords('test test test test test test test test test test test junk'.split(' '))
    expect(deriveKeys(e).evm.address).toBe('0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266')
  })
  it('words round trip', () => {
    const e = new Uint8Array(32).fill(9)
    expect(entropyFromWords(words(e))).toEqual(e)
    expect(() => entropyFromWords(['abandon'])).toThrow()
  })
})

describe('vault (WebCrypto + Argon2id)', () => {
  it('seal/open; wrong password and edited meta are refused', async () => {
    const e = new Uint8Array(32).fill(4)
    const k = deriveKeys(e)
    const v = await seal(e, 'password-1234', { sol: k.sol.address, evm: k.evm.address, createdAt: 'x', imported: false })
    expect(await open(v, 'password-1234')).toEqual(e)
    await expect(open(v, 'wrong-password')).rejects.toBeInstanceOf(WrongPassword)
    await expect(open({ ...v, meta: { ...v.meta, sol: 'other' } }, 'password-1234')).rejects.toBeInstanceOf(WrongPassword)
    await expect(open({ ...v, kdf: { ...v.kdf, m: 8 } }, 'password-1234')).rejects.toThrow(/weakened protection/)
  })
})

describe('solana codec', () => {
  it('decodes a v0 message with a lookup table and resolves keys', () => {
    const k = () => b58.encode(ed25519.getPublicKey(ed25519.utils.randomSecretKey()))
    const legacy = compileMessage(k(), [ix.systemTransfer(k(), k(), 1n)], k())
    // hand-build a v0 message: prefix 0x80 + legacy body + 1 lookup (writable index 0, readonly 1)
    const table = k()
    const v0 = Uint8Array.from([0x80, ...legacy, 1, ...b58.decode(table), 1, 0, 1, 1])
    const m = decodeMessage(v0)
    expect(m.version).toBe(0)
    expect(m.lookups[0]).toEqual({ account: table, writable: [0], readonly: [1] })
    const a = k(), b = k()
    const r = resolveKeys(m, new Map([[table, [a, b]]]))
    expect(r.keys.slice(-2)).toEqual([a, b])
    expect(r.writable.slice(-2)).toEqual([true, false])
    const tx = serializeTransaction([new Uint8Array(64).fill(1)], v0)
    expect(parseTransaction(tx).message).toEqual(v0)
  })
})
