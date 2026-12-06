// Tron: offline vectors (address derivation, protobuf bytes compared with transactions a java-tron
// node built, signatures) and read-only checks against the Nile testnet, skipped when it is unreachable.
// Nothing here can spend funds: the only broadcast is from a fresh random key whose account does not
// exist, and the test expects the node to refuse it for exactly that reason.
import { describe, expect, it } from 'vitest'
import { secp256k1 } from '@noble/curves/secp256k1.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { mnemonicToSeedSync } from '@scure/bip39'
import { fromHex, toHex, utf8 } from '../src/bytes'
import {
  decodeTronRaw,
  decodeTrc20Transfer,
  deriveTron,
  encodeTronRaw,
  isTronAddress,
  TRON_PATH,
  TRON_TOKENS,
  tronAddressFromPublicKey,
  tronAddressToBytes,
  tronBalances,
  tronBandwidth,
  tronBroadcast,
  tronExplorer,
  tronLatestBlock,
  tronPrepareTransfer,
  tronSign,
  tronSigner,
  tronStatus,
  trc20TransferData,
  verifyTronPrepared,
  type TronNet,
  type TronPrepared
} from '../src/tron/index'

const MNEMONIC = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
// Published vector: LedgerHQ/app-tron README, section "Test seed" (https://github.com/LedgerHQ/app-tron):
// for this mnemonic the first private key is b5a4cea2...9a28 and the address TUEZSdKsoDHQMeZwihtdoBiN46zxhGWYdH.
// The Ledger Tron app, TronLink and Trust Wallet derive the first account at m/44'/195'/0'/0/0.
const VECTOR = { address: 'TUEZSdKsoDHQMeZwihtdoBiN46zxhGWYdH', key: 'b5a4cea271ff424d7c31dc12a3e43e401df7a40d7412a15750f3f0b6b5449a28', hex: '41c8599111f29c1e1e061265b4af93ea1f274ad78a' }
const SECOND = 'TSeJkUh4Qv67VNFwY8LaAxERygNdy6NQZK' // same seed, m/44'/195'/0'/0/1
const MAIN_USDT = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t'
const NILE_USDT = 'TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf'
const NILE: TronNet = { testnet: true }

// Built by a Nile java-tron node (/wallet/createtransaction and /wallet/triggersmartcontract, 2026-11-12).
// They were never signed or broadcast; they pin our protobuf bytes to the node's.
const NODE_TRX = {
  refBlockBytes: 'a732',
  refBlockHash: 'bfd099d3aca8c385',
  expiration: 1794510099000,
  timestamp: 1794510041919,
  rawDataHex:
    '0a02a7322208bfd099d3aca8c38540b8a48c899d345a67080112630a2d747970652e676f6f676c65617069732e636f6d2f70726f746f636f6c2e5472616e73666572436f6e747261637412320a1541c8599111f29c1e1e061265b4af93ea1f274ad78a121541b6e708a39781c96bd399c7657780ff9fe9f052a818c0843d70bfe688899d34',
  txID: '8587c2ce7b8732b64c43f4366ee14dd727a56ca2602776285516f83ef64e7171'
}
const NODE_TRC20 = {
  refBlockBytes: 'a733',
  refBlockHash: 'ba2c773270a52bd8',
  expiration: 1794510102000,
  timestamp: 1794510042567,
  feeLimit: 30_000_000n,
  data: 'a9059cbb000000000000000000000000b6e708a39781c96bd399c7657780ff9fe9f052a8000000000000000000000000000000000000000000000000000000000016e360',
  rawDataHex:
    '0a02a7332208ba2c773270a52bd840f0bb8c899d345aae01081f12a9010a31747970652e676f6f676c65617069732e636f6d2f70726f746f636f6c2e54726967676572536d617274436f6e747261637412740a1541c8599111f29c1e1e061265b4af93ea1f274ad78a121541eca9bc828a3005b9a3b909f2cc5c2a54794de05f2244a9059cbb000000000000000000000000b6e708a39781c96bd399c7657780ff9fe9f052a8000000000000000000000000000000000000000000000000000000000016e36070c7eb88899d3490018087a70e',
  txID: '88784652714782cf480e1fc82e2c163a891d8567002a0c732d61b4bac0d0efe4'
}
// A constant call the node built without fee_limit: valid protobuf, but never something we sign.
const NODE_NO_FEE_LIMIT =
  '0a02a68d2208ddf21926009da8dd40a089ee889d345a6d081f12690a31747970652e676f6f676c65617069732e636f6d2f70726f746f636f6c2e54726967676572536d617274436f6e747261637412340a1541c8599111f29c1e1e061265b4af93ea1f274ad78a121541eca9bc828a3005b9a3b909f2cc5c2a54794de05f220495d89b4170cbccea889d34'

