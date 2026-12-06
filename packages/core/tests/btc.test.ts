// Bitcoin: BIP84 derivation, address rules, coin selection and signing are checked offline; the HTTP layer
// is checked against a stubbed fetch and, read-only, against testnet4 (skipped when offline). Nothing is broadcast.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { secp256k1 } from '@noble/curves/secp256k1.js'
import { bech32, bech32m } from '@scure/base'
import { mnemonicToSeedSync } from '@scure/bip39'
import { NETWORK, SigHash, Transaction, WIF, p2pkh } from '@scure/btc-signer'
import { fromHex, toHex } from '../src/bytes'
import {
  BTC_PATH_MAIN,
  BTC_PATH_TEST,
  BTC_RBF_SEQUENCE,
  btcBalances,
  btcBroadcast,
  btcDustLimit,
  btcEstimateVsize,
  btcExplorer,
  btcFeeRate,
  btcOutputScript,
  btcPrepareTransfer,
  btcSelectCoins,
  btcSign,
  btcStatus,
  deriveBtc,
  formatBtc,
  isBtcAddress,
  type BtcPrepared,
  type BtcUtxo
} from '../src/btc'

const MNEMONIC = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
const seed = mnemonicToSeedSync(MNEMONIC)
const MAIN = { testnet: false }
const TEST = { testnet: true }
const VEC_MAIN = 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu'
const VEC_TEST = 'tb1q6rz28mcfaxtmd6v789l9rrlrusdprr9pqcpvkl'
const P2WPKH_OTHER = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4' // BIP173 vector
const P2TR = 'bc1p5d7rjq7g6rdk2yhzks9smlaqtedr4dekq08ge8ztwac72sfr9rusxg3297'
const txidOf = (b: number) => toHex(new Uint8Array(32).fill(b))

describe('btc keys (BIP84)', () => {
  it('spec vector: m/84\'/0\'/0\'/0/0 key, pubkey and address', () => {
    expect(BTC_PATH_MAIN).toBe("m/84'/0'/0'/0/0")
    const { key, address } = deriveBtc(seed, false)
    expect(address).toBe(VEC_MAIN)
    expect(WIF(NETWORK).encode(key)).toBe('KyZpNDKnfs94vbrwhJneDi77V6jF64PWPF8x5cdJb8ifgg2DUc9d')
    expect(toHex(secp256k1.getPublicKey(key, true))).toBe('0330d54fd0dd420a6e5f8d3624f5f3482cae350f79d5f0753bf5beef9c2d91af3c')
  })
  it('testnet path m/84\'/1\'/0\'/0/0 gives the well-known tb1q vector address', () => {
    expect(BTC_PATH_TEST).toBe("m/84'/1'/0'/0/0")
    expect(deriveBtc(seed, true).address).toBe(VEC_TEST)
  })
  it('refuses anything but a 64-byte seed (32-byte entropy would silently derive another wallet)', () => {
    expect(() => deriveBtc(new Uint8Array(32), false)).toThrow(/64-byte/)
  })
})

describe('btc address validation', () => {
  const program = new Uint8Array(32).fill(7)
  const cases: [string, boolean, boolean][] = [
    // address, valid on mainnet, valid on testnet
    [VEC_MAIN, true, false],
    [VEC_MAIN.toUpperCase(), true, false], // all-uppercase bech32 is valid (QR codes)
    [VEC_MAIN.slice(0, -1) + 'U', false, false], // mixed case
    [VEC_MAIN.slice(0, -1) + 'v', false, false], // bad checksum
    [VEC_TEST, false, true],
    ['1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN2', true, false], // P2PKH
    ['1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN3', false, false], // P2PKH, bad checksum
    ['3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy', true, false], // P2SH
    ['mipcBbFg9gMiCh81Kj8tqqdgoZub1ZJRfn', false, true], // testnet P2PKH
    ['2MzQwSSnBHWHqSAqtTVQ6v47XtaisrJa1Vc', false, true], // testnet P2SH
    [P2TR, true, false],
    ['bc1qrp33g0q5c5txsp9arysrx4k6zdkfs4nce4xj0gdcccefvpysxf3qccfmv3', true, false], // P2WSH
    [bech32.encode('bc', [1, ...bech32.toWords(program)]), false, false], // taproot with the v0 checksum (BIP350 forbids)
    [bech32m.encode('bc', [0, ...bech32m.toWords(program.slice(0, 20))]), false, false], // v0 with the bech32m checksum
    [bech32m.encode('bc', [2, ...bech32m.toWords(program)]), false, false], // future witness v2: not sent to
    ['bcrt1qw508d6qejxtdg4y5r3zarvary0c5xw7kygt080', false, false], // regtest
    ['0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266', false, false],
    ['EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', false, false],
    [' ' + VEC_MAIN, false, false],
    ['', false, false]
  ]
  it.each(cases)('%s', (a, main, test) => {
    expect(isBtcAddress(a, false)).toBe(main)
    expect(isBtcAddress(a, true)).toBe(test)
  })
})

