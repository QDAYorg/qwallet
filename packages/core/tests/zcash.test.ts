// Zcash (transparent): ZIP-244 txid and signature digests against the official zcash-test-vectors, BIP44 addresses
// and complete v5 transactions against Trezor's public fixtures (seed "all all … all"), ZIP-317 fees, coin selection,
// the signing guard rails and the HTTP layer with a stubbed fetch. Live checks are read-only. Nothing is broadcast.
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { secp256k1 } from '@noble/curves/secp256k1.js'
import { blake2b } from '@noble/hashes/blake2.js'
import { mnemonicToSeedSync } from '@scure/bip39'
import { concat, fromHex, toHex } from '../src/bytes'
import {
  E_LIMITED,
  ZEC_MIN_OUTPUT,
  ZEC_SEQUENCE,
  deriveZcash,
  deriveZcashPath,
  zecEmptyShielded,
  formatZec,
  isZcashAddress,
  zecAddressError,
  zecBalances,
  zecBranchFor,
  zecBroadcast,
  zecCanonicalAddress,
  zecChainInfo,
  zecExpiryFor,
  zecFee,
  zecOutputScript,
  zecParse,
  zecParseTransparent,
  zecPath,
  zecPlainAddress,
  zecPrepareTransfer,
  zecSelectCoins,
  zecSighash,
  zecSign,
  zecSignTx,
  zecStatus,
  zecTxid,
  zecTxidDigest,
  type ZecChainInfo,
  type ZecPrepared,
  type ZecShielded,
  type ZecTx
} from '../src/zcash'
import { _zecClearCache } from '../src/zcash/api'
import { extraRecipientHooks } from '../src/multi'
import { checkRecipient } from '../src/rules'
import zip244 from './vectors/zip_0244.json'

// ---- ZIP-244 official vectors ----------------------------------------------------------------------------
// https://github.com/zcash/zcash-test-vectors/blob/master/test-vectors/json/zip_0244.json (copied verbatim)

const ascii = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0))
const H = (p: string, ...parts: Uint8Array[]) => blake2b(concat(...parts), { dkLen: 32, personalization: ascii(p) })

/** Test-only: Sapling and Orchard digests (ZIP-244 T.3, T.4) of a v5 transaction, from where its transparent part ends. */
function shieldedDigests(raw: Uint8Array, start: number): ZecShielded {
  let o = start
  const take = (n: number) => {
    if (o + n > raw.length) throw new Error('short')
    o += n
    return raw.slice(o - n, o)
  }
  const compact = () => {
    const f = take(1)[0]
    if (f < 0xfd) return f
    if (f === 0xfd) return take(2).reduceRight((v, x) => v * 256 + x, 0)
    return take(4).reduceRight((v, x) => v * 256 + x, 0)
  }
  const spends = Array.from({ length: compact() }, () => ({ cv: take(32), nf: take(32), rk: take(32) }))
  const outputs = Array.from({ length: compact() }, () => ({ cv: take(32), cmu: take(32), epk: take(32), enc: take(580), out: take(80) }))
  const anySapling = spends.length + outputs.length > 0
  const saplingValue = anySapling ? take(8) : new Uint8Array()
  const anchor = spends.length ? take(32) : new Uint8Array()
  take(192 * spends.length + 64 * spends.length + 192 * outputs.length + (anySapling ? 64 : 0))
  const actions = Array.from({ length: compact() }, () => ({ cv: take(32), nf: take(32), rk: take(32), cmx: take(32), epk: take(32), enc: take(580), out: take(80) }))
  let orchardTail = new Uint8Array()
  if (actions.length) {
    orchardTail = take(1 + 8 + 32) // flags, valueBalance, anchor
    take(compact()) // proofs
    take(64 * actions.length + 64)
  }
  expect(o).toBe(raw.length)
  const sapling = !anySapling
    ? H('ZTxIdSaplingHash')
    : H(
        'ZTxIdSaplingHash',
        spends.length ? H('ZTxIdSSpendsHash', H('ZTxIdSSpendCHash', ...spends.map((s) => s.nf)), H('ZTxIdSSpendNHash', ...spends.flatMap((s) => [s.cv, anchor, s.rk]))) : H('ZTxIdSSpendsHash'),
        outputs.length
          ? H(
              'ZTxIdSOutputHash',
              H('ZTxIdSOutC__Hash', ...outputs.flatMap((x) => [x.cmu, x.epk, x.enc.slice(0, 52)])),
              H('ZTxIdSOutM__Hash', ...outputs.map((x) => x.enc.slice(52, 564))),
              H('ZTxIdSOutN__Hash', ...outputs.flatMap((x) => [x.cv, x.enc.slice(564), x.out]))
            )
          : H('ZTxIdSOutputHash'),
        saplingValue
      )
  const orchard = !actions.length
    ? H('ZTxIdOrchardHash')
    : H(
        'ZTxIdOrchardHash',
        H('ZTxIdOrcActCHash', ...actions.flatMap((a) => [a.nf, a.cmx, a.epk, a.enc.slice(0, 52)])),
        H('ZTxIdOrcActMHash', ...actions.map((a) => a.enc.slice(52, 564))),
        H('ZTxIdOrcActNHash', ...actions.flatMap((a) => [a.cv, a.rk, a.enc.slice(564), a.out])),
        orchardTail
      )
  return { sapling, orchard }
}

type Vector = [string, string, string, number[] | null, string[] | null, number | null, string, string | null, ...unknown[]]
const VECTORS = (zip244 as unknown[]).slice(2) as Vector[]

