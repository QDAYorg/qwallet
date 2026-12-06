// A second phrase typed by the person (normalised, checked against BIP39), and every wallet's private keys in the
// forms other wallets import, checked against public test vectors of the public test phrase "abandon … about".
// Nothing here is a real secret: only that phrase, keys freshly generated for the run, and published test keys.
import { describe, expect, it } from 'vitest'
import { ed25519 } from '@noble/curves/ed25519.js'
import { secp256k1 } from '@noble/curves/secp256k1.js'
import { HDKey } from '@scure/bip32'
import { mnemonicToSeedSync } from '@scure/bip39'
import { NETWORK, TEST_NETWORK, WIF, p2wpkh } from '@scure/btc-signer'
import { deriveEd25519Path, keyPairFromSeed } from '@ton/crypto'
import {
  EXTERNAL_BASE,
  NO_PHRASE,
  b58,
  deriveKeys,
  entropyFromPhrase,
  entropyFromWords,
  exportPrivateKey,
  exportWalletKeys,
  hasKeys,
  importedKeys,
  keyAddress,
  newEntropy,
  normalizePhrase,
  parsePrivateKey,
  phraseOf,
  phraseProblem,
  phraseTypo,
  signRefusal,
  siteRefusal,
  toHex,
  watchKeys,
  wif,
  words,
  zecAddressFromKey,
  type ExportedKey
} from '../src/index'
import { stakeNetsOf } from '../src/stake/view'

const ABANDON = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
const seed = mnemonicToSeedSync(ABANDON, '')
const me = deriveKeys(entropyFromWords(ABANDON.split(' ')), 0)
const byNet = (list: ExportedKey[]) => Object.fromEntries(list.map((k) => [k.network, k.key]))
const hex = (h: string) => Uint8Array.from(h.match(/../g)!, (x) => parseInt(x, 16))

/*
 * Public vectors for "abandon … about" (BIP39 seed 5eb00bbd…e9e38e4, no passphrase):
 * V1 bitcoin/bips bip-0084.mediawiki, "Test vectors": m/84'/0'/0'/0/0 privkey KyZpNDKn…2DUc9d, address bc1qcr8te4…306fyu
 * V2 LedgerHQ/app-tron README, "Test seed": m/44'/195'/0'/0/0 private key b5a4cea2…5449a28, address TUEZSdKs…GWYdH
 * V3 ebellocchia/bip_utils tests/bip/bip44/test_bip44.py (as pinned in restore-drill.test.ts, re-read 15.11.2026):
 *    Ethereum chain_ext ex_priv (m/44'/60'/0'/0) and addresses[0] 0x9858EfFD…aEda94;
 *    Tron chain_ext ex_priv (m/44'/195'/0'/0) and addresses[0];
 *    Zcash wif_master Kx2nc8Ce…VpLf, chain_ext ex_priv (m/44'/133'/0'/0), addresses[0] t1XVXWCv…Ghz7F;
 *    Zcash testnet wif_master cNPn53CW…Ti2x, chain_ext ex_priv (m/44'/1'/0'/0), addresses[0] tmF1xjfh…PKzts
 * V4 ebellocchia/bip_utils tests/bip/bip84/test_bip84.py testnet: m/84'/1'/0'/0/0 address tb1q6rz28m…cpvkl
 * V5 KeystoneHQ/keystone3-firmware rust/apps/solana/src/address.rs: m/44'/501'/0'/0' address HAgk14Jp…Kpqk
 * No public vector was found for the Solana 64-byte export string of this phrase or for its TON key (Trust Wallet's
 * path m/44'/607'/0'): those two are regression pins, cross-checked with an independent SLIP-0010 (@ton/crypto).
 */