describe('btc dust, size and coin selection (offline)', () => {
  const toScript = btcOutputScript(P2WPKH_OTHER, false)
  const changeScript = btcOutputScript(VEC_MAIN, false)

  it('dust limits match Bitcoin Core at 3 sat/vB', () => {
    expect(btcDustLimit(changeScript)).toBe(294n)
    expect(btcDustLimit(btcOutputScript(P2TR, false))).toBe(330n)
    expect(btcDustLimit(btcOutputScript('3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy', false))).toBe(540n)
    expect(btcDustLimit(btcOutputScript('1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN2', false))).toBe(546n)
    expect(formatBtc(294n)).toBe('0.00000294')
    expect(formatBtc(150_000_000n)).toBe('1.5')
  })

  const utxos: BtcUtxo[] = [
    { txid: txidOf(0xaa), vout: 1, value: 60_000n },
    { txid: '01' + 'bb'.repeat(31), vout: 0, value: 50_000n },
    { txid: txidOf(0xcc), vout: 3, value: 300n } // costs more than it is worth at 5 sat/vB
  ]

  it('largest first, change back, fee = estimated vsize x rate', () => {
    const s = btcSelectCoins(utxos, { amount: 80_000n, feeRate: 5, toScript, changeScript })
    expect(s.inputs.map((i) => i.value)).toEqual([60_000n, 50_000n])
    expect(s.fee).toBe(BigInt(Math.ceil(btcEstimateVsize(2, [22, 22]) * 5)))
    expect(s.change).toBe(110_000n - 80_000n - s.fee)
  })

  it('dust change goes to the fee instead of a new output', () => {
    const one = [{ txid: txidOf(1), vout: 0, value: 10_000n }]
    const withChange = BigInt(Math.ceil(btcEstimateVsize(1, [22, 22]) * 2))
    const s = btcSelectCoins(one, { amount: 10_000n - withChange - 200n, feeRate: 2, toScript, changeScript })
    expect(s.change).toBe(0n)
    expect(s.fee).toBe(withChange + 200n)
  })

  it("'max' sends every economical coin minus the fee, no change", () => {
    const s = btcSelectCoins(utxos, { amount: 'max', feeRate: 5, toScript, changeScript })
    expect(s.inputs.length).toBe(2)
    expect(s.change).toBe(0n)
    expect(s.fee).toBe(BigInt(Math.ceil(btcEstimateVsize(2, [22]) * 5)))
    expect(s.amount + s.fee).toBe(110_000n)
  })

  it('refuses amounts above the balance, dust amounts and silly fee rates, in words', () => {
    const o = { feeRate: 5, toScript, changeScript }
    expect(() => btcSelectCoins(utxos, { ...o, amount: 200_000n })).toThrow(/^Not enough BTC$/)
    expect(() => btcSelectCoins(utxos, { ...o, amount: 109_999n })).toThrow('Not enough BTC to cover the fee')
    expect(() => btcSelectCoins(utxos, { ...o, amount: 293n })).toThrow(/at least 0\.00000294 BTC \(294 sat\)/)
    expect(btcSelectCoins(utxos, { ...o, amount: 294n }).amount).toBe(294n)
    expect(() => btcSelectCoins(utxos, { ...o, amount: 545n, toScript: btcOutputScript('1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN2', false) })).toThrow(/546 sat/)
    expect(() => btcSelectCoins(utxos, { ...o, amount: 0n })).toThrow('The amount must be more than zero')
    expect(() => btcSelectCoins([{ txid: txidOf(2), vout: 0, value: 300n }], { ...o, amount: 'max' })).toThrow('Not enough BTC to cover the fee')
    for (const feeRate of [0.5, 0, -1, 6000, NaN, Infinity]) expect(() => btcSelectCoins(utxos, { ...o, feeRate, amount: 1000n })).toThrow(/sat\/vB/)
  })
})