describe('ZIP-244 digests (official zcash-test-vectors)', () => {
  it('has the 10 vectors, 6 of them with a transparent input to sign', () => {
    expect(VECTORS.length).toBe(10)
    expect(VECTORS.filter((v) => v[5] !== null).length).toBe(6)
  })

  VECTORS.forEach((v, n) => {
    const [txHex, txid, , amounts, scripts, tin, , sighashAll] = v
    it(`vector ${n}: txid${tin !== null ? ' and SIGHASH_ALL of input ' + tin : ''}`, () => {
      const raw = fromHex(txHex)
      const { tx, end } = zecParseTransparent(raw)
      const shielded = shieldedDigests(raw, end)
      // the vectors give the txid as hashed (internal byte order)
      expect(toHex(zecTxidDigest(tx, shielded))).toBe(txid)
      expect(zecTxid(tx, shielded)).toBe(toHex(fromHex(txid).reverse()))
      if (tin === null) return
      const full: ZecTx = { ...tx, inputs: tx.inputs.map((x, i) => ({ ...x, value: BigInt(amounts![i]), script: fromHex(scripts![i]) })) }
      expect(toHex(zecSighash(full, tin, shielded))).toBe(sighashAll)
    })
  })

  it('a transaction with shielded parts is refused by the wallet parser', () => {
    expect(() => zecParse(fromHex(VECTORS[0][0]))).toThrow('shielded part')
  })
})

// ---- addresses: Trezor fixtures for the public test seed "all all … all" -------------------------------

const ALL = mnemonicToSeedSync(Array(12).fill('all').join(' '))

describe('zcash keys and addresses (BIP44)', () => {
  it('mainnet m/44h/133h/0h/0/0 of the Trezor test seed', () => {
    // trezor-suite packages/connect-core/e2e/__fixtures__/signTransactionZcash.ts ("input v2, no change"): this path
    // signs with key 022f5c53… a coin of refTxs/zcash/29d255… whose script is P2PKH 215d6f86cb4ad5ae994ae0e51cbaf4601dbbed6e
    const { key, address } = deriveZcash(ALL, false, 0)
    expect(toHex(secp256k1.getPublicKey(key, true))).toBe('022f5c53b6d2e1b64c37d85716dbef318bd398ad7d2a03d94960af060402380658')
    expect(toHex(zecOutputScript(address, false))).toBe('76a914215d6f86cb4ad5ae994ae0e51cbaf4601dbbed6e88ac')
    expect(address).toBe('t1Lv2EguMkaZwvtFQW5pmbUsBw59KfTEhf4')
  })

  it('testnet m/44h/1h/0h/0/i of the Trezor test seed (trezor-firmware tests/device_tests/zcash/test_sign_tx.py)', () => {
    expect(deriveZcash(ALL, true, 0).address).toBe('tmQoJ3PTXgQLaRRZZYT6xk8XtjRbr2kCqwu')
    expect(deriveZcashPath(ALL, "m/44'/1'/0'/0/7", true).address).toBe('tmAgYbANTzZp7YoMkRbbaemQETgV5GkBEjF')
    expect(deriveZcashPath(ALL, "m/44'/1'/0'/0/8", true).address).toBe('tmCYEhUmZGpzyFrhUdKqwt64DrPqkFNChxx')
    expect(deriveZcashPath(ALL, "m/44'/1'/0'/0/9", true).address).toBe('tmBMyeJebzkP5naji8XUKqLyL1NDwNkgJFt')
    expect(deriveZcashPath(ALL, "m/44'/1'/0'/0/4", true).address).toBe('tmHRQfcNVCZnjY8g6X7Yp6Tcpx8M5gy4Joj')
  })

  it('wallet N on the phrase is account N', () => {
    expect(zecPath(false, 0)).toBe("m/44'/133'/0'/0/0")
    expect(zecPath(false, 3)).toBe("m/44'/133'/3'/0/0")
    expect(zecPath(true, 2)).toBe("m/44'/1'/2'/0/0")
    expect(deriveZcash(ALL, false, 2).address).toBe(deriveZcashPath(ALL, "m/44'/133'/2'/0/0", false).address)
    expect(deriveZcash(ALL, false, 1).address).not.toBe(deriveZcash(ALL, false, 0).address)
    expect(() => deriveZcash(new Uint8Array(32), false)).toThrow('64-byte')
  })

  it('validation: t1/t3/tex on mainnet, tm/t2/textest on testnet, shielded refused', () => {
    expect(isZcashAddress('t1Lv2EguMkaZwvtFQW5pmbUsBw59KfTEhf4', false)).toBe(true)
    expect(isZcashAddress('t1Lv2EguMkaZwvtFQW5pmbUsBw59KfTEhf5', false)).toBe(false) // checksum
    expect(isZcashAddress('t1Lv2EguMkaZwvtFQW5pmbUsBw59KfTEhf4', true)).toBe(false)
    expect(isZcashAddress('tmQoJ3PTXgQLaRRZZYT6xk8XtjRbr2kCqwu', true)).toBe(true)
    expect(isZcashAddress('t2PQpjcfpYHK1bcXZcSaTbg5cQRV93B2NRY', true)).toBe(true) // P2SH, Trezor test_send_to_multisig
    expect(toHex(zecOutputScript('t2PQpjcfpYHK1bcXZcSaTbg5cQRV93B2NRY', true))).toBe('a914b8f771de8bbdcfee76e0dbf76f1005f2028bf3e787')
    // ZIP-320 example: a TEX address and its P2PKH twin
    expect(isZcashAddress('tex1s2rt77ggv6q989lr49rkgzmh5slsksa9khdgte', false)).toBe(true)
    expect(zecPlainAddress('tex1s2rt77ggv6q989lr49rkgzmh5slsksa9khdgte', false)).toBe('t1VmmGiyjVNeCjxDZzg7vZmd99WyzVby9yC')
    expect(zecOutputScript('TEX1S2RT77GGV6Q989LR49RKGZMH5SLSKSA9KHDGTE', false)).toEqual(zecOutputScript('t1VmmGiyjVNeCjxDZzg7vZmd99WyzVby9yC', false))
    expect(zecCanonicalAddress('TEX1S2RT77GGV6Q989LR49RKGZMH5SLSKSA9KHDGTE', false)).toBe('tex1s2rt77ggv6q989lr49rkgzmh5slsksa9khdgte')
    expect(isZcashAddress('tex1s2rt77ggv6q989lr49rkgzmh5slsksa9khdgte', true)).toBe(false)
    expect(zecAddressError('t1Lv2EguMkaZwvtFQW5pmbUsBw59KfTEhf4', true)).toBe('This address is on Zcash mainnet, but testnet is selected')
    expect(zecAddressError('tmQoJ3PTXgQLaRRZZYT6xk8XtjRbr2kCqwu', false)).toBe('This address is on Zcash testnet, but mainnet is selected')
    // the unified address of Trezor's test_unified_address and a Sapling-shaped one
    expect(zecAddressError('utest1xt8k2akcdnncjfz8sfxkm49quc4w627skp3qpggkwp8c8ay3htftjf7tur9kftcw0w4vu4scwfg93ckfag84khy9k40yanl5k0qkanh9cyhddgws786qeqn37rtyf6rx4eflz09zk06', true)).toMatch(/^Shielded Zcash addresses/)
    expect(zecAddressError('zs1' + 'q'.repeat(75), false)).toMatch(/^Shielded Zcash addresses/)
    expect(zecAddressError('bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu', false)).toBe('Invalid Zcash address')
    expect(formatZec(123_456_789n)).toBe('1.23456789')
    expect(formatZec(5000n)).toBe('0.00005')
  })

  it('recipient check: format, own address, TEX twin of a known address, look-alikes', () => {
    const own = 't1Lv2EguMkaZwvtFQW5pmbUsBw59KfTEhf4'
    const hooks = extraRecipientHooks('zcash', false)
    const ctx = (known: { address: string; label: string; source: 'own' | 'book' | 'sent' }[] = []) => ({ chain: 'zcash' as const, self: own, known, poisoners: new Set<string>(), ...hooks })
    expect(checkRecipient('tmQoJ3PTXgQLaRRZZYT6xk8XtjRbr2kCqwu', ctx())).toMatchObject({ level: 'block', code: 'invalid' })
    expect(checkRecipient('zs1' + 'q'.repeat(75), ctx()).message).toMatch(/^Shielded Zcash addresses/)
    expect(checkRecipient(own, ctx())).toMatchObject({ level: 'block', code: 'self' })
    expect(checkRecipient('tex1s2rt77ggv6q989lr49rkgzmh5slsksa9khdgte', ctx([{ address: 't1VmmGiyjVNeCjxDZzg7vZmd99WyzVby9yC', label: 'Exchange', source: 'book' }]))).toMatchObject({ level: 'ok', code: 'known' })
    expect(checkRecipient('t1VmmGiyjVNeCjxDZzg7vZmd99WyzVby9yC', ctx())).toMatchObject({ level: 'warn', code: 'new' })
  })
})