const seed = mnemonicToSeedSync(MNEMONIC, '')
const fresh = () => tronAddressFromPublicKey(secp256k1.getPublicKey(secp256k1.utils.randomSecretKey(), false))

const trxPrepared = (): TronPrepared => ({ from: VECTOR.address, to: SECOND, assetId: 'TRX', amount: 1_000_000n, rawDataHex: NODE_TRX.rawDataHex, txID: NODE_TRX.txID, estimatedFee: 0n, activatesRecipient: false })
const trc20Prepared = (): TronPrepared => ({ from: VECTOR.address, to: SECOND, assetId: NILE_USDT, amount: 1_500_000n, rawDataHex: NODE_TRC20.rawDataHex, txID: NODE_TRC20.txID, feeLimit: NODE_TRC20.feeLimit, estimatedFee: 0n, activatesRecipient: false })
/** Same transfer with rawDataHex replaced and txID recomputed, so only the body check can catch it. */
const withRaw = (p: TronPrepared, hex: string): TronPrepared => ({ ...p, rawDataHex: hex, txID: toHex(sha256(fromHex(hex))) })

describe('tron keys and addresses', () => {
  it('derives the published address of the BIP39 test mnemonic', () => {
    expect(TRON_PATH).toBe("m/44'/195'/0'/0/0")
    const k = deriveTron(seed)
    expect(k.address).toBe(VECTOR.address)
    expect(toHex(k.key)).toBe(VECTOR.key)
    expect(toHex(tronAddressToBytes(VECTOR.address))).toBe(VECTOR.hex)
    expect(toHex(tronAddressToBytes(MAIN_USDT))).toBe('41a614f803b6fd780986a42c78ec9c7f77e6ded13c')
    expect(tronAddressFromPublicKey(secp256k1.getPublicKey(k.key, true))).toBe(VECTOR.address)
    expect(() => deriveTron(new Uint8Array(32))).toThrow() // entropy instead of a seed
  })

  it('address validation', () => {
    for (const a of [VECTOR.address, SECOND, MAIN_USDT, NILE_USDT]) expect(isTronAddress(a)).toBe(true)
    const bad = [
      '',
      'TUEZSdKsoDHQMeZwihtdoBiN46zxhGWYdJ', // last character changed: checksum fails
      'TUEZSdKsoDHQMeZwihtdoBiN46zxhGWYd', // too short
      'TUEZSdKsoDHQMeZwihtdoBiN46zxhGWYdHH', // too long
      'tUEZSdKsoDHQMeZwihtdoBiN46zxhGWYdH',
      ' TUEZSdKsoDHQMeZwihtdoBiN46zxhGWYdH',
      'TUEZSdKsoDHQMeZwihtdoBiN46zxhGWYd0', // 0 is not base58
      VECTOR.hex, // hex form is not accepted in the UI
      '0xc8599111f29c1e1e061265b4af93ea1f274ad78a',
      '1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa', // valid base58check, Bitcoin prefix
      'So11111111111111111111111111111111111111112'
    ]
    for (const a of bad) expect(isTronAddress(a), a).toBe(false)
    expect(isTronAddress(undefined as any)).toBe(false)
    expect(isTronAddress(123 as any)).toBe(false)
  })

  it('tokens and explorer links', () => {
    expect(TRON_TOKENS(false)).toEqual([{ id: MAIN_USDT, symbol: 'USDT', decimals: 6 }])
    expect(TRON_TOKENS(true)).toEqual([{ id: NILE_USDT, symbol: 'USDT', decimals: 6 }])
    TRON_TOKENS(false)[0].decimals = 0
    expect(TRON_TOKENS(false)[0].decimals).toBe(6)
    expect(tronExplorer({ testnet: false }, 'ab')).toBe('https://tronscan.org/#/transaction/ab')
    expect(tronExplorer(NILE, 'ab')).toBe('https://nile.tronscan.org/#/transaction/ab')
  })
})