const V = {
  btcWif: 'KyZpNDKnfs94vbrwhJneDi77V6jF64PWPF8x5cdJb8ifgg2DUc9d',
  btcAddr: 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu',
  btcTestAddr: 'tb1q6rz28mcfaxtmd6v789l9rrlrusdprr9pqcpvkl',
  tronKey: 'b5a4cea271ff424d7c31dc12a3e43e401df7a40d7412a15750f3f0b6b5449a28',
  ethChain: 'xprvA1FnL2JMosgCs7rtN5tp3kM2SCDpuVtywg19QLuJDey9KbVS4zSLbELGDFdugxESvYxCU1wEJhDmMXvHKwmpCLd8QSoUJCHmVHCGvpFPxiw',
  ethAddr: '0x9858EfFD232B4033E47d90003D41EC34EcaEda94',
  tronChain: 'xprvA1uxeh2cfiMZ1oZU4Tgcro6HZbkHmRtktPvvkYH3SsksWj6nhKZnZA8QYjdXx8LzM6wuMTE3LcVoAiANjLSRwbh24GWxdztn6xvjBuctSrk',
  zecMasterWif: 'Kx2nc8CerNfcsutaet3rPwVtxQvXuQTYxw1mSsfFHsWExJ9xVpLf',
  zecChain: 'xprvA269EcSXgzEFzbssBzVH1jPRS4EkT9JhhcgXmbs6YcuCTk6REPSPuMGfqAea9CXzni5Xd22edwYpmCcUnxGjVvgGRRmDccfE8fB25HB9hjf',
  zecAddr: 't1XVXWCvpMgBvUaed4XDqWtgQgJSu1Ghz7F',
  zecTestMasterWif: 'cNPn53CWHSMt3MMr3HrymFzxaeDwZrZF2yAEZJ7knzAFD3GTTi2x',
  zecTestChain: 'tprv8hi9XJvkuKfu6oRGUsAnPAnQNUKcEjwrLbS2w2hTSPKrFj5YYS3Ax7UDDrZZHd4PSnPLW5whNxAXTW5bBrSNiSD1LUeg9n4j5sdGRJsZZwP',
  zecTestAddr: 'tmF1xjfhsSzhy55dmhorzTnKjtHhZmPKzts',
  solAddr: 'HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk'
}
// regression pins (see above)
const PIN = {
  sol: '27npWoNE4HfmLeQo1TyWcW7NEA28qnsnDK7kcttDQEWrCWnro83HMJ97rMmpvYYZRwDAvG4KRuB7hTBacvwD7bgi',
  ton: 'b477ef5ed17fb8a2b8faddd7a9835a227243a82c70b190c7af4896155aa7df9f',
  btcTestWif: 'cTGhosGriPpuGA586jemcuH9pE9spwUmneMBmYYzrQEbY92DJrbo',
  zecWif: 'KzEVy5oaBPhVPxH43bUg1g1zTv5Jitvc9nZesqqqc18Edi4bHQbu',
  zecTestWif: 'cV6NTLu255SZ5iCNkVHezNGDH5qv6CanJpgBPqYgJU13NNKJhRs1'
}
const TESTNET_VERSIONS = { private: 0x04358394, public: 0x043587cf }

describe('a typed phrase: normalising', () => {
  it('spaces, tabs, line breaks, commas, capitals and printed numbers are tidied away', () => {
    const typed = `  Abandon ABANDON\tabandon\n\nabandon, abandon;  abandon\r\nabandon abandon abandon abandon abandon About \n`
    expect(normalizePhrase(typed).join(' ')).toBe(ABANDON)
    const numbered = ABANDON.split(' ').map((w, i) => (i % 2 ? `${i + 1}) ${w}` : `${i + 1}.${w}`)).join('\n')
    expect(normalizePhrase(numbered).join(' ')).toBe(ABANDON)
    expect(normalizePhrase('')).toEqual([])
    expect(toHex(entropyFromPhrase(typed))).toBe(toHex(entropyFromWords(ABANDON.split(' '))))
  })

  it('a fresh 24-word phrase goes through unchanged', () => {
    const e = newEntropy()
    const list = words(e)
    expect(list).toHaveLength(24)
    expect(toHex(entropyFromPhrase(list.join('\n').toUpperCase()))).toBe(toHex(e))
  })
})

describe('a typed phrase: what is wrong, in plain words', () => {
  const w = ABANDON.split(' ')
  it('accepts 12 and 24 valid words', () => {
    expect(phraseProblem(w)).toBeNull()
    expect(phraseProblem(words(newEntropy()))).toBeNull()
    expect(phraseProblem(words(crypto.getRandomValues(new Uint8Array(16))))).toBeNull()
  })
  it('nothing typed', () => expect(phraseProblem([])).toMatch(/12 or 24 words/))
  it('a word not on the BIP39 list: its number, never the word itself (errors can reach logs)', () => {
    const t = [...w.slice(0, 2), 'abandn', ...w.slice(3)]
    expect(phraseProblem(t)).toBe('Word 3 is not in the BIP39 list: check its spelling')
    expect(phraseProblem(['qqqq', ...w.slice(1, 11), 'xxxx'])).toBe('Word 1 is not in the BIP39 list: check its spelling. Other words not in the list: 1')
    expect(phraseProblem(t)).not.toContain('abandn')
    expect(() => entropyFromPhrase(t.join(' '))).toThrow(/^Word 3 /)
  })
  it('the screen alone gets the guess for a typo', () => {
    expect(phraseTypo([...w.slice(0, 2), 'abandn', ...w.slice(3)])).toEqual({ n: 3, word: 'abandn', guess: 'abandon' }) // same first four letters
    expect(phraseTypo([...w.slice(0, 11), 'abuot'])).toMatchObject({ n: 12, guess: 'about' }) // swapped letters
    expect(phraseTypo([...w.slice(0, 11), 'abot'])).toMatchObject({ n: 12, guess: 'about' }) // a letter dropped
    expect(phraseTypo([...w.slice(0, 11), 'abouts'])).toMatchObject({ guess: 'about' }) // a letter added
    expect(phraseTypo([...w.slice(0, 11), 'zzz'])).toEqual({ n: 12, word: 'zzz', guess: undefined })
    expect(phraseTypo(w)).toBeNull()
  })
  it('Cyrillic letters: switch the keyboard', () => expect(phraseProblem([...w.slice(0, 11), 'аbout'])).toMatch(/Latin letters/))
  it('wrong number of words', () => {
    expect(phraseProblem(w.slice(0, 11))).toBe('The phrase needs 12 or 24 words, this one has 11')
    expect(phraseProblem([...w, 'abandon'])).toBe('The phrase needs 12 or 24 words, this one has 13')
  })
  it('valid words that fail the checksum', () => {
    expect(phraseProblem(Array(12).fill('abandon'))).toMatch(/does not check out/)
    expect(() => entropyFromPhrase(Array(12).fill('abandon').join(' '))).toThrow(/does not check out/)
  })
})