// ---- complete v5 transactions signed by Trezor (accepted by testnet) ------------------------------------

describe('zcash signing: byte-exact against Trezor (trezor-firmware tests/device_tests/zcash/test_sign_tx.py)', () => {
  const NU5 = 0xc2d6d0b4
  const cases = [
    {
      name: 'test_spend_v4_input',
      path: "m/44'/1'/0'/0/7",
      input: { txid: '4b6cecb81c825180786ebe07b65bcc76078afc5be0f1c64e08d764005012380d', vout: 0, value: 989_680n },
      outputs: [['tmBMyeJebzkP5naji8XUKqLyL1NDwNkgJFt', 989_680n - 10_000n]] as const,
      txid: 'b29b1f27763e8caf9fe51f33a6a7daf138438b5278efcd60941782244e35b19e',
      hex: '050000800a27a726b4d0d6c20000000000000000010d3812500064d7084ec6f1e05bfc8a0776cc5bb607be6e788051821cb8ec6c4b000000006b483045022100cc6efc5678eefec9dd95a890e5961be3e8fc64ea6654959873316fcd2d523d36022036036e2e23071812319d170484926bc641d54028613acaa28b1fd2530013a3400121035169c4d6a36b6c4f3e210f46d329efa1cb7a67ffce7d62062d4a8a17c23756e1ffffffff01e0f20e00000000001976a9141215d421cb8cec1dea62cbd9e4e07c01520d873f88ac000000'
    },
    {
      name: 'test_send_to_multisig (P2SH output)',
      path: "m/44'/1'/0'/0/8",
      input: { txid: 'd8cfa377012ca0b8d856586693b530835bf2fa14add0380e24ec6755bed5b931', vout: 0, value: 1_000_000n },
      outputs: [['t2PQpjcfpYHK1bcXZcSaTbg5cQRV93B2NRY', 1_000_000n - 19_400n]] as const,
      txid: '431b68c170799a1ba9a936f9bde4ba1fb5606b0ab0a770012875a23d23ba72a3',
      hex: '050000800a27a726b4d0d6c200000000000000000131b9d5be5567ec240e38d0ad14faf25b8330b593665856d8b8a02c0177a3cfd8000000006a4730440220578ca11522b12ab2048b5c81a2ef788cccfacdb42d08efb31a802ee75909c38c02202fd12addfae4822141821b14a012828c7a4a46cc02de777101d1b8ee14128070012103260dc4925b14addb52b4e62c698b99d2318f3d909477a081ae8e5d94dc3c66d8ffffffff0178f60e000000000017a914b8f771de8bbdcfee76e0dbf76f1005f2028bf3e787000000'
    },
    {
      name: 'test_spend_v5_input',
      path: "m/44'/1'/0'/0/9",
      input: { txid: 'f9231f2d6cdcd86b4892c95a5d2045bacd81f4060e8127073456fbb7b7b51568', vout: 0, value: 4_154_120n },
      outputs: [['tmQoJ3PTXgQLaRRZZYT6xk8XtjRbr2kCqwu', 4_154_120n - 19_400n]] as const,
      txid: 'c5309bd6a18f6bf374918b1c96e872af02e80d678c53d37547de03048ace79bf',
      hex: '050000800a27a726b4d0d6c20000000000000000016815b5b7b7fb56340727810e06f481cdba45205d5ac992486bd8dc6c2d1f23f9000000006a47304402201fc2effdaa338d4fd42a018debed2c8a170c57c7763faabf9596ea408961cc5b02200dd35764d2797723c73f2984c5ea49522d4558ca3c5143e95235f522f65c84b5012102b3397d76b093624981b3c3a279c79496d16820f821528b9e403bdfc162b34c3cffffffff0140173f00000000001976a914a579388225827d9f2fe9014add644487808c695d88ac000000'
    },
    {
      name: 'test_one_two (with change)',
      path: "m/44'/1'/0'/0/0",
      input: { txid: 'c5309bd6a18f6bf374918b1c96e872af02e80d678c53d37547de03048ace79bf', vout: 0, value: 4_134_720n },
      outputs: [
        ['tmCYEhUmZGpzyFrhUdKqwt64DrPqkFNChxx', 1_000_000n],
        ['tmQoJ3PTXgQLaRRZZYT6xk8XtjRbr2kCqwu', 4_134_720n - 1_000_000n - 2_000n]
      ] as const,
      txid: 'd8cfa377012ca0b8d856586693b530835bf2fa14add0380e24ec6755bed5b931',
      hex: '050000800a27a726b4d0d6c2000000000000000001bf79ce8a0403de4775d3538c670de802af72e8961c8b9174f36b8fa1d69b30c5000000006b483045022100be78eccf801dda4dd33f9d4e04c2aae01022869d1d506d51669204ec269d71a90220394a51838faf40176058cf45fe7032be9c5c942e21aff35d7dbe4b96ab5e0a500121030e669acac1f280d1ddf441cd2ba5e97417bf2689e4bbec86df4f831bf9f7ffd0ffffffff0240420f00000000001976a9141efeae5c937bfc7f095a06aabdb5476a5d6d19db88ac30cd2f00000000001976a914a579388225827d9f2fe9014add644487808c695d88ac000000'
    }
  ]
  for (const c of cases)
    it(c.name, () => {
      const { key, address } = deriveZcashPath(ALL, c.path, true)
      const tx: ZecTx = {
        branchId: NU5,
        lockTime: 0,
        expiryHeight: 0,
        inputs: [{ ...c.input, script: zecOutputScript(address, true), sequence: ZEC_SEQUENCE }],
        outputs: c.outputs.map(([a, value]) => ({ value, script: zecOutputScript(a, true) }))
      }
      const { raw, txid } = zecSignTx(tx, key)
      expect(toHex(raw)).toBe(c.hex)
      expect(txid).toBe(c.txid)
      // and back: the wallet parser reads it, the txid does not depend on the signatures
      expect(zecTxid(zecParse(raw))).toBe(c.txid)
    })
})