describe('btc signing (offline)', () => {
  const { key, address } = deriveBtc(seed, false)
  const pub = secp256k1.getPublicKey(key, true)
  const utxos: BtcUtxo[] = [
    { txid: txidOf(0xaa), vout: 1, value: 60_000n },
    { txid: '01' + 'bb'.repeat(31), vout: 0, value: 50_000n }
  ]
  const sel = btcSelectCoins(utxos, { amount: 80_000n, feeRate: 5, toScript: btcOutputScript(P2WPKH_OTHER, false), changeScript: btcOutputScript(address, false) })
  const p: BtcPrepared = { from: address, to: P2WPKH_OTHER, feeRate: 5, ...sel }

  it('the signed hex parses back to exactly the prepared outputs, fee and inputs; signatures verify', () => {
    const { hex, txid } = btcSign(MAIN, key, p)
    const tx = Transaction.fromRaw(fromHex(hex))
    expect(tx.id).toBe(txid)
    expect(tx.outputsLength).toBe(2)
    expect(tx.getOutputAddress(0, NETWORK)).toBe(P2WPKH_OTHER)
    expect(tx.getOutput(0).amount).toBe(80_000n)
    expect(tx.getOutputAddress(1, NETWORK)).toBe(address)
    expect(tx.getOutput(1).amount).toBe(p.change)
    const outSum = tx.getOutput(0).amount! + tx.getOutput(1).amount!
    expect(110_000n - outSum).toBe(p.fee)
    // the estimate is an upper bound, so the real rate is never below the requested one
    expect(tx.vsize).toBeLessThanOrEqual(btcEstimateVsize(2, [22, 22]))
    expect(Number(p.fee) / tx.vsize).toBeGreaterThanOrEqual(5)
    for (let i = 0; i < tx.inputsLength; i++) {
      const inp = tx.getInput(i)
      expect(toHex(inp.txid!)).toBe(utxos[i].txid)
      expect(inp.index).toBe(utxos[i].vout)
      expect(inp.sequence).toBe(BTC_RBF_SEQUENCE)
      const [sig, wpub] = inp.finalScriptWitness!
      expect(toHex(wpub)).toBe(toHex(pub))
      expect(sig[sig.length - 1]).toBe(SigHash.ALL)
      // BIP143: the signature commits to the spent amount, so a lying API cannot make us overpay
      const scriptCode = p2pkh(pub).script
      const der = sig.slice(0, -1)
      expect(secp256k1.verify(der, tx.preimageWitnessV0(i, scriptCode, SigHash.ALL, utxos[i].value), pub, { prehash: false, format: 'der' })).toBe(true)
      expect(secp256k1.verify(der, tx.preimageWitnessV0(i, scriptCode, SigHash.ALL, utxos[i].value + 1n), pub, { prehash: false, format: 'der' })).toBe(false)
    }
  })

  it('no change output when change is zero', () => {
    const max = btcSelectCoins(utxos, { amount: 'max', feeRate: 3, toScript: btcOutputScript(P2TR, false), changeScript: btcOutputScript(address, false) })
    const { hex } = btcSign(MAIN, key, { from: address, to: P2TR, feeRate: 3, ...max })
    const tx = Transaction.fromRaw(fromHex(hex))
    expect(tx.outputsLength).toBe(1)
    expect(tx.getOutputAddress(0, NETWORK)).toBe(P2TR)
    expect(tx.getOutput(0).amount).toBe(max.amount)
  })

  it('refuses a prepared transfer that does not add up, the wrong key or the wrong network', () => {
    expect(() => btcSign(MAIN, key, { ...p, fee: p.fee + 1n })).toThrow(/do not add up/)
    expect(() => btcSign(MAIN, key, { ...p, amount: p.amount + 1n, change: p.change - 1n, fee: p.fee })).not.toThrow()
    expect(() => btcSign(MAIN, key, { ...p, change: 100n, fee: p.fee + p.change - 100n })).toThrow('Invalid change amount')
    expect(() => btcSign(MAIN, deriveBtc(mnemonicToSeedSync(MNEMONIC, 'other'), false).key, p)).toThrow('The key does not match the sender address')
    expect(() => btcSign(TEST, key, p)).toThrow(/on Bitcoin mainnet/)
    expect(() => btcSign(MAIN, key, { ...p, inputs: [utxos[0], utxos[0]], amount: 100_000n, change: 0n, fee: 20_000n })).toThrow(/listed twice/)
    expect(() => btcSign(MAIN, key, { ...p, inputs: [] })).toThrow()
  })
})