describe('key export: formats against public vectors of "abandon … about"', () => {
  const main = byNet(exportWalletKeys(me, false))
  const test = byNet(exportWalletKeys(me, true))

  it('a phrase wallet has a key in every network, in a fixed order', () => {
    expect(exportWalletKeys(me, false).map((k) => k.network)).toEqual(['solana', 'evm', 'bitcoin', 'tron', 'ton', 'zcash'])
    expect(exportWalletKeys(me, true).filter((k) => k.testnet).map((k) => k.network)).toEqual(['bitcoin', 'zcash'])
  })

  it('EVM: 0x hex (MetaMask), the child 0 of the published m/44\'/60\'/0\'/0 key (V3)', () => {
    const k = HDKey.fromExtendedKey(V.ethChain).deriveChild(0).privateKey!
    expect(main.evm).toBe('0x' + toHex(k))
    expect(main.evm).toBe('0x1ab42cc412b618bdea3a599e3c9bae199ebf030895b039e9db1e30dafb12b727')
    expect(keyAddress('evm', hex(main.evm.slice(2)))).toBe(V.ethAddr)
    expect(parsePrivateKey(main.evm)).toMatchObject({ network: 'evm', address: V.ethAddr })
  })

  it('Tron: hex without 0x (TronLink), as the Ledger README gives it (V2, V3)', () => {
    expect(main.tron).toBe(V.tronKey)
    expect(main.tron).toBe(toHex(HDKey.fromExtendedKey(V.tronChain).deriveChild(0).privateKey!))
    expect(main.tron).not.toMatch(/^0x/)
  })

  it('Bitcoin: WIF of the BIP84 key, as the BIP84 spec gives it (V1); testnet WIF for the testnet key (V4)', () => {
    expect(main.bitcoin).toBe(V.btcWif)
    expect(p2wpkh(secp256k1.getPublicKey(WIF(NETWORK).decode(main.bitcoin), true)).address).toBe(V.btcAddr)
    // testnet: version 0xEF (c…), and the key of m/84'/1'/0'/0/0, whose address is the published one
    expect(test.bitcoin).toBe(PIN.btcTestWif)
    expect(test.bitcoin[0]).toBe('c')
    expect(p2wpkh(secp256k1.getPublicKey(WIF(TEST_NETWORK).decode(test.bitcoin), true), TEST_NETWORK).address).toBe(V.btcTestAddr)
    expect(() => WIF(NETWORK).decode(test.bitcoin)).toThrow()
  })

  it('Zcash: WIF with the version bytes Zcash uses (V3 wif_master), of the transparent t1 / tm key (V3)', () => {
    // the same encoder on the master key gives bip_utils' Zcash WIFs: 0x80 on mainnet, 0xEF on testnet
    const master = HDKey.fromMasterSeed(seed).privateKey!
    expect(wif(master, false)).toBe(V.zecMasterWif)
    expect(wif(master, true)).toBe(V.zecTestMasterWif)
    const k = HDKey.fromExtendedKey(V.zecChain).deriveChild(0).privateKey!
    expect(main.zcash).toBe(wif(k, false))
    expect(main.zcash).toBe(PIN.zecWif)
    expect(zecAddressFromKey(WIF(NETWORK).decode(main.zcash), false)).toBe(V.zecAddr)
    const kt = HDKey.fromExtendedKey(V.zecTestChain, TESTNET_VERSIONS).deriveChild(0).privateKey!
    expect(test.zcash).toBe(wif(kt, true))
    expect(test.zcash).toBe(PIN.zecTestWif)
    expect(zecAddressFromKey(WIF(TEST_NETWORK).decode(test.zcash), true)).toBe(V.zecTestAddr)
  })

  it('Solana: base58 of 64 bytes, the secret then the public key of the published address (V5), as Phantom exports it', async () => {
    const full = b58.decode(main.solana)
    expect(full).toHaveLength(64)
    expect(b58.encode(full.slice(32))).toBe(V.solAddr)
    expect(b58.encode(ed25519.getPublicKey(full.slice(0, 32)))).toBe(V.solAddr)
    // an independent SLIP-0010 (@ton/crypto) on m/44'/501'/0'/0' gives the same secret
    expect(toHex(full.slice(0, 32))).toBe((await deriveEd25519Path(Buffer.from(seed), [44, 501, 0, 0])).toString('hex'))
    expect(parsePrivateKey(main.solana)).toMatchObject({ network: 'solana', address: V.solAddr })
    expect(main.solana).toBe(PIN.sol)
  })

  it('TON: the 32-byte private key in hex, the one @ton/crypto derives on m/44\'/607\'/0\'', async () => {
    const kp = keyPairFromSeed(await deriveEd25519Path(Buffer.from(seed), [44, 607, 0]))
    expect(main.ton).toBe(kp.secretKey.subarray(0, 32).toString('hex'))
    expect(toHex(ed25519.getPublicKey(hex(main.ton)))).toBe(kp.publicKey.toString('hex'))
    expect(main.ton).toBe(PIN.ton)
  })

  it('wif refuses anything but 32 bytes', () => {
    expect(() => wif(new Uint8Array(31), false)).toThrow()
    expect(() => wif(new Uint8Array(0), true)).toThrow()
  })
})