// ---- ZIP-317 fee and coin selection --------------------------------------------------------------------

const P2PKH = 25
const tx32 = (b: number) => toHex(new Uint8Array(32).fill(b))

describe('zcash ZIP-317 fee and coin selection', () => {
  it('fee = 5000 zat × max(2, logical actions); a P2PKH input or output is one action', () => {
    expect(zecFee(1, [P2PKH])).toBe(10_000n)
    expect(zecFee(1, [P2PKH, P2PKH])).toBe(10_000n)
    expect(zecFee(2, [P2PKH, P2PKH])).toBe(10_000n)
    expect(zecFee(3, [P2PKH, P2PKH])).toBe(15_000n)
    expect(zecFee(1, [23])).toBe(10_000n) // P2SH output
    expect(zecFee(10, [P2PKH, P2PKH])).toBe(50_000n)
    expect(zecFee(1, [P2PKH, P2PKH, P2PKH])).toBe(15_000n)
  })

  const to = zecOutputScript('tmCYEhUmZGpzyFrhUdKqwt64DrPqkFNChxx', true)
  const change = zecOutputScript('tmQoJ3PTXgQLaRRZZYT6xk8XtjRbr2kCqwu', true)
  const utxos = [
    { txid: tx32(1), vout: 0, value: 30_000n },
    { txid: tx32(2), vout: 1, value: 100_000n },
    { txid: tx32(3), vout: 0, value: 4_000n } // worth less than the fee to spend it
  ]

  it('largest first, change back, fee per ZIP-317', () => {
    expect(zecSelectCoins(utxos, { amount: 50_000n, toScript: to, changeScript: change })).toEqual({ inputs: [utxos[1]], amount: 50_000n, fee: 10_000n, change: 40_000n })
    // second coin needed: 2 inputs × 2 outputs is still 2 actions
    expect(zecSelectCoins(utxos, { amount: 110_000n, toScript: to, changeScript: change })).toEqual({ inputs: [utxos[1], utxos[0]], amount: 110_000n, fee: 10_000n, change: 10_000n })
  })

  it('change below the minimum output goes to the fee', () => {
    const r = zecSelectCoins(utxos, { amount: 87_000n, toScript: to, changeScript: change })
    expect(r).toEqual({ inputs: [utxos[1]], amount: 87_000n, fee: 13_000n, change: 0n })
  })

  it("'max' sends every economical coin minus the fee, no change", () => {
    expect(zecSelectCoins(utxos, { amount: 'max', toScript: to, changeScript: change })).toEqual({ inputs: [utxos[1], utxos[0]], amount: 120_000n, fee: 10_000n, change: 0n })
  })

  it('refuses dust, zero and more than the balance', () => {
    expect(() => zecSelectCoins(utxos, { amount: ZEC_MIN_OUTPUT - 1n, toScript: to, changeScript: change })).toThrow('The amount is too small')
    expect(() => zecSelectCoins(utxos, { amount: 0n, toScript: to, changeScript: change })).toThrow('more than zero')
    expect(() => zecSelectCoins(utxos, { amount: 200_000n, toScript: to, changeScript: change })).toThrow('Not enough ZEC')
    expect(() => zecSelectCoins(utxos, { amount: 125_000n, toScript: to, changeScript: change })).toThrow('Not enough ZEC to cover the fee')
    expect(() => zecSelectCoins([utxos[2]], { amount: 'max', toScript: to, changeScript: change })).toThrow('Not enough ZEC to cover the fee')
  })
})