// ---- HTTP layer against a stubbed fetch --------------------------------------------------------------

type Handler = (url: string, init?: RequestInit) => Response | Promise<Response>
const json = (x: unknown, status = 200) => new Response(JSON.stringify(x), { status })
const text = (x: string, status = 200) => new Response(x, { status })
function stubFetch(h: Handler) {
  const f = vi.fn(async (url: string, init?: RequestInit) => h(String(url), init))
  vi.stubGlobal('fetch', f)
  return f
}

describe('btc API calls (stubbed fetch)', () => {
  afterEach(() => vi.unstubAllGlobals())
  const API = 'https://mempool.space/api'
  const { key, address } = deriveBtc(seed, false)
  const ownScript = toHex(btcOutputScript(address, false))
  const A = txidOf(0x0a), B = txidOf(0x0b), C = txidOf(0x0c)
  const routes: Record<string, unknown> = {
    '/v1/fees/recommended': { fastestFee: 12, halfHourFee: 8, hourFee: 5, economyFee: 2, minimumFee: 1 },
    [`/address/${address}/utxo`]: [
      { txid: A, vout: 0, value: 30_000, status: { confirmed: true } },
      { txid: B, vout: 1, value: 40_000, status: { confirmed: false } }, // our own unconfirmed change
      { txid: C, vout: 0, value: 70_000, status: { confirmed: false } } // someone else's, unconfirmed
    ],
    [`/tx/${B}`]: { vin: [{ prevout: { scriptpubkey: ownScript } }] },
    [`/tx/${C}`]: { vin: [{ prevout: { scriptpubkey: '0014' + '11'.repeat(20) } }] }
  }
  const api: Handler = (url) => {
    const path = url.slice(API.length)
    return path in routes ? json(routes[path]) : text('Not found', 404)
  }

  it('balance: confirmed amount and signed mempool delta', async () => {
    const f = stubFetch(() => json({ chain_stats: { funded_txo_sum: 150_000, spent_txo_sum: 50_000 }, mempool_stats: { funded_txo_sum: 0, spent_txo_sum: 20_000 } }))
    expect(await btcBalances(MAIN, VEC_MAIN.toUpperCase())).toEqual([{ id: 'BTC', symbol: 'BTC', decimals: 8, amount: 100_000n, pending: -20_000n }])
    expect(f.mock.calls[0][0]).toBe(`${API}/address/${VEC_MAIN}`)
    await expect(btcBalances(MAIN, VEC_TEST)).rejects.toThrow('This address is on Bitcoin testnet, but mainnet is selected')
  })

  it('fee rate: half-hour recommendation, never below 1 sat/vB', async () => {
    stubFetch(() => json({ halfHourFee: 8, minimumFee: 1 }))
    expect(await btcFeeRate(MAIN)).toBe(8)
    stubFetch(() => json({ halfHourFee: 0.4, minimumFee: 0.1 }))
    expect(await btcFeeRate(MAIN)).toBe(1)
  })

  it('prepare: confirmed coins + own unconfirmed change, half-hour fee, change back to the sender; then sign', async () => {
    stubFetch(api)
    const p = await btcPrepareTransfer(MAIN, { from: address, to: P2TR, amount: 50_000n })
    expect(p.feeRate).toBe(8)
    expect(p.inputs.map((i) => i.txid).sort()).toEqual([A, B])
    expect(p.fee).toBe(BigInt(Math.ceil(btcEstimateVsize(2, [34, 22]) * 8)))
    expect(p.change).toBe(70_000n - 50_000n - p.fee)
    expect(p.from).toBe(address)
    const tx = Transaction.fromRaw(fromHex(btcSign(MAIN, key, p).hex))
    expect(tx.getOutputAddress(0, NETWORK)).toBe(P2TR)
    expect(tx.getOutputAddress(1, NETWORK)).toBe(address)
  })

  it('prepare: explains unconfirmed incoming funds, a lack of funds and a wrong-network recipient', async () => {
    stubFetch(api)
    await expect(btcPrepareTransfer(MAIN, { from: address, to: P2TR, amount: 100_000n, feeRate: 2 })).rejects.toThrow('Some of the BTC is not confirmed by the network yet')
    await expect(btcPrepareTransfer(MAIN, { from: address, to: P2TR, amount: 69_990n, feeRate: 2 })).rejects.toThrow('Some of the BTC is not confirmed by the network yet')
    await expect(btcPrepareTransfer(MAIN, { from: address, to: P2TR, amount: 500_000n, feeRate: 2 })).rejects.toThrow(/^Not enough BTC$/)
    await expect(btcPrepareTransfer(MAIN, { from: address, to: VEC_TEST, amount: 1000n })).rejects.toThrow('This recipient address is on Bitcoin testnet, but mainnet is selected')
    await expect(btcPrepareTransfer(MAIN, { from: address, to: 'bc1qnotanaddress', amount: 1000n })).rejects.toThrow('Invalid Bitcoin recipient address')
    await expect(btcPrepareTransfer(MAIN, { from: address, to: P2TR, amount: 1000n, feeRate: 0.2 })).rejects.toThrow(/sat\/vB/)
    const max = await btcPrepareTransfer(MAIN, { from: address, to: P2TR, amount: 'max', feeRate: 2 })
    expect(max.amount + max.fee).toBe(70_000n) // foreign unconfirmed coin left alone
  })

  const signed = btcSign(MAIN, key, { from: address, to: P2WPKH_OTHER, amount: 20_000n, fee: 1_000n, feeRate: 5, change: 9_000n, inputs: [{ txid: A, vout: 0, value: 30_000n }] })

  it('broadcast: POSTs the hex, checks the returned txid, treats "already known" as success', async () => {
    const f = stubFetch(() => text(signed.txid))
    expect(await btcBroadcast(MAIN, signed.hex)).toBe(signed.txid)
    const [url, init] = f.mock.calls[0]
    expect(url).toBe(`${API}/tx`)
    expect(init?.method).toBe('POST')
    expect(init?.body).toBe(signed.hex)
    expect(init?.signal).toBeInstanceOf(AbortSignal)
    stubFetch(() => text('sendrawtransaction RPC error: {"code":-27,"message":"Transaction already in block chain"}', 400))
    expect(await btcBroadcast(MAIN, signed.hex)).toBe(signed.txid)
    stubFetch(() => text(txidOf(9)))
    await expect(btcBroadcast(MAIN, signed.hex)).rejects.toThrow('different transaction ID')
  })

  it('broadcast: rejections are explained in words; garbage is refused before any request', async () => {
    stubFetch(() => text('sendrawtransaction RPC error: {"code":-26,"message":"min relay fee not met, 100 < 141"}', 400))
    await expect(btcBroadcast(MAIN, signed.hex)).rejects.toThrow('The fee is too low')
    stubFetch(() => text('sendrawtransaction RPC error: {"code":-25,"message":"bad-txns-inputs-missingorspent"}', 400))
    await expect(btcBroadcast(MAIN, signed.hex)).rejects.toThrow('already spent')
    const f = stubFetch(() => text('x', 503))
    await expect(btcBroadcast(MAIN, signed.hex)).rejects.toThrow('Could not reach the Bitcoin network')
    expect(f).toHaveBeenCalledTimes(2)
    const g = stubFetch(() => text('x'))
    await expect(btcBroadcast(MAIN, 'zz')).rejects.toThrow('Damaged transaction')
    await expect(btcBroadcast(MAIN, '0200')).rejects.toThrow('Damaged transaction')
    expect(g).not.toHaveBeenCalled()
  })

  it('status: confirmed, pending, unknown, and failed when a coin was spent by another transaction', async () => {
    stubFetch(() => json({ confirmed: true, block_height: 1 }))
    expect(await btcStatus(MAIN, signed.txid)).toBe('confirmed')
    stubFetch(() => json({ confirmed: false }))
    expect(await btcStatus(MAIN, signed.txid)).toBe('pending')
    stubFetch(() => text('Transaction not found', 404))
    expect(await btcStatus(MAIN, signed.txid)).toBe('pending')
    stubFetch((url) => (url.endsWith(`/tx/${A}/outspend/0`) ? json({ spent: true, txid: txidOf(0xee) }) : text('Transaction not found', 404)))
    expect(await btcStatus(MAIN, signed.txid, signed.hex)).toBe('failed')
    stubFetch((url) => (url.endsWith(`/tx/${A}/outspend/0`) ? json({ spent: false }) : text('Transaction not found', 404)))
    expect(await btcStatus(MAIN, signed.txid, signed.hex)).toBe('pending')
    await expect(btcStatus(MAIN, 'nope')).rejects.toThrow()
  })

  it('explorer links', () => {
    expect(btcExplorer(MAIN, A)).toBe(`https://mempool.space/tx/${A}`)
    expect(btcExplorer(TEST, A)).toBe(`https://mempool.space/testnet4/tx/${A}`)
    expect(btcExplorer({ testnet: true, api: 'https://mempool.space/signet/api' }, A)).toBe(`https://mempool.space/signet/tx/${A}`)
  })
})

