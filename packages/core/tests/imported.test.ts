// Imported private keys and watched addresses: parsing, the vault round-trip, and refusal to sign without a key.
import { describe, expect, it } from 'vitest'
import { ed25519 } from '@noble/curves/ed25519.js'
import {
  EXTERNAL_BASE,
  WATCH_ONLY,
  b58,
  decodeKeyring,
  decodeStoredKeys,
  encodeKeyring,
  encodeStoredKeys,
  entropyFromWords,
  exportPrivateKey,
  extraSend,
  importedKeys,
  isSeedIndex,
  keyAddress,
  newEntropy,
  nextExternalIndex,
  nextSeedIndex,
  open,
  openKeyring,
  parsePrivateKey,
  parseWatchAddress,
  seal,
  sealKeyring,
  signEvmMessage,
  signRefusal,
  siteRefusal,
  solSign,
  toHex,
  watchKeys,
  words,
  WrongPassword,
  type ExtraPrepared
} from '../src/index'

// Test vectors only: well-known throwaway keys, never funded wallets.
// anvil / Hardhat account 0: the key of "test test … junk" (public test key of every EVM dev chain)
const EVM_KEY = 'ac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80'
const EVM_ADDR = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266'
// RFC 8032 ed25519 test vector 1: secret key and its public key
const SOL_SEED = '9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60'
const SOL_PUB = 'd75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a'
const hexBytes = (h: string) => Uint8Array.from(h.match(/../g)!, (x) => parseInt(x, 16))
const solFull = () => {
  const b = new Uint8Array(64)
  b.set(hexBytes(SOL_SEED))
  b.set(hexBytes(SOL_PUB), 32)
  return b
}
const SOL_ADDR = b58.encode(hexBytes(SOL_PUB))
const ABANDON = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'.split(' ')

describe('private key parsing', () => {
  it('EVM hex with and without 0x gives the known address', () => {
    for (const s of [EVM_KEY, '0x' + EVM_KEY, '  0x' + EVM_KEY.toUpperCase() + '\n', `"${EVM_KEY}"`]) {
      const k = parsePrivateKey(s)
      expect(k.network).toBe('evm')
      expect(k.address).toBe(EVM_ADDR)
      expect(toHex(k.key)).toBe(EVM_KEY)
    }
  })

  it('Solana base58 (Phantom export) and JSON array (CLI keypair) give the same key', () => {
    const base58 = b58.encode(solFull())
    const json = JSON.stringify(Array.from(solFull()))
    const a = parsePrivateKey(base58)
    const b = parsePrivateKey(json)
    const c = parsePrivateKey(JSON.stringify(Array.from(solFull()), null, 2)) // pretty-printed file
    for (const k of [a, b, c]) {
      expect(k.network).toBe('solana')
      expect(k.address).toBe(SOL_ADDR)
      expect(toHex(k.key)).toBe(SOL_SEED)
    }
    expect(b58.encode(ed25519.getPublicKey(a.key))).toBe(SOL_ADDR)
  })

  it('refuses wrong lengths', () => {
    expect(() => parsePrivateKey('0x' + EVM_KEY.slice(2))).toThrow(/64 characters.*62/)
    expect(() => parsePrivateKey('0x' + EVM_KEY + 'ab')).toThrow(/66/)
    expect(() => parsePrivateKey(JSON.stringify(Array.from(solFull()).slice(0, 63)))).toThrow(/64 numbers, this one has 63/)
    expect(() => parsePrivateKey(JSON.stringify([...Array.from(solFull()), 1]))).toThrow(/65/)
    expect(() => parsePrivateKey(b58.encode(solFull().slice(0, 48)))).toThrow(/64 bytes, this one is 48/)
    expect(() => parsePrivateKey('[1, 2, 300]')).toThrow(/from 0 to 255/)
    expect(() => parsePrivateKey('')).toThrow()
  })

  it('refuses a key whose public half does not match (a broken copy), and out-of-range EVM keys', () => {
    const bad = solFull()
    bad[63] ^= 1
    expect(() => parsePrivateKey(b58.encode(bad))).toThrow(/does not match/)
    expect(() => parsePrivateKey(JSON.stringify(Array.from(bad)))).toThrow(/does not match/)
    const swapped = solFull()
    swapped[0] ^= 0x80 // a typo in the secret half
    expect(() => parsePrivateKey(b58.encode(swapped))).toThrow(/does not match/)
    expect(() => parsePrivateKey('0x' + '0'.repeat(64))).toThrow(/out of range/)
    expect(() => parsePrivateKey('0x' + 'f'.repeat(64))).toThrow(/out of range/) // above the curve order
  })

  it('tells an address from a key', () => {
    expect(() => parsePrivateKey(SOL_ADDR)).toThrow(/Solana address/)
    expect(() => parsePrivateKey(EVM_ADDR)).toThrow(/EVM address/)
    expect(() => parsePrivateKey('hello world')).toThrow(/does not look like a key/)
  })

  it('exports keys in the form other wallets import', () => {
    const k = parsePrivateKey(b58.encode(solFull()))
    expect(exportPrivateKey('solana', k.key)).toBe(b58.encode(solFull()))
    expect(exportPrivateKey('evm', hexBytes(EVM_KEY))).toBe('0x' + EVM_KEY)
    expect(keyAddress('evm', hexBytes(EVM_KEY))).toBe(EVM_ADDR)
  })
})