// ---- the wallet's own signing path ----------------------------------------------------------------------

describe('zcash zecSign (offline, with guard rails)', () => {
  const NU7 = 0x77190ad9
  const { key, address } = deriveZcash(ALL, false, 0)
  const other = deriveZcash(ALL, false, 1)
  const base: ZecPrepared = {
    from: address,
    to: 'tex1s2rt77ggv6q989lr49rkgzmh5slsksa9khdgte',
    amount: 60_000n,
    fee: 10_000n,
    change: 30_000n,
    inputs: [{ txid: tx32(0xab), vout: 1, value: 100_000n }],
    branchId: NU7,
    height: 3_568_000,
    expiryHeight: 3_568_040
  }

  it('signs a v5 transaction that says exactly what was prepared', () => {
    const { hex, txid } = zecSign({ testnet: false }, key, base)
    const raw = fromHex(hex)
    const tx = zecParse(raw)
    expect(tx).toMatchObject({ branchId: NU7, lockTime: 0, expiryHeight: 3_568_040 })
    expect(tx.outputs.map((o) => [toHex(o.script), o.value])).toEqual([
      [toHex(zecOutputScript('t1VmmGiyjVNeCjxDZzg7vZmd99WyzVby9yC', false)), 60_000n],
      [toHex(zecOutputScript(address, false)), 30_000n]
    ])
    expect(tx.inputs[0]).toMatchObject({ txid: tx32(0xab), vout: 1, sequence: ZEC_SEQUENCE })
    expect(zecTxid(tx)).toBe(txid)
    // the signature is over the ZIP-244 digest with the spent amount and script
    const full = { ...tx, inputs: [{ ...tx.inputs[0], value: 100_000n, script: zecOutputScript(address, false) }] }
    const s = tx.inputs[0].scriptSig!
    expect(secp256k1.verify(s.slice(1, s[0]), zecSighash(full, 0), secp256k1.getPublicKey(key, true), { prehash: false, format: 'der' })).toBe(true)
    // the same with the empty shielded digests spelled out
    expect(toHex(zecSighash(full, 0, zecEmptyShielded()))).toBe(toHex(zecSighash(full, 0)))
  })

  it('refuses what does not add up', () => {
    const sign = (p: Partial<ZecPrepared>, k = key) => () => zecSign({ testnet: false }, k, { ...base, ...p })
    expect(sign({}, other.key)).toThrow('The key does not match')
    expect(sign({ fee: 5_000n, change: 35_000n })).toThrow('below the ZIP-317 minimum')
    expect(sign({ fee: 40_000n, change: 0n })).toThrow('suspiciously high')
    expect(sign({ change: 29_000n })).toThrow('do not add up')
    expect(sign({ change: 4_000n, fee: 36_000n })).toThrow('Invalid change amount')
    expect(sign({ expiryHeight: 3_568_000 })).toThrow('expiry height')
    expect(sign({ expiryHeight: 3_568_041 })).toThrow('expiry height')
    expect(sign({ branchId: 0 })).toThrow('network version ID')
    expect(sign({ inputs: [] })).toThrow('No coins')
    expect(sign({ inputs: [base.inputs[0], base.inputs[0]], amount: 160_000n, fee: 10_000n, change: 30_000n })).toThrow('listed twice')
    expect(sign({ to: 'tmQoJ3PTXgQLaRRZZYT6xk8XtjRbr2kCqwu' })).toThrow('on Zcash testnet')
    expect(sign({ to: 'zs1' + 'q'.repeat(75) })).toThrow('Shielded Zcash addresses')
    expect(sign({ amount: 4_000n, fee: 10_000n, change: 86_000n })).toThrow('The amount is too small')
  })
})

