// Restore drill: a phrase written on paper must give the same addresses, wallets 1-3 (account 0-2), on every
// network, today and after any refactor, and the same as other wallets give for it. Expected values come from
// public test-vector files (pinned commits below), never from chain lookups. Where no public vector exists the
// value is a regression pin, cross-checked here by a second, independent derivation.
import { mnemonicToSeedSync } from '@scure/bip39'
import { HDKey } from '@scure/bip32'
import { secp256k1 } from '@noble/curves/secp256k1.js'
import { deriveEd25519Path, keyPairFromSeed } from '@ton/crypto'
import { describe, expect, it } from 'vitest'
import { deriveKeys, deriveKeysFromSeed, entropyFromWords, extraAddress, open, seal, seedFromEntropy, toHex, tonAddressFromPub, tronAddressFromPublicKey, words } from '../../src/index'
import { ABANDON, TEST_JUNK } from './helpers/phrases'

const ALL = 'all all all all all all all all all all all all' // Trezor's default test seed (trezor-firmware tests/conftest.py)
const SUGAR = 'sugar interest animal afford dog imitate relief lizard width strategy embark midnight' // MetaMask Solana snap tests
const PILL = 'pill tomorrow foster begin walnut borrow virtual kick shift mutual shoe scatter' // micro-key-producer slip10 fixture

/*
 * Sources (pinned commits):
 * S1  ebellocchia/bip_utils 286f03d tests/bip/bip44/test_bip44.py (ETH L779-781, TRX L1946); seed of abandon…about per readme/bip44.md L157-160
 * S2  ebellocchia/bip_utils 286f03d tests/bip/bip84/test_bip84.py L121 (testnet)
 * S3  bitcoin/bips b34d9f7 bip-0084.mediawiki L69-80
 * S4  BlueWallet/BlueWallet 9b6ff0b tests/unit/hd-segwit-bech32-wallet.test.js L187-202 (m/84'/0'/1'); the account zpub also in
 *     trustwallet/wallet-core 7a21615 tests/interface/TWHDWalletTests.cpp L386
 * S6  MetaMask/snap-solana-wallet 2918352 packages/snap/src/core/utils/deriveSolanaKeypair.test.ts L39-41
 * S8  paulmillr/micro-key-producer 3a7a8a2 test/slip10/bip39.fixture.mjs L66-76 (path m/44'/501'/${i}'/0')
 * S9  trezor/trezor-firmware 1c0fb62 common/tests/fixtures/solana/get_address.json
 * S10 trezor/trezor-firmware 1c0fb62 common/tests/fixtures/tron/get_address.json (accounts 0, 1, 2)
 * S11 trezor/trezor-firmware 1c0fb62 common/tests/fixtures/ethereum/getaddress.json
 * S12 foundry-rs/foundry be7b066 crates/cast/tests/cli/wallet_keys.rs L22-34
 * S15 KeystoneHQ/keystone3-firmware 08150fa rust/apps/solana/src/address.rs L66-92 (abandon seed inferred from the suite)
 * S16 trezor/trezor-firmware 1c0fb62 tests/device_tests/bitcoin/test_getaddress_segwit_native.py L26-43
 * S17 trezor/trezor-firmware 1c0fb62 tests/device_tests/bitcoin/test_signtx_external.py L813-814 (comment "84'/1'/1'/0/0")
 */