describe('tron transactions (offline)', () => {
  it('TRX transfer: our bytes equal the node-built ones, decode back, txID = sha256(raw_data)', () => {
    const raw = encodeTronRaw({
      refBlockBytes: fromHex(NODE_TRX.refBlockBytes),
      refBlockHash: fromHex(NODE_TRX.refBlockHash),
      expiration: NODE_TRX.expiration,
      timestamp: NODE_TRX.timestamp,
      contract: { type: 'TransferContract', owner: VECTOR.address, to: SECOND, amount: 1_000_000n }
    })
    expect(toHex(raw)).toBe(NODE_TRX.rawDataHex)
    expect(toHex(sha256(raw))).toBe(NODE_TRX.txID)
    const d = decodeTronRaw(raw)
    expect(d.contract).toEqual({ type: 'TransferContract', owner: VECTOR.address, to: SECOND, amount: 1_000_000n })
    expect([toHex(d.refBlockBytes), toHex(d.refBlockHash), d.expiration, d.timestamp, d.feeLimit]).toEqual([NODE_TRX.refBlockBytes, NODE_TRX.refBlockHash, NODE_TRX.expiration, NODE_TRX.timestamp, undefined])
    expect(tronBandwidth(raw)).toBe(3 + raw.length + 67 + 64) // tag + 2-byte length + raw_data, signature field, 64 reserved for the result
  })

  it('TRC20 transfer: our bytes equal the node-built ones, decode back, call data round trip', () => {
    const data = trc20TransferData(SECOND, 1_500_000n)
    expect(toHex(data)).toBe(NODE_TRC20.data)
    expect(decodeTrc20Transfer(data)).toEqual({ to: SECOND, amount: 1_500_000n })
    const raw = encodeTronRaw({
      refBlockBytes: fromHex(NODE_TRC20.refBlockBytes),
      refBlockHash: fromHex(NODE_TRC20.refBlockHash),
      expiration: NODE_TRC20.expiration,
      timestamp: NODE_TRC20.timestamp,
      feeLimit: NODE_TRC20.feeLimit,
      contract: { type: 'TriggerSmartContract', owner: VECTOR.address, contract: NILE_USDT, data }
    })
    expect(toHex(raw)).toBe(NODE_TRC20.rawDataHex)
    expect(toHex(sha256(raw))).toBe(NODE_TRC20.txID)
    const d = decodeTronRaw(raw)
    expect(d.feeLimit).toBe(30_000_000n)
    expect(d.contract.type).toBe('TriggerSmartContract')
    if (d.contract.type === 'TriggerSmartContract') {
      expect(d.contract.owner).toBe(VECTOR.address)
      expect(d.contract.contract).toBe(NILE_USDT)
      expect(toHex(d.contract.data)).toBe(NODE_TRC20.data)
    }
  })

  it('signs offline; the signature verifies and recovers the owner address', () => {
    const { key } = deriveTron(seed)
    const pub = secp256k1.getPublicKey(key, false)
    for (const p of [trxPrepared(), trc20Prepared()]) {
      const { signature, txID } = tronSign(key, p)
      expect(txID).toBe(p.txID)
      expect(signature).toMatch(/^[0-9a-f]{128}(1b|1c)$/)
      const sig = fromHex(signature)
      expect(secp256k1.verify(sig.subarray(0, 64), fromHex(txID), pub, { prehash: false })).toBe(true)
      const rec = Uint8Array.of(sig[64] - 27, ...sig.subarray(0, 64))
      expect(tronAddressFromPublicKey(secp256k1.recoverPublicKey(rec, fromHex(txID), { prehash: false }))).toBe(VECTOR.address)
      expect(tronSigner(txID, signature)).toBe(VECTOR.address)
      expect(tronSign(key, p).signature).toBe(signature) // RFC 6979: deterministic
    }
  })

  it('refuses to sign anything but the transfer it describes', () => {
    const { key } = deriveTron(seed)
    const trx = trxPrepared()
    const trc = trc20Prepared()
    const cases: TronPrepared[] = [
      { ...trx, amount: 2_000_000n },
      { ...trx, to: VECTOR.address },
      { ...trx, txID: NODE_TRC20.txID },
      { ...trx, txID: trx.txID.toUpperCase() },
      { ...trx, rawDataHex: trx.rawDataHex + '00' },
      { ...trx, assetId: NILE_USDT },
      { ...trx, feeLimit: 1n },
      withRaw(trx, NODE_TRC20.rawDataHex),
      withRaw(trx, trx.rawDataHex + '5202abcd'), // memo (field 10) appended
      { ...trc, amount: 1n },
      { ...trc, to: fresh() },
      { ...trc, assetId: MAIN_USDT },
      { ...trc, assetId: 'TRX' },
      { ...trc, feeLimit: 30_000_001n },
      { ...trc, feeLimit: undefined },
      withRaw(trc, NODE_NO_FEE_LIMIT)
    ]
    for (const p of cases) expect(() => tronSign(key, p), JSON.stringify(p, (_, v) => (typeof v === 'bigint' ? `${v}n` : v))).toThrow()
    const other = deriveTron(mnemonicToSeedSync(MNEMONIC, 'another passphrase'))
    expect(() => tronSign(other.key, trx)).toThrow('The key does not belong to the sender address')
  })

  it('broadcast refuses, before any request, a body that does not match or a signature from another key', async () => {
    const net: TronNet = { testnet: true, api: 'http://127.0.0.1:9' }
    const { key } = deriveTron(seed)
    const p = trxPrepared()
    const { signature } = tronSign(key, p)
    await expect(tronBroadcast(net, { ...p, amount: 5n }, signature)).rejects.toThrow('does not match')
    const rec = secp256k1.sign(fromHex(p.txID), deriveTron(mnemonicToSeedSync(MNEMONIC, 'x')).key, { prehash: false, format: 'recovered' })
    await expect(tronBroadcast(net, p, toHex(Uint8Array.of(...rec.subarray(1), 27 + rec[0])))).rejects.toThrow('The signature is not from the sender address')
    await expect(tronBroadcast(net, p, signature.slice(0, -2) + '05')).rejects.toThrow('Invalid signature')
  })

  it('the decoder accepts only what the encoder produces', () => {
    const hex = NODE_TRX.rawDataHex
    const at = hex.indexOf('5a67') // contract (field 11), 0x67 bytes
    const contract = hex.slice(at, at + 4 + 0x67 * 2)
    const variants = {
      twoContracts: hex.slice(0, at) + contract + contract + hex.slice(at + contract.length),
      permissionId: hex.slice(0, at) + '5a69' + contract.slice(4) + '2802' + hex.slice(at + contract.length),
      memo: hex + '5202abcd',
      refBlockNum: hex + '1801', // field 3
      truncated: hex.slice(0, -2),
      noFeeLimit: NODE_NO_FEE_LIMIT
    }
    for (const [name, v] of Object.entries(variants)) expect(() => decodeTronRaw(fromHex(v)), name).toThrow()
    expect(() => decodeTrc20Transfer(fromHex('095ea7b3' + NODE_TRC20.data.slice(8)))).toThrow() // approve, not transfer
    expect(() => decodeTrc20Transfer(fromHex(NODE_TRC20.data + '00'))).toThrow()
  })

  it('prepare rejects bad input before touching the network', async () => {
    const net: TronNet = { testnet: true, api: 'http://127.0.0.1:9' }
    const base = { from: VECTOR.address, to: SECOND, assetId: 'TRX', amount: 1n }
    await expect(tronPrepareTransfer(net, { ...base, to: 'T123' })).rejects.toThrow('Invalid recipient address')
    await expect(tronPrepareTransfer(net, { ...base, from: 'x' })).rejects.toThrow('Invalid sender address')
    await expect(tronPrepareTransfer(net, { ...base, to: VECTOR.address })).rejects.toThrow('your own address')
    await expect(tronPrepareTransfer(net, { ...base, amount: 0n })).rejects.toThrow('greater than zero')
    await expect(tronPrepareTransfer(net, { ...base, assetId: MAIN_USDT })).rejects.toThrow('not supported') // mainnet token on Nile
    await expect(tronPrepareTransfer(net, { ...base, assetId: NILE_USDT, to: NILE_USDT })).rejects.toThrow('token contract address')
  })
})