// ---- HTTP layer against a stubbed fetch -----------------------------------------------------------------

type Handler = (url: string, init?: RequestInit) => Response | Promise<Response>
const json = (x: unknown, status = 200) => new Response(JSON.stringify(x), { status })
function stubFetch(h: Handler) {
  const f = vi.fn(async (url: string, init?: RequestInit) => h(String(url), init))
  vi.stubGlobal('fetch', f)
  return f
}
const chairOk = (data: unknown, state = 3_568_700) => json({ data, context: { code: 200, state } })
const rpcOk = (result: unknown) => json({ jsonrpc: '2.0', id: 1, result })
const rpcErr = (code: number, message: string) => json({ jsonrpc: '2.0', id: 1, error: { code, message } })
const bodyOf = (init?: RequestInit) => (init?.body ? JSON.parse(String(init.body)) : undefined)
const MAIN_NODE = 'https://zcash-mainnet.gateway.tatum.io'
const TEST_NODE = 'https://zcash-testnet.gateway.tatum.io'
const CHAIR = 'https://api.blockchair.com/zcash'
// shaped like Zebra's answer on 2026-11-13
const chainInfo = (testnet: boolean, blocks: number, extra: Record<string, unknown> = {}) => ({
  chain: testnet ? 'test' : 'main',
  blocks,
  consensus: { chaintip: '77190ad9', nextblock: '77190ad9' },
  upgrades: { c2d6d0b4: { name: 'NU5', activationheight: 1687104, status: 'active' }, c8e71055: { name: 'NU6', activationheight: 2726400, status: 'active' }, '77190ad9': { name: 'NU7', activationheight: 3543405, status: 'active' }, ...extra }
})