describe('vault with imported keys', () => {
  it('round-trips the phrase and the keys; open() still gives the phrase alone', async () => {
    const entropy = entropyFromWords(ABANDON)
    const keys = [
      { index: EXTERNAL_BASE, network: 'evm' as const, key: hexBytes(EVM_KEY) },
      { index: EXTERNAL_BASE + 2, network: 'solana' as const, key: hexBytes(SOL_SEED) }
    ]
    const meta = { sol: 'x', evm: '0x', createdAt: '2026-11-13T00:00:00Z', imported: true }
    const v = await sealKeyring(entropy, keys, 'correct horse', meta)
    const kr = await openKeyring(v, 'correct horse')
    expect(words(kr.entropy)).toEqual(ABANDON)
    expect(kr.keys.map((k) => [k.index, k.network, toHex(k.key)])).toEqual([
      [EXTERNAL_BASE, 'evm', EVM_KEY],
      [EXTERNAL_BASE + 2, 'solana', SOL_SEED]
    ])
    // everything that only needs the phrase (unlock, reveal, password checks) keeps working
    expect(words(await open(v, 'correct horse'))).toEqual(ABANDON)
    await expect(open(v, 'wrong password')).rejects.toBeInstanceOf(WrongPassword)
    await expect(openKeyring(v, 'wrong password')).rejects.toBeInstanceOf(WrongPassword)
    // the keys are bound to the header like the phrase is
    await expect(openKeyring({ ...v, meta: { ...meta, sol: 'y' } }, 'correct horse')).rejects.toBeInstanceOf(WrongPassword)
  })

  it('a vault made before imported keys opens unchanged, and no keys seals the same plain form', async () => {
    const e = newEntropy()
    const meta = { sol: 'x', evm: '0x', createdAt: '', imported: false }
    const old = await seal(e, 'password1', meta)
    const kr = await openKeyring(old, 'password1')
    expect(toHex(kr.entropy)).toBe(toHex(e))
    expect(kr.keys).toEqual([])
    const again = await sealKeyring(e, [], 'password1', meta)
    expect(toHex(await open(again, 'password1'))).toBe(toHex(e))
    expect(encodeKeyring(e, [])).toEqual(e)
  })

  it('the payload format never collides with a bare phrase and rejects damage', () => {
    for (const len of [16, 32]) {
      for (let n = 0; n < 6; n++) {
        const raw = encodeKeyring(new Uint8Array(len).fill(7), Array.from({ length: n }, (_, i) => ({ index: EXTERNAL_BASE + i, network: 'evm' as const, key: new Uint8Array(32).fill(i + 1) })))
        expect(n === 0 || (raw.length !== 16 && raw.length !== 32)).toBe(true)
        expect(decodeKeyring(raw).keys.length).toBe(n)
      }
    }
    const raw = encodeKeyring(new Uint8Array(16), [{ index: EXTERNAL_BASE, network: 'solana', key: new Uint8Array(32) }])
    expect(() => decodeKeyring(raw.slice(0, -1))).toThrow()
    const badNet = Uint8Array.from(raw)
    badNet[19] = 9
    expect(() => decodeKeyring(badNet)).toThrow()
    // session copy of the keys alone
    const list = [{ index: EXTERNAL_BASE + 5, network: 'evm' as const, key: hexBytes(EVM_KEY) }]
    expect(decodeStoredKeys(encodeStoredKeys(list)).map((k) => toHex(k.key))).toEqual([EVM_KEY])
    expect(decodeStoredKeys(encodeStoredKeys([]))).toEqual([])
  })

  it('wallet numbers: imported and watched wallets never take a number on the phrase', () => {
    expect(nextExternalIndex([0, 1, 2])).toBe(EXTERNAL_BASE)
    expect(nextExternalIndex([0, EXTERNAL_BASE, EXTERNAL_BASE + 3])).toBe(EXTERNAL_BASE + 4)
    expect(nextSeedIndex([0, 1, EXTERNAL_BASE, EXTERNAL_BASE + 1])).toBe(2)
    expect(nextSeedIndex([])).toBe(0)
    expect(isSeedIndex(5)).toBe(true)
    expect(isSeedIndex(EXTERNAL_BASE)).toBe(false)
  })
})