// ---- live, read-only ---------------------------------------------------------------------------------

const T4_API = 'https://mempool.space/testnet4/api'
const online = await fetch(`${T4_API}/blocks/tip/height`, { signal: AbortSignal.timeout(10_000) }).then((r) => r.ok, () => false)

describe.skipIf(!online)('btc testnet4 via mempool.space (live, read-only)', () => {
  it('balance of the BIP84 test-vector address', async () => {
    const [b] = await btcBalances(TEST, VEC_TEST)
    expect(b).toMatchObject({ id: 'BTC', symbol: 'BTC', decimals: 8 })
    expect(typeof b.amount).toBe('bigint')
    expect(b.amount).toBeGreaterThanOrEqual(0n)
    expect(typeof b.pending).toBe('bigint')
  })

  it('recommended fee rate is a sane number', async () => {
    const r = await btcFeeRate(TEST)
    expect(r).toBeGreaterThanOrEqual(1)
    expect(r).toBeLessThan(5000)
  })

  it('status of a mined transaction and of an unknown one', async () => {
    // a few blocks deep: the tip itself can be newer than the API's transaction index
    const get = (path: string) => fetch(`${T4_API}${path}`, { signal: AbortSignal.timeout(20_000) }).then((r) => (r.ok ? r.text() : Promise.reject(new Error(`HTTP ${r.status} ${path}`))))
    const height = Number(await get('/blocks/tip/height'))
    const hash = (await get(`/block-height/${height - 6}`)).trim()
    const txids = JSON.parse(await get(`/block/${hash}/txids`))
    expect(await btcStatus(TEST, txids[0])).toBe('confirmed')
    expect(await btcStatus(TEST, txidOf(0x5a))).toBe('pending')
  })

  it("prepare 'max' from the test-vector address to itself: a coherent plan or a clear English error of the wallet's own (never signed)", async () => {
    try {
      const p = await btcPrepareTransfer(TEST, { from: VEC_TEST, to: VEC_TEST, amount: 'max' })
      expect(p.inputs.length).toBeGreaterThan(0)
      expect(p.inputs.reduce((s, i) => s + i.value, 0n)).toBe(p.amount + p.fee + p.change)
      expect(p.change).toBe(0n)
      expect(Number(p.fee)).toBeGreaterThanOrEqual(Math.ceil(btcEstimateVsize(p.inputs.length, [22]) * p.feeRate))
    } catch (e) {
      // one of the wallet's own messages, never a bare network or library error
      expect((e as Error).message).toMatch(/^(Not enough BTC|Some of the BTC is not confirmed|The amount is too small|Too many small coins|The Bitcoin server|Bitcoin network fees are above|The fee rate must be)/)
    }
  })
})