type Net = 'sol' | 'evm' | 'btc' | 'btcTest' | 'tron' | 'ton'
interface Vector {
  phrase: string
  account: number
  net: Net
  address: string
  source: string
}
const V: Vector[] = [
  // abandon…about
  { phrase: ABANDON, account: 0, net: 'evm', address: '0x9858EfFD232B4033E47d90003D41EC34EcaEda94', source: 'S1' },
  { phrase: ABANDON, account: 1, net: 'evm', address: '0x6Fac4D18c912343BF86fa7049364Dd4E424Ab9C0', source: 'S1' },
  { phrase: ABANDON, account: 2, net: 'evm', address: '0xb6716976A3ebe8D39aCEB04372f22Ff8e6802D7A', source: 'S1' },
  { phrase: ABANDON, account: 0, net: 'btc', address: 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu', source: 'S3 (BIP84 spec)' },
  { phrase: ABANDON, account: 1, net: 'btc', address: 'bc1qku0qh0mc00y8tk0n65x2tqw4trlspak0fnjmfz', source: 'S4' },
  { phrase: ABANDON, account: 0, net: 'btcTest', address: 'tb1q6rz28mcfaxtmd6v789l9rrlrusdprr9pqcpvkl', source: 'S2' },
  { phrase: ABANDON, account: 0, net: 'tron', address: 'TUEZSdKsoDHQMeZwihtdoBiN46zxhGWYdH', source: 'S1, LedgerHQ/app-tron README' },
  { phrase: ABANDON, account: 0, net: 'sol', address: 'HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk', source: 'S15 (seed inferred)' },
  { phrase: ABANDON, account: 1, net: 'sol', address: 'Hh8QwFUA6MtVu1qAoq12ucvFHNwCcVTV7hpWjeY1Hztb', source: 'S15 (seed inferred)' },
  { phrase: ABANDON, account: 2, net: 'sol', address: '7WktogJEd2wQ9eH2oWusmcoFTgeYi6rS632UviTBJ2jm', source: 'S15 (seed inferred)' },
  // Trezor "all ×12"
  { phrase: ALL, account: 0, net: 'sol', address: '14CCvQzQzHCVgZM3j9soPnXuJXh1RmCfwLVUcdfbZVBS', source: 'S9' },
  { phrase: ALL, account: 0, net: 'evm', address: '0x73d0385F4d8E00C5e6504C6030F47BF6212736A8', source: 'S11' },
  { phrase: ALL, account: 0, net: 'btc', address: 'bc1qannfxke2tfd4l7vhepehpvt05y83v3qsf6nfkk', source: 'S16' },
  { phrase: ALL, account: 0, net: 'btcTest', address: 'tb1qkvwu9g3k2pdxewfqr7syz89r3gj557l3uuf9r9', source: 'S16' },
  { phrase: ALL, account: 1, net: 'btcTest', address: 'tb1q7r9yvcdgcl6wmtta58yxf29a8kc96jkyxl7y88', source: 'S17' },
  { phrase: ALL, account: 0, net: 'tron', address: 'TY72iA3SBtrds3QLYsS7LwYfkzXwAXCRWT', source: 'S10' },
  { phrase: ALL, account: 1, net: 'tron', address: 'TNPgkSKfz2xS39fcyfrouz7QPbkkJaDLYv', source: 'S10' },
  { phrase: ALL, account: 2, net: 'tron', address: 'TUKx4Z56RMrYWzAu1qoiDSHQTNiSgYHYyF', source: 'S10' },
  // Solana wallets 1-3 as Phantom / MetaMask count them
  { phrase: SUGAR, account: 0, net: 'sol', address: 'BLw3RweJmfbTapJRgnPRvd962YDjFYAnVGd1p5hmZ5tP', source: 'S6' },
  { phrase: SUGAR, account: 1, net: 'sol', address: 'FvS1p2dQnhWNrHyuVpJRU5mkYRkSTrubXHs4XrAn3PGo', source: 'S6' },
  { phrase: SUGAR, account: 2, net: 'sol', address: '27h6cm6S9ag5y4ASi1a1vbTSKEsQMjEdfvZ6atPjmbuD', source: 'S6' },
  { phrase: PILL, account: 0, net: 'sol', address: '5F86TNSTre3CYwZd1wELsGQGhqG2HkN3d8zxhbyBSnzm', source: 'S8' },
  { phrase: PILL, account: 1, net: 'sol', address: 'AWjbG5SH5VEay5ksZbGHHgJhYRhM1rsN5Z538cfFvs4a', source: 'S8' },
  { phrase: PILL, account: 2, net: 'sol', address: 'TdFkuCzMB6ikLWbhxXkHT8ZZFdqD7LrD5QbuRYQCp18', source: 'S8' },
  // Hardhat / anvil accounts 0-2
  { phrase: TEST_JUNK, account: 0, net: 'evm', address: '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266', source: 'S12' },
  { phrase: TEST_JUNK, account: 1, net: 'evm', address: '0x70997970C51812dc3A010C7d01b50e0d17dc79C8', source: 'S12' },
  { phrase: TEST_JUNK, account: 2, net: 'evm', address: '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC', source: 'S12' }
]

/*
 * Regression pins: no public vector was found for these (TON v4R2 Trust-Wallet-style for any phrase; BIP84 accounts 2
 * and testnet 1-2, Tron accounts 1-2 of abandon…about). Values computed by this code on 2026-11-13 and cross-checked
 * below with an independent derivation. A change here means restored wallets would show different addresses.
 */
const PINS: Record<number, Record<Net, string>> = {
  0: { sol: '', evm: '', btc: '', btcTest: '', tron: '', ton: 'UQAzWZa6nM5mJev91wGc7VCSfBoIsYRqKJpV78N8Add9-RKY' },
  1: { sol: '', evm: '', btc: '', btcTest: 'tb1qp7shgcwx3mpzgxjvff0d77vuhchcldzfy60x6s', tron: 'TLrpNTBuCpGMrB9TyVwgEhNVRhtWEQPHh4', ton: 'UQDVJucJT96vGh_bYm3e5uzenasiTOwA9orUHQiyhNsKmBrP' },
  2: { sol: '', evm: '', btc: 'bc1qkljqd65ax6mdpyzm9c2r8scg8euymkfqauukae', btcTest: 'tb1qzva4erlxzvafm2n3fa64ffg5j6t6ttxvct6kvp', tron: 'TZJ9qkoxUB1SGdbtChgAjUphBmkJwAeBaW', ton: 'UQBD2j3nVKonc1Fggvmt6W5zgXadnmTl43spUT4BKeTcS4Cx' }
}

const keysCache = new Map<string, ReturnType<typeof deriveKeys>>()
const keys = (phrase: string, account: number) => {
  const id = phrase + account
  if (!keysCache.has(id)) keysCache.set(id, deriveKeys(entropyFromWords(phrase.split(' ')), account))
  return keysCache.get(id)!
}
function address(phrase: string, account: number, net: Net): string {
  const k = keys(phrase, account)
  if (net === 'sol') return k.sol.address
  if (net === 'evm') return k.evm.address
  if (net === 'btc') return extraAddress(k.extra, 'bitcoin', false)
  if (net === 'btcTest') return extraAddress(k.extra, 'bitcoin', true)
  if (net === 'tron') return k.extra.tron.address
  return k.extra.ton.main
}

describe('restore drill: same phrase, same addresses, as other wallets derive them', () => {
  it.each(V.map((v) => [`${v.phrase.split(' ')[0]}… wallet ${v.account + 1} ${v.net} (${v.source})`, v] as const))('%s', (_n, v) => {
    expect(address(v.phrase, v.account, v.net)).toBe(v.address)
  })

  it('wallets 1-3 of abandon…about without a public vector match the regression pins', () => {
    for (const [acc, nets] of Object.entries(PINS)) for (const [net, a] of Object.entries(nets)) if (a) expect(address(ABANDON, Number(acc), net as Net), `wallet ${Number(acc) + 1} ${net}`).toBe(a)
  })

  it('the pinned values agree with an independent derivation (path strings written out, other libraries for TON)', async () => {
    const seed = mnemonicToSeedSync(ABANDON, '')
    for (const n of [0, 1, 2]) {
      const k = keys(ABANDON, n)
      // TON: @ton/crypto's own SLIP-0010 on m/44'/607'/n' gives the same key
      const tk = keyPairFromSeed(await deriveEd25519Path(Buffer.from(seed), [44, 607, n]))
      expect(toHex(k.extra.ton.pub)).toBe(tk.publicKey.toString('hex'))
      expect(k.extra.ton.main).toBe(tonAddressFromPub(Uint8Array.from(tk.publicKey), false))
      // Tron: account n is m/44'/195'/n'/0/0 (TronLink, Ledger), not address index n
      const tron = HDKey.fromMasterSeed(seed).derive(`m/44'/195'/${n}'/0/0`)
      expect(k.extra.tron.address).toBe(tronAddressFromPublicKey(secp256k1.getPublicKey(tron.privateKey!, false)))
      expect(toHex(k.extra.tron.key)).toBe(toHex(tron.privateKey!))
      // Bitcoin: BIP84 account n is m/84'/0'/n'/0/0 (mainnet), m/84'/1'/n'/0/0 (testnet)
      expect(toHex(k.extra.btcMain.key)).toBe(toHex(HDKey.fromMasterSeed(seed).derive(`m/84'/0'/${n}'/0/0`).privateKey!))
      expect(toHex(k.extra.btcTest.key)).toBe(toHex(HDKey.fromMasterSeed(seed).derive(`m/84'/1'/${n}'/0/0`).privateKey!))
    }
  })

  it('a restore through the encrypted vault, from a sloppily typed phrase, gives the same wallets', async () => {
    const typed = '  Abandon ABANDON abandon abandon abandon abandon abandon abandon abandon abandon abandon   About \n'.split(' ')
    const e = entropyFromWords(typed)
    expect(words(e).join(' ')).toBe(ABANDON)
    const vault = await seal(e, 'restore-drill-password', { sol: '', evm: '', createdAt: '2026-11-13', imported: true })
    const back = await open(JSON.parse(JSON.stringify(vault)), 'restore-drill-password') // as stored and read back
    const seed = seedFromEntropy(back)
    for (const n of [0, 1, 2]) {
      const r = deriveKeysFromSeed(seed, n)
      const o = keys(ABANDON, n)
      expect([r.sol.address, r.evm.address, r.extra.btcMain.address, r.extra.btcTest.address, r.extra.tron.address, r.extra.ton.main, r.extra.ton.test]).toEqual([o.sol.address, o.evm.address, o.extra.btcMain.address, o.extra.btcTest.address, o.extra.tron.address, o.extra.ton.main, o.extra.ton.test])
    }
  })

  it('a phrase with a wrong word, a swapped pair or a wrong length is refused, never silently another wallet', () => {
    const w = ABANDON.split(' ')
    expect(() => entropyFromWords([...w.slice(0, 11), 'abandon'])).toThrow(/This phrase does not work/) // checksum
    expect(() => entropyFromWords([...w.slice(0, 10), w[11], w[10]])).toThrow(/This phrase does not work/) // swapped
    expect(() => entropyFromWords([...w.slice(0, 11), 'abaudon'])).toThrow() // typo, not in the word list
    expect(() => entropyFromWords(w.slice(0, 11))).toThrow(/12 or 24/)
  })
})