describe('imported and watched wallets cannot sign elsewhere', () => {
  it('an imported EVM key has only the EVM address and refuses Solana', () => {
    const k = importedKeys('evm', hexBytes(EVM_KEY), EXTERNAL_BASE)
    expect(k.evm.address).toBe(EVM_ADDR)
    expect(k.sol.address).toBe('')
    expect(() => solSign(new Uint8Array(4), k.sol.key)).toThrow()
    expect(signRefusal({ kind: 'imported', network: 'evm' }, 'evm')).toBeNull()
    expect(signRefusal({ kind: 'imported', network: 'evm' }, 'solana')).toMatch(/signs only on EVM/)
    expect(siteRefusal({ kind: 'imported', network: 'evm' }, 'solana')).toMatch(/works only on EVM/)
    expect(siteRefusal({ kind: 'imported', network: 'evm' }, 'evm')).toBeNull()
  })

  it('an imported Solana key signs Solana and nothing else', async () => {
    const k = importedKeys('solana', hexBytes(SOL_SEED), EXTERNAL_BASE)
    expect(k.sol.address).toBe(SOL_ADDR)
    const msg = new Uint8Array([1, 2, 3])
    expect(ed25519.verify(solSign(msg, k.sol.key), msg, k.sol.pub)).toBe(true)
    await expect(signEvmMessage(k.evm.key, 'hello')).rejects.toThrow()
  })

  it('watch-only: addresses where the code looks for them, every signer refuses, the guard explains', async () => {
    const w = watchKeys('solana', SOL_ADDR, EXTERNAL_BASE)
    expect(w.sol.address).toBe(SOL_ADDR)
    expect(() => solSign(new Uint8Array(4), w.sol.key)).toThrow()
    const e = watchKeys('evm', EVM_ADDR, EXTERNAL_BASE + 1)
    expect(e.evm.address).toBe(EVM_ADDR)
    await expect(signEvmMessage(e.evm.key, 'hello')).rejects.toThrow()
    const t = watchKeys('tron', 'TUEZSdKsoDHQMeZwihtdoBiN46zxhGWYdH', EXTERNAL_BASE + 2)
    const p = { chain: 'tron', net: { testnet: true }, from: t.extra.tron.address, to: t.extra.tron.address, assetId: 'TRX', amount: 1n, fee: 0n, notes: [], raw: { expiration: 0, rawDataHex: '00', txID: '00' } } as unknown as ExtraPrepared
    await expect(extraSend(t.extra, p)).rejects.toThrow()
    for (const chain of ['solana', 'evm', 'bitcoin', 'tron', 'ton', 'zcash']) expect(signRefusal({ kind: 'watch', network: 'solana' }, chain)).toBe(WATCH_ONLY)
    expect(siteRefusal({ kind: 'watch', network: 'evm' }, 'evm')).toMatch(/watch-only/)
    expect(signRefusal(undefined, 'solana')).toBeNull()
    expect(signRefusal({ kind: 'seed' }, 'tron')).toBeNull()
  })

  it('recognises watched addresses by network and refuses keys and junk', () => {
    expect(parseWatchAddress(SOL_ADDR)).toEqual({ network: 'solana', address: SOL_ADDR })
    expect(parseWatchAddress(EVM_ADDR.toLowerCase())).toEqual({ network: 'evm', address: EVM_ADDR })
    const typo = EVM_ADDR.slice(0, -1) + (EVM_ADDR.endsWith('6') ? '7' : '6')
    expect(() => parseWatchAddress(typo.replace('f39F', 'F39f'))).toThrow(/checksum/)
    // addresses of the phrase "abandon … about" (test vectors in accounts.test.ts)
    expect(parseWatchAddress('bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu').network).toBe('bitcoin')
    expect(parseWatchAddress('TUEZSdKsoDHQMeZwihtdoBiN46zxhGWYdH').network).toBe('tron')
    expect(parseWatchAddress('UQAzWZa6nM5mJev91wGc7VCSfBoIsYRqKJpV78N8Add9-RKY').network).toBe('ton')
    expect(parseWatchAddress('t1VmmGiyjVNeCjxDZzg7vZmd99WyzVby9yC').network).toBe('zcash')
    expect(() => parseWatchAddress(b58.encode(solFull()))).toThrow(/private key/)
    expect(() => parseWatchAddress('not an address')).toThrow(/Unknown address/)
    const btc = watchKeys('bitcoin', 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu', EXTERNAL_BASE)
    expect(btc.extra.btcMain.address).toBe('bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu')
    expect(btc.extra.btcTest.address).toBe('') // a mainnet address is not watched in test mode
  })
})