describe('key export: imported keys and watched addresses', () => {
  // freshly generated throwaway keys
  const evmKey = secp256k1.utils.randomSecretKey()
  const solKey = ed25519.utils.randomSecretKey()
  it('an imported EVM key gives exactly that key, nothing else', () => {
    expect(exportWalletKeys(importedKeys('evm', evmKey, EXTERNAL_BASE), false)).toEqual([{ network: 'evm', key: exportPrivateKey('evm', evmKey) }])
    expect(exportWalletKeys(importedKeys('evm', evmKey, EXTERNAL_BASE), true)).toEqual([{ network: 'evm', key: '0x' + toHex(evmKey) }])
  })
  it('an imported Solana key gives exactly that key, in the form it was imported from', () => {
    const out = exportWalletKeys(importedKeys('solana', solKey, EXTERNAL_BASE), false)
    expect(out).toEqual([{ network: 'solana', key: exportPrivateKey('solana', solKey) }])
    expect(parsePrivateKey(out[0].key).address).toBe(keyAddress('solana', solKey))
  })
  it('a watched address has no keys', () => {
    expect(exportWalletKeys(watchKeys('evm', V.ethAddr, EXTERNAL_BASE), false)).toEqual([])
    expect(exportWalletKeys(watchKeys('bitcoin', V.btcAddr, EXTERNAL_BASE), false)).toEqual([])
  })
})

describe('which phrase a wallet has', () => {
  const added = { kind: 'seed' as const, phrase: { id: V.solAddr, account: 2 } }
  it('a wallet on the main phrase, and one on a phrase added later', () => {
    expect(phraseOf({})).toBe('main')
    expect(phraseOf({ kind: 'seed' })).toBe('main')
    expect(phraseOf(added)).toBe('imported')
  })
  it('an imported key has no phrase, and says so', () => {
    expect(phraseOf({ kind: 'imported', network: 'evm' })).toBeNull()
    expect(NO_PHRASE).toBe('An imported key has no recovery phrase')
    expect(hasKeys({ kind: 'imported', network: 'evm' })).toBe(true)
  })
  it('a watched address has neither phrase nor keys', () => {
    expect(phraseOf({ kind: 'watch', network: 'evm' })).toBeNull()
    expect(hasKeys({ kind: 'watch', network: 'evm' })).toBe(false)
  })
  it('a wallet on an added phrase signs everywhere a wallet on the main phrase does', () => {
    for (const c of ['solana', 'evm', 'bitcoin', 'tron', 'ton', 'zcash']) expect(signRefusal(added, c)).toBeNull()
    expect(siteRefusal(added, 'solana')).toBeNull()
    expect(siteRefusal(added, 'evm')).toBeNull()
    const nets = stakeNetsOf({ ...added, sol: me.sol.address, evm: me.evm.address, tron: me.extra.tron.address, ton: me.extra.ton.main })
    expect(nets.length).toBeGreaterThanOrEqual(4)
    expect(nets.every((n) => n.canSign)).toBe(true)
  })
})