const online = await fetch('https://nile.trongrid.io/wallet/getnowblock', { method: 'POST', body: '{}', signal: AbortSignal.timeout(10_000) }).then(
  (r) => r.ok,
  () => false
)
const nile = async (path: string, body: unknown) => (await fetch(`https://nile.trongrid.io${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(15_000) })).json() as Promise<any>

describe.skipIf(!online)('tron on Nile (read-only)', () => {
  it('latest block gives the reference block fields', async () => {
    const b = await tronLatestBlock(NILE)
    expect(b.number).toBeGreaterThan(72_000_000)
    expect(toHex(b.refBlockBytes)).toBe(b.id.slice(12, 16))
    expect(toHex(b.refBlockHash)).toBe(b.id.slice(16, 32))
  })

  it('balances: TRX first, then USDT; an address without an account gives zeros', async () => {
    const b = await tronBalances(NILE, VECTOR.address)
    expect(b.map((x) => [x.id, x.symbol, x.decimals])).toEqual([['TRX', 'TRX', 6], [NILE_USDT, 'USDT', 6]])
    for (const x of b) expect(typeof x.amount === 'bigint' && x.amount >= 0n).toBe(true)
    expect((await tronBalances(NILE, fresh())).map((x) => x.amount)).toEqual([0n, 0n])
  })

  it('a node builds the same bytes as we do for the same header', async (ctx) => {
    const [trx, usdt] = await tronBalances(NILE, VECTOR.address)
    if (trx.amount < 1n || usdt.amount < 1n) ctx.skip()
    const to = fresh()
    const t = await nile('/wallet/createtransaction', { owner_address: VECTOR.address, to_address: to, amount: 1, visible: true })
    const header = (r: any) => ({ refBlockBytes: fromHex(r.ref_block_bytes), refBlockHash: fromHex(r.ref_block_hash), expiration: r.expiration, timestamp: r.timestamp })
    expect(toHex(encodeTronRaw({ ...header(t.raw_data), contract: { type: 'TransferContract', owner: VECTOR.address, to, amount: 1n } }))).toBe(t.raw_data_hex)
    const data = trc20TransferData(to, 1n)
    const c = await nile('/wallet/triggersmartcontract', { owner_address: VECTOR.address, contract_address: NILE_USDT, function_selector: 'transfer(address,uint256)', parameter: toHex(data.subarray(4)), fee_limit: 20_000_000, call_value: 0, visible: true })
    const raw = encodeTronRaw({ ...header(c.transaction.raw_data), feeLimit: 20_000_000n, contract: { type: 'TriggerSmartContract', owner: VECTOR.address, contract: NILE_USDT, data } })
    expect(toHex(raw)).toBe(c.transaction.raw_data_hex)
    expect(toHex(sha256(raw))).toBe(c.transaction.txID)
  })

  it('TRC20 prepare: energy estimate, fee limit, and the bytes are exactly our transfer', async (ctx) => {
    const [, usdt] = await tronBalances(NILE, VECTOR.address)
    if (usdt.amount < 1n) ctx.skip()
    const to = fresh()
    const p = await tronPrepareTransfer(NILE, { from: VECTOR.address, to, assetId: NILE_USDT, amount: 1n })
    expect(p.energy).toBeGreaterThan(5_000)
    expect(p.feeLimit! > 0n).toBe(true)
    expect(p.activatesRecipient).toBe(false)
    expect(p.estimatedFee >= 0n).toBe(true)
    expect(p.bandwidth).toBeGreaterThan(300)
    const { decoded } = verifyTronPrepared(p)
    expect(decoded.feeLimit).toBe(p.feeLimit)
    expect(decoded.expiration).toBe(p.expiration)
    expect(decoded.contract.type === 'TriggerSmartContract' && decodeTrc20Transfer(decoded.contract.data)).toEqual({ to, amount: 1n })
  })

  it('TRX prepare to a new address marks activation and includes its fee', async (ctx) => {
    const [trx] = await tronBalances(NILE, VECTOR.address)
    if (trx.amount < 2_000_000n) ctx.skip()
    const p = await tronPrepareTransfer(NILE, { from: VECTOR.address, to: fresh(), assetId: 'TRX', amount: 1n })
    expect(p.activatesRecipient).toBe(true)
    expect(p.estimatedFee >= 1_000_000n).toBe(true)
    expect(p.feeLimit).toBeUndefined()
    verifyTronPrepared(p)
    await expect(tronPrepareTransfer(NILE, { from: VECTOR.address, to: fresh(), assetId: 'TRX', amount: trx.amount + 1n })).rejects.toThrow('Not enough TRX')
    await expect(tronPrepareTransfer(NILE, { from: fresh(), to: VECTOR.address, assetId: 'TRX', amount: 1n })).rejects.toThrow('not activated')
  })

  it('a signed transfer from a key with no account is refused for that reason, not for format, signature or reference block', async () => {
    const key = secp256k1.utils.randomSecretKey()
    const from = tronAddressFromPublicKey(secp256k1.getPublicKey(key, false))
    const to = fresh()
    const b = await tronLatestBlock(NILE)
    const raw = encodeTronRaw({ refBlockBytes: b.refBlockBytes, refBlockHash: b.refBlockHash, expiration: b.timestamp + 60_000, timestamp: Date.now(), contract: { type: 'TransferContract', owner: from, to, amount: 1n } })
    const p: TronPrepared = { from, to, assetId: 'TRX', amount: 1n, rawDataHex: toHex(raw), txID: toHex(sha256(raw)), estimatedFee: 0n, activatesRecipient: true }
    const { signature } = tronSign(key, p)
    await expect(tronBroadcast(NILE, p, signature)).rejects.toThrow('not activated')
  })

  it('status: a solidified transfer is confirmed, an unknown one pending, an expired one failed; bandwidth matches the chain', async () => {
    const blk = await nile('/walletsolidity/getnowblock', {})
    const tx = (blk.transactions || []).find((t: any) => t.ret?.[0]?.contractRet === 'SUCCESS' && t.signature?.length === 1)
    if (tx) {
      expect(await tronStatus(NILE, tx.txID)).toBe('confirmed')
      const r = (await nile('/walletsolidity/gettransactioninfobyid', { value: tx.txID })).receipt || {}
      // net_usage when paid with bandwidth points, net_fee = bytes * 1000 sun when burned; creating an account bills a flat 0.1 TRX instead.
      const used = r.net_usage ?? (r.net_fee && r.net_fee !== 100_000 ? r.net_fee / 1000 : undefined)
      if (used !== undefined) expect(tronBandwidth(fromHex(tx.raw_data_hex))).toBe(used)
    }
    const unknown = toHex(sha256(utf8(`not a transaction ${Date.now()}`)))
    expect(await tronStatus(NILE, unknown)).toBe('pending')
    expect(await tronStatus(NILE, unknown, Date.now() - 3_600_000)).toBe('failed')
  })
})