describe('zcash API calls (stubbed fetch)', () => {
  afterEach(() => (vi.unstubAllGlobals(), _zecClearCache()))
  const MAIN = { testnet: false }
  const TEST = { testnet: true }
  const main = deriveZcash(ALL, false, 0).address
  const test = deriveZcash(ALL, true, 0).address
  const testScript = toHex(zecOutputScript(test, true))

  it('branch and expiry: the node answer, the activation table, and a scheduled upgrade', () => {
    const info: ZecChainInfo = { height: 1000, branchId: 0xaaaa, upgrades: [{ height: 500, branchId: 0xaaaa }, { height: 1020, branchId: 0xbbbb }] }
    expect(zecBranchFor(info, 1001)).toBe(0xaaaa)
    expect(zecBranchFor(info, 1021)).toBe(0xbbbb) // cached info, the chain has moved past the upgrade
    expect(zecExpiryFor(info, 1000)).toBe(1019)
    expect(zecExpiryFor({ ...info, upgrades: [] }, 1000)).toBe(1040)
    expect(() => zecExpiryFor(info, 1016)).toThrow('about to upgrade')
    expect(zecExpiryFor(info, 1020)).toBe(1060)
  })

  it('mainnet balance from Blockchair; testnet balance from the node', async () => {
    const f = stubFetch((url) => (url.startsWith(CHAIR) ? chairOk({ [main]: { address: { balance: 123_450_000 }, utxo: [] } }) : rpcOk({ utxos: [{ address: test, txid: tx32(1), outputIndex: 0, script: testScript, satoshis: 70_000, height: 5 }, { address: test, txid: tx32(2), outputIndex: 1, script: testScript, satoshis: 5_000, height: 6 }], height: 100 })))
    expect(await zecBalances(MAIN, main)).toEqual([{ id: 'ZEC', symbol: 'ZEC', decimals: 8, amount: 123_450_000n }])
    expect(f.mock.calls[0][0]).toBe(`${CHAIR}/dashboards/address/${main}?limit=0,0`)
    expect(await zecBalances(TEST, test)).toEqual([{ id: 'ZEC', symbol: 'ZEC', decimals: 8, amount: 75_000n }])
    expect(f.mock.calls[1][0]).toBe(TEST_NODE)
    expect(bodyOf(f.mock.calls[1][1])).toMatchObject({ method: 'getaddressutxos', params: [{ addresses: [test], chainInfo: true }] })
    await expect(zecBalances(MAIN, test)).rejects.toThrow('on Zcash testnet')
  })

  it('testnet: the balance and the transfer prepared right after share one node answer; a broadcast drops it', async () => {
    const utxos = { utxos: [{ address: test, txid: tx32(1), outputIndex: 0, script: testScript, satoshis: 70_000, height: 5 }], height: 100 }
    const f = stubFetch((_url, init) => (bodyOf(init).method === 'getblockchaininfo' ? rpcOk(chainInfo(true, 100)) : bodyOf(init).method === 'sendrawtransaction' ? rpcOk(zecTxid(zecParse(fromHex(bodyOf(init).params[0])))) : rpcOk(utxos)))
    const calls = (m: string) => f.mock.calls.filter((c) => bodyOf(c[1]).method === m).length
    await zecBalances(TEST, test)
    const p = await zecPrepareTransfer(TEST, { from: test, to: 'tmCYEhUmZGpzyFrhUdKqwt64DrPqkFNChxx', amount: 50_000n })
    expect(calls('getaddressutxos')).toBe(1)
    await zecBroadcast(TEST, zecSign(TEST, deriveZcash(ALL, true, 0).key, p).hex)
    await zecBalances(TEST, test)
    expect(calls('getaddressutxos')).toBe(2)
  })

  it('a rate limit is reported at once, not retried', async () => {
    const f = stubFetch(() => new Response('{"statusCode":429}', { status: 429 }))
    await expect(zecBalances(TEST, test)).rejects.toThrow(E_LIMITED)
    expect(f).toHaveBeenCalledTimes(1)
  })

  it('prepare on mainnet: confirmed coins from Blockchair, branch and expiry from the node', async () => {
    _zecClearCache()
    const f = stubFetch((url) => {
      if (url === MAIN_NODE) return rpcOk(chainInfo(false, 3_568_690))
      return chairOk({ [main]: { address: { balance: 0 }, utxo: [{ block_id: 3_568_600, transaction_hash: tx32(7), index: 2, value: 250_000 }, { block_id: -1, transaction_hash: tx32(8), index: 0, value: 90_000 }] } })
    })
    const p = await zecPrepareTransfer(MAIN, { from: main, to: 't1VmmGiyjVNeCjxDZzg7vZmd99WyzVby9yC', amount: 100_000n })
    expect(p).toEqual({ from: main, to: 't1VmmGiyjVNeCjxDZzg7vZmd99WyzVby9yC', amount: 100_000n, fee: 10_000n, change: 140_000n, inputs: [{ txid: tx32(7), vout: 2, value: 250_000n }], branchId: 0x77190ad9, height: 3_568_700, expiryHeight: 3_568_740 })
    expect(f.mock.calls.some((c) => c[0] === `${CHAIR}/dashboards/address/${main}?limit=0,500`)).toBe(true)
    // the unconfirmed coin would be enough later
    await expect(zecPrepareTransfer(MAIN, { from: main, to: 't1VmmGiyjVNeCjxDZzg7vZmd99WyzVby9yC', amount: 300_000n })).rejects.toThrow('not confirmed by the network yet')
    // and it signs
    const { hex } = zecSign(MAIN, deriveZcash(ALL, false, 0).key, p)
    expect(zecParse(fromHex(hex)).branchId).toBe(0x77190ad9)
  })

  it('chain info: the node in the right network only, cached, Blockchair coinbase as fallback', async () => {
    stubFetch(() => rpcOk(chainInfo(false, 10)))
    await expect(zecChainInfo({ testnet: true, rpc: 'https://node.example/a' })).rejects.toThrow('different network')
    let n = 0
    const f = stubFetch((url) => {
      if (url === 'https://node.example/b') return new Response('bad gateway', { status: 502 })
      if (url === MAIN_NODE) return new Response('', { status: 404 })
      n++
      if (url === `${CHAIR}/stats`) return chairOk({ best_block_height: 3_568_660 })
      if (url === `${CHAIR}/raw/block/3568660`) return chairOk({ '3568660': { decoded_raw_block: { tx: [tx32(0x55)] } } })
      if (url === `${CHAIR}/raw/transaction/${tx32(0x55)}`) return chairOk({ [tx32(0x55)]: { raw_transaction: '06000080' + '98b684d8' + 'd90a1977' + '00' } })
      return new Response('', { status: 404 })
    })
    await expect(zecChainInfo({ testnet: false, rpc: 'https://node.example/b' })).rejects.toThrow('HTTP 502')
    expect(f.mock.calls.filter((c) => c[0] === 'https://node.example/b').length).toBe(2) // a gateway error is retried once
    _zecClearCache()
    const info = await zecChainInfo({ testnet: false })
    expect(info).toEqual({ height: 3_568_660, branchId: 0x77190ad9, upgrades: [] })
    expect(f.mock.calls.filter((c) => c[0] === MAIN_NODE).length).toBe(1)
    expect(n).toBe(3)
    await zecChainInfo({ testnet: false })
    expect(n).toBe(3) // cached
  })

  it('broadcast: Blockchair first, the node as fallback, known transactions count as sent, rejections explained', async () => {
    const { key } = deriveZcash(ALL, true, 0)
    const p: ZecPrepared = { from: test, to: 'tmCYEhUmZGpzyFrhUdKqwt64DrPqkFNChxx', amount: 50_000n, fee: 10_000n, change: 40_000n, inputs: [{ txid: tx32(9), vout: 0, value: 100_000n }], branchId: 0x77190ad9, height: 100, expiryHeight: 140 }
    const { hex, txid } = zecSign({ testnet: true }, key, p)
    // testnet: straight to the node
    let f = stubFetch(() => rpcOk(txid))
    expect(await zecBroadcast({ testnet: true }, hex)).toBe(txid)
    expect(bodyOf(f.mock.calls[0][1])).toMatchObject({ method: 'sendrawtransaction', params: [hex] })
    f = stubFetch(() => rpcErr(-27, 'transaction already in block chain'))
    expect(await zecBroadcast({ testnet: true }, hex)).toBe(txid)
    stubFetch(() => rpcErr(-26, 'bad-txns-inputs-spent'))
    await expect(zecBroadcast({ testnet: true }, hex)).rejects.toThrow('already spent')
    await expect(zecBroadcast({ testnet: true }, 'zz')).rejects.toThrow('Damaged')

    // mainnet bytes for the Blockchair path
    const m = deriveZcash(ALL, false, 0)
    const mh = zecSign({ testnet: false }, m.key, { ...p, from: m.address, to: 't1VmmGiyjVNeCjxDZzg7vZmd99WyzVby9yC' })
    f = stubFetch((url, init) => {
      expect(url).toBe(`${CHAIR}/push/transaction`)
      expect(String(init?.body)).toBe('data=' + mh.hex)
      return json({ data: { transaction_hash: mh.txid }, context: { code: 200 } })
    })
    expect(await zecBroadcast({ testnet: false }, mh.hex)).toBe(mh.txid)
    stubFetch(() => json({ data: null, context: { code: 400, error: 'Invalid transaction. Error: 18: bad-txns-expiry-height-too-low' } }, 400))
    await expect(zecBroadcast({ testnet: false }, mh.hex)).rejects.toThrow('The transaction expired')
    // Blockchair down: the node takes it
    f = stubFetch((url) => (url.startsWith(CHAIR) ? new Response('', { status: 503 }) : rpcOk(mh.txid)))
    expect(await zecBroadcast({ testnet: false }, mh.hex)).toBe(mh.txid)
    expect(f.mock.calls.at(-1)![0]).toBe(MAIN_NODE)
    stubFetch(() => {
      throw new TypeError('Failed to fetch')
    })
    await expect(zecBroadcast({ testnet: false }, mh.hex)).rejects.toThrow('The transaction may not have been sent')
  })

  it('status: mined, in the mempool, unknown, and failed after its expiry height', async () => {
    const id = tx32(0x42)
    stubFetch(() => chairOk({ [id]: { transaction: { block_id: 3_568_650 } } }))
    expect(await zecStatus({ testnet: false }, id, 3_568_690)).toBe('confirmed')
    stubFetch(() => chairOk({ [id]: { transaction: { block_id: -1 } } }))
    expect(await zecStatus({ testnet: false }, id, 3_568_690)).toBe('pending')
    stubFetch(() => chairOk([], 3_568_680))
    expect(await zecStatus({ testnet: false }, id, 3_568_690)).toBe('pending')
    // past expiry: Blockchair and the node must both not know it
    stubFetch((url, init) => (url.startsWith(CHAIR) ? chairOk([], 3_568_700) : bodyOf(init).method === 'getrawtransaction' ? rpcErr(-5, 'No such mempool or main chain transaction') : rpcOk(3_568_701)))
    expect(await zecStatus({ testnet: false }, id, 3_568_690)).toBe('failed')
    stubFetch((url) => (url.startsWith(CHAIR) ? chairOk([], 3_568_700) : rpcOk({ height: 3_568_689, confirmations: 12 })))
    expect(await zecStatus({ testnet: false }, id, 3_568_690)).toBe('confirmed')
    // testnet: the node only; a rate limit leaves it pending
    stubFetch(() => rpcOk({ hex: '00', confirmations: 0 }))
    expect(await zecStatus({ testnet: true }, id, 140)).toBe('pending')
    stubFetch(() => new Response('', { status: 429 }))
    expect(await zecStatus({ testnet: true }, id, 140)).toBe('pending')
    await expect(zecStatus({ testnet: true }, 'xyz')).rejects.toThrow('Invalid transaction ID')
  })
})

// ---- live, read-only -------------------------------------------------------------------------------------

const online = await fetch('https://api.blockchair.com/zcash/stats', { signal: AbortSignal.timeout(10_000) }).then((r) => r.ok, () => false)
/** The keyless servers allow few requests a minute and sometimes time out: that is not a failure of the code. */
const tolerant = (fn: () => Promise<void>) => async () => {
  try {
    await fn()
  } catch (e) {
    const err = e as Error
    if (err.message === E_LIMITED) return console.warn('zcash live: rate-limited, skipped')
    if (err.name === 'TimeoutError' || err.name === 'AbortError' || /fetch failed|HTTP 5\d\d|Blockchair: HTTP/.test(err.message)) return console.warn('zcash live: server unreachable, skipped:', err.message)
    throw e
  }
}

describe.skipIf(!online)('zcash live (read-only)', () => {
  beforeAll(() => _zecClearCache())
  it(
    'mainnet: the Trezor test address balance and a sane branch id',
    tolerant(async () => {
      const [b] = await zecBalances({ testnet: false }, 't1Lv2EguMkaZwvtFQW5pmbUsBw59KfTEhf4')
      expect(b).toMatchObject({ id: 'ZEC', symbol: 'ZEC', decimals: 8 })
      expect(b.amount).toBeGreaterThanOrEqual(0n)
      const info = await zecChainInfo({ testnet: false })
      expect(info.height).toBeGreaterThan(3_500_000)
      expect(info.branchId).toBeGreaterThan(0)
    })
  )

  it(
    'testnet: the Trezor test address has coins; a prepared transfer to itself is coherent (never signed)',
    tolerant(async () => {
      const a = 'tmQoJ3PTXgQLaRRZZYT6xk8XtjRbr2kCqwu'
      const p = await zecPrepareTransfer({ testnet: true }, { from: a, to: 'tmCYEhUmZGpzyFrhUdKqwt64DrPqkFNChxx', amount: 'max' })
      expect(p.inputs.reduce((s, i) => s + i.value, 0n)).toBe(p.amount + p.fee + p.change)
      expect(p.fee).toBe(zecFee(p.inputs.length, [P2PKH]))
      expect(p.expiryHeight).toBeGreaterThan(p.height)
      expect(p.branchId).toBeGreaterThan(0)
    })
  )
})
