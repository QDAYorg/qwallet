import { describe, expect, it } from 'vitest'
import { ed25519 } from '@noble/curves/ed25519.js'
import { mnemonicToSeedSync } from '@scure/bip39'
import { Address, beginCell, Cell, contractAddress, loadMessage, loadMessageRelaxed, storeStateInit } from '@ton/core'
import { deriveEd25519Path, keyPairFromSeed } from '@ton/crypto'
import { slip10, toHex, fromHex } from '../src/index'
import {
  deriveTon,
  isTonAddress,
  JETTON_FORWARD_TON,
  JETTON_TRANSFER_OP,
  TON_FEE_FALLBACK,
  TON_FEE_FALLBACK_DEPLOY,
  TON_PATH,
  TON_SEND_MODE,
  TON_SUBWALLET_ID,
  TON_TOKENS,
  tonAddressFromPub,
  tonBalances,
  tonExplorer,
  tonJettonTransferBody,
  tonParseAddress,
  tonPrepareTransfer,
  tonSign,
  tonStateInit,
  tonStatus,
  type TonNet,
  type TonPrepared
} from '../src/ton'

const ABANDON = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
// computed here with two independent SLIP-0010 / ed25519 implementations (see the first test); no published vector found
const ABANDON_MAINNET = 'UQAzWZa6nM5mJev91wGc7VCSfBoIsYRqKJpV78N8Add9-RKY'
const ABANDON_TESTNET = '0QAzWZa6nM5mJev91wGc7VCSfBoIsYRqKJpV78N8Add9-akS'

// Vectors from trustwallet/wallet-core (swift/Tests/Blockchains/TheOpenNetworkTests.swift, rust/tw_tests/tests/chains/ton).
// Their keys are published test keys; the two signed messages were broadcast by Trust Wallet (tonscan tx links in that file).
const TW = {
  addrKey: '63474e5fe9511f1526a50567ce142befc343e71a49b865ac3908f58667319cb8',
  addr: 'UQBm--PFwDv1yCeS-QTJ-L8oiUpqo9IT1BwgVptlSq3ts4DV',
  stateInitPub: 'f229a9371fa7c2108b3d90ea22c9be705ff5d0cfeaee9cbb9366ff0171579357',
  stateInit:
    'te6cckECFgEAAwQAAgE0AQIBFP8A9KQT9LzyyAsDAFEAAAAAKamjF/IpqTcfp8IQiz2Q6iLJvnBf9dDP6u6cu5Nm/wFxV5NXQAIBIAQFAgFIBgcE+PKDCNcYINMf0x/THwL4I7vyZO1E0NMf0x/T//QE0VFDuvKhUVG68qIF+QFUEGT5EPKj+AAkpMjLH1JAyx9SMMv/UhD0AMntVPgPAdMHIcAAn2xRkyDXSpbTB9QC+wDoMOAhwAHjACHAAuMAAcADkTDjDQOkyMsfEssfy/8ICQoLAubQAdDTAyFxsJJfBOAi10nBIJJfBOAC0x8hghBwbHVnvSKCEGRzdHK9sJJfBeAD+kAwIPpEAcjKB8v/ydDtRNCBAUDXIfQEMFyBAQj0Cm+hMbOSXwfgBdM/yCWCEHBsdWe6kjgw4w0DghBkc3RyupJfBuMNDA0CASAODwBu0gf6ANTUIvkABcjKBxXL/8nQd3SAGMjLBcsCIs8WUAX6AhTLaxLMzMlz+wDIQBSBAQj0UfKnAgBwgQEI1xj6ANM/yFQgR4EBCPRR8qeCEG5vdGVwdIAYyMsFywJQBs8WUAT6AhTLahLLH8s/yXP7AAIAbIEBCNcY+gDTPzBSJIEBCPRZ8qeCEGRzdHJwdIAYyMsFywJQBc8WUAP6AhPLassfEss/yXP7AAAK9ADJ7VQAeAH6APQEMPgnbyIwUAqhIb7y4FCCEHBsdWeDHrFwgBhQBMsFJs8WWPoCGfQAy2kXyx9SYMs/IMmAQPsABgCKUASBAQj0WTDtRNCBAUDXIMgBzxb0AMntVAFysI4jghBkc3Rygx6xcIAYUAXLBVADzxYj+gITy2rLH8s/yYBA+wCSXwPiAgEgEBEAWb0kK29qJoQICga5D6AhhHDUCAhHpJN9KZEM5pA+n/mDeBKAG3gQFImHFZ8xhAIBWBITABG4yX7UTQ1wsfgAPbKd+1E0IEBQNch9AQwAsjKB8v/ydABgQEI9ApvoTGACASAUFQAZrc52omhAIGuQ64X/wAAZrx32omhAEGuQ64WPwEXtMkg=',
  // mainnet TON transfer: seqno 6, 10 nanotons, bounceable, mode 3
  tonKey: 'c38f49de2fb13223a9e7d37d5d0ffbdd89a5eb7c8b0ee4d1c299f2cefe7dc4a0',
  tonBoc:
    'te6cckEBBAEArQABRYgBsLf6vJOEq42xW0AoyWX0K+uBMUcXFDLFqmkDg6k1Io4MAQGcEUPkil2aZ4s8KKparSep/OKHMC8vuXafFbW2HGp/9AcTRv0J5T4dwyW1G0JpHw+g5Ov6QI3Xo0O9RFr3KidICimpoxdjm3UYAAAABgADAgFiYgAzffHi4B365BPJfIJk/F+URKU1UekJ6g4QK02ypVb22YhQAAAAAAAAAAAAAAAAAQMAAA08Nzs=',
  tonHash: '3908cf8b570c1d3d261c62620c9f368db11f6e821a07614cff64de2e7319f81b',
  // testnet jetton transfer: seqno 1, 500 000 000 units, 0.1 TON attached, comment "test comment"
  jettonKey: 'c054900a527538c1b4325688a421c0469b171c29f23a62da216e90b0df2412ee',
  jettonBoc:
    'te6cckECBAEAARUAAUWIALRRBlXIE21P9b6OpAqeFhqw+IMh1Jac2CjUU/IsfEsqDAEBnGiFlaLItV573gJqBvctP5j3jVKlLuxmO+pnW0QGlXjXgzjw5YeTNwRG9upJHOl6GA3pFetKNojqGzfkxku+owUpqaMXao4H9gAAAAEAAwIBaGIAMTQfh52puD7eKUmDbhqfta4cdUMRF662Uxp3zzqug/MgL68IAAAAAAAAAAAAAAAAAAEDAMoPin6lAAAAAAAAAABB3NZQCAALgZZzC14dAz6ZxChX5pn6bIJ3WNipSJrCELO7Ex0TOQAWiiDKuQJtqf630dSBU8LDVh8QZDqS05sFGop+RY+JZUICAAAAAHRlc3QgY29tbWVudG/bd5c=',
  jettonHash: 'c98c205c8dd37d9a6ab5db6162f5b9d37cefa067de24a765154a5eb7a359f22f'
}

const pubOf = (hex: string) => ed25519.getPublicKey(fromHex(hex))

function tonVector(): TonPrepared {
  return { from: tonAddressFromPub(pubOf(TW.tonKey), false), to: 'EQBm--PFwDv1yCeS-QTJ-L8oiUpqo9IT1BwgVptlSq3ts90Q', assetId: 'TON', amount: 10n, seqno: 6, deploy: false, validUntil: 1671132440, estimatedFee: 0n, bounce: true }
}
function jettonVector(): TonPrepared {
  return {
    from: tonAddressFromPub(pubOf(TW.jettonKey), true),
    to: 'EQAFwMs5ha8OgZ9M4hQr80z9NkE7rGxUpE1hCFndiY6JnDx8',
    assetId: 'EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs', // not used by signing: the message goes to `jettonWallet`
    amount: 500_000_000n,
    seqno: 1,
    deploy: false,
    validUntil: 1787693046,
    estimatedFee: 0n,
    bounce: true,
    comment: 'test comment',
    jettonWallet: 'EQBiaD8PO1NwfbxSkwbcNT9rXDjqhiIvXWymNO-edV0H5lja',
    attachedTon: 100_000_000n
  }
}

/** Parses our external message and checks the v4R2 envelope and its signature. */
function openExternal(boc: string, pub: Uint8Array) {
  const cell = Cell.fromBase64(boc)
  const msg = loadMessage(cell.beginParse())
  if (msg.info.type !== 'external-in') throw new Error('not external-in')
  const s = msg.body.beginParse()
  const sig = s.loadBuffer(64)
  const signed = beginCell().storeSlice(s.clone()).endCell()
  expect(ed25519.verify(Uint8Array.from(sig), Uint8Array.from(signed.hash()), pub)).toBe(true)
  const head = { subwallet: s.loadUint(32), validUntil: s.loadUint(32), seqno: s.loadUint(32), op: s.loadUint(8), mode: s.loadUint(8) }
  const inner = loadMessageRelaxed(s.loadRef().beginParse())
  if (inner.info.type !== 'internal') throw new Error('not internal')
  return { cell, msg, dest: msg.info.dest, head, inner, innerInfo: inner.info }
}

describe('ton keys and addresses (offline)', () => {
  it(`abandon...about on ${TON_PATH}, v4R2: two independent derivations agree`, async () => {
    const seed = mnemonicToSeedSync(ABANDON, '')
    const k = deriveTon(seed, false)
    // @ton/crypto has its own SLIP-0010 (async, HMAC from Node crypto) and tweetnacl for ed25519
    const other = await deriveEd25519Path(Buffer.from(seed), [44, 607, 0])
    expect(toHex(k.key)).toBe(other.toString('hex'))
    expect(toHex(k.pub)).toBe(keyPairFromSeed(other).publicKey.toString('hex'))
    expect(toHex(k.key)).toBe(toHex(slip10(seed, "m/44'/607'/0'").key))
    expect(k.address).toBe(ABANDON_MAINNET)
    expect(deriveTon(seed, true).address).toBe(ABANDON_TESTNET)
    expect(tonParseAddress(k.address)!.address.toRawString()).toBe('0:335996ba9cce6625ebfdd7019ced50927c1a08b1846a289a55efc37c01d77df9')
  })

  it('Trust Wallet vectors: private key -> UQ address, v4R2 state init', () => {
    expect(tonAddressFromPub(pubOf(TW.addrKey), false)).toBe(TW.addr)
    expect(tonAddressFromPub(pubOf(TW.addrKey), true)).toBe('0QBm--PFwDv1yCeS-QTJ-L8oiUpqo9IT1BwgVptlSq3tsztf')
    const ours = beginCell().store(storeStateInit(tonStateInit(fromHex(TW.stateInitPub)))).endCell()
    expect(ours.hash().toString('hex')).toBe(Cell.fromBase64(TW.stateInit).hash().toString('hex'))
  })

  it('address validation', () => {
    const good = [
      'UQBm--PFwDv1yCeS-QTJ-L8oiUpqo9IT1BwgVptlSq3ts4DV',
      'EQBm--PFwDv1yCeS-QTJ-L8oiUpqo9IT1BwgVptlSq3ts90Q',
      '0QBm--PFwDv1yCeS-QTJ-L8oiUpqo9IT1BwgVptlSq3tsztf',
      'EQBm++PFwDv1yCeS+QTJ+L8oiUpqo9IT1BwgVptlSq3ts90Q', // standard base64 alphabet
      'EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs',
      '0:66fbe3c5c03bf5c82792f904c9f8bf28894a6aa3d213d41c20569b654aadedb3',
      '0:66FBE3C5C03BF5C82792F904C9F8BF28894A6AA3D213D41C20569B654AADEDB3',
      '-1:3333333333333333333333333333333333333333333333333333333333333333'
    ]
    const bad = [
      '',
      'EQBm--PFwDv1yCeS-QTJ-L8oiUpqo9IT1BwgVptlSq3ts90R', // CRC
      'EQBm--PFwDv1yCeS-QTJ-L8oiUpqo9IT1BwgVptlSq3ts90', // short
      'EQBm-+PFwDv1yCeS-QTJ-L8oiUpqo9IT1BwgVptlSq3ts90Q', // mixed alphabets
      ' EQBm--PFwDv1yCeS-QTJ-L8oiUpqo9IT1BwgVptlSq3ts90Q',
      '0:66fbe3c5c03bf5c82792f904c9f8bf28894a6aa3d213d41c20569b654aadedb', // 63 hex
      '1:66fbe3c5c03bf5c82792f904c9f8bf28894a6aa3d213d41c20569b654aadedb3', // workchain 1
      '0:zzfbe3c5c03bf5c82792f904c9f8bf28894a6aa3d213d41c20569b654aadedb3',
      '0x66fbe3c5c03bf5c82792f904c9f8bf28894a6aa3',
      'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
    ]
    for (const a of good) expect(isTonAddress(a), a).toBe(true)
    for (const a of bad) expect(isTonAddress(a), a).toBe(false)
    expect(tonParseAddress('UQBm--PFwDv1yCeS-QTJ-L8oiUpqo9IT1BwgVptlSq3ts4DV')).toMatchObject({ friendly: true, bounceable: false, testOnly: false })
    expect(tonParseAddress('EQBm--PFwDv1yCeS-QTJ-L8oiUpqo9IT1BwgVptlSq3ts90Q')).toMatchObject({ bounceable: true, testOnly: false })
    expect(tonParseAddress('0QBm--PFwDv1yCeS-QTJ-L8oiUpqo9IT1BwgVptlSq3tsztf')).toMatchObject({ bounceable: false, testOnly: true })
  })

  it('tokens and explorer links', () => {
    expect(TON_TOKENS(false)).toEqual([{ id: 'EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs', symbol: 'USDT', decimals: 6 }])
    expect(TON_TOKENS(true)).toEqual([])
    expect(tonExplorer({ testnet: false }, TW.addr)).toBe(`https://tonviewer.com/${TW.addr}`)
    expect(tonExplorer({ testnet: false }, '0:66fbe3c5c03bf5c82792f904c9f8bf28894a6aa3d213d41c20569b654aadedb3')).toBe(`https://tonviewer.com/${TW.addr}`)
    expect(tonExplorer({ testnet: true }, TW.jettonHash)).toBe(`https://testnet.tonviewer.com/transaction/${TW.jettonHash}`)
    expect(tonExplorer({ testnet: false }, Buffer.from(TW.tonHash, 'hex').toString('base64'))).toBe(`https://tonviewer.com/transaction/${TW.tonHash}`)
  })
})

describe('ton signing (offline)', () => {
  it('TON transfer: byte-identical to the Trust Wallet mainnet vector, parses back', () => {
    const p = tonVector()
    const out = tonSign(fromHex(TW.tonKey), p)
    expect(out.boc).toBe(TW.tonBoc)
    expect(out.hash).toBe(TW.tonHash)
    const m = openExternal(out.boc, pubOf(TW.tonKey))
    expect(m.cell.hash().toString('hex')).toBe(out.hash)
    expect(m.dest.equals(Address.parse(p.from))).toBe(true)
    expect(m.msg.init).toBeFalsy()
    expect(m.head).toEqual({ subwallet: TON_SUBWALLET_ID, validUntil: 1671132440, seqno: 6, op: 0, mode: TON_SEND_MODE })
    expect(m.innerInfo.type === 'internal' && m.innerInfo.dest.equals(Address.parse(p.to))).toBe(true)
    expect(m.innerInfo.type === 'internal' && m.innerInfo.value.coins).toBe(10n)
    expect(m.innerInfo.type === 'internal' && m.innerInfo.bounce).toBe(true)
  })

  it('jetton transfer: byte-identical to the Trust Wallet testnet vector, parses back', () => {
    const p = jettonVector()
    const out = tonSign(fromHex(TW.jettonKey), p)
    expect(out.boc).toBe(TW.jettonBoc)
    expect(out.hash).toBe(TW.jettonHash)
    const m = openExternal(out.boc, pubOf(TW.jettonKey))
    expect(m.head.seqno).toBe(1)
    expect(m.innerInfo.type === 'internal' && m.innerInfo.dest.equals(Address.parse(p.jettonWallet!))).toBe(true)
    expect(m.innerInfo.type === 'internal' && m.innerInfo.value.coins).toBe(100_000_000n)
    const b = m.inner.body.beginParse()
    expect(b.loadUint(32)).toBe(JETTON_TRANSFER_OP)
    expect(b.loadUintBig(64)).toBe(0n)
    expect(b.loadCoins()).toBe(500_000_000n)
    expect(b.loadAddress().equals(Address.parse(p.to))).toBe(true)
    expect(b.loadAddress().equals(Address.parse(p.from))).toBe(true) // excess comes back to the sender
    expect(b.loadBit()).toBe(false)
    expect(b.loadCoins()).toBe(JETTON_FORWARD_TON)
    expect(b.loadBit()).toBe(false) // comment inline
    expect(b.loadUint(32)).toBe(0)
    expect(b.loadStringTail()).toBe('test comment')
  })

  it('first transfer carries the state init of the sender; wrong key is refused', () => {
    const seed = mnemonicToSeedSync(ABANDON, '')
    const k = deriveTon(seed, true)
    const p: TonPrepared = { from: k.address, to: TW.addr, assetId: 'TON', amount: 1_000_000n, seqno: 0, deploy: true, validUntil: 1_900_000_000, estimatedFee: 0n, bounce: false, comment: 'привет' } // a non-ASCII comment, read back as UTF-8
    const out = tonSign(k.key, p)
    const m = openExternal(out.boc, k.pub)
    expect(m.msg.init).toBeTruthy()
    expect(contractAddress(0, m.msg.init!).equals(Address.parse(k.address))).toBe(true)
    expect(m.head.seqno).toBe(0)
    expect(m.innerInfo.type === 'internal' && m.innerInfo.bounce).toBe(false)
    const c = m.inner.body.beginParse()
    expect(c.loadUint(32)).toBe(0)
    expect(c.loadStringTail()).toBe('привет')
    expect(() => tonSign(fromHex(TW.tonKey), p)).toThrow(/key does not match/)
    expect(() => tonSign(k.key, { ...p, amount: 0n })).toThrow(/greater than zero/)
  })

  it('long jetton comment goes to a reference; too long is refused', () => {
    const from = tonAddressFromPub(pubOf(TW.jettonKey), false)
    const long = 'x'.repeat(300)
    const b = tonJettonTransferBody({ to: TW.addr, from, amount: 1n, comment: long }).beginParse()
    b.skip(32 + 64)
    b.loadCoins()
    b.loadAddress()
    b.loadAddress()
    b.loadBit()
    b.loadCoins()
    expect(b.loadBit()).toBe(true)
    const ref = b.loadRef().beginParse()
    expect(ref.loadUint(32)).toBe(0)
    expect(ref.loadStringTail()).toBe(long)
    expect(() => tonJettonTransferBody({ to: TW.addr, from, amount: 1n, comment: 'x'.repeat(501) })).toThrow(/too long/)
  })
})

// ---- live, read-only: nothing here broadcasts ----

const reachable = (url: string) => fetch(url, { signal: AbortSignal.timeout(10_000) }).then((r) => r.ok, () => false)
const testnetUp = await reachable('https://testnet.toncenter.com/api/v2/getMasterchainInfo')
const mainnetUp = await reachable('https://toncenter.com/api/v2/getMasterchainInfo')
const testnet: TonNet = { testnet: true }
const mainnet: TonNet = { testnet: false }

describe.skipIf(!testnetUp)('ton testnet toncenter (read-only)', () => {
  const seed = mnemonicToSeedSync(ABANDON, '')
  const me = deriveTon(seed, true)

  it('balances: TON first, an address that never existed is 0, not an error', async () => {
    const b = await tonBalances(testnet, me.address)
    expect(b[0]).toMatchObject({ id: 'TON', symbol: 'TON', decimals: 9 })
    expect(typeof b[0].amount).toBe('bigint')
    const fresh = tonAddressFromPub(ed25519.getPublicKey(ed25519.utils.randomSecretKey()), true)
    expect(await tonBalances(testnet, fresh)).toEqual([{ id: 'TON', symbol: 'TON', decimals: 9, amount: 0n }])
  })

  it('prepare: seqno by get-method, deploy flag, bounce by recipient state, fee estimate', async () => {
    const [ton] = await tonBalances(testnet, me.address)
    if (ton.amount < 30_000_000n) {
      await expect(tonPrepareTransfer(testnet, { from: me.address, to: TW.addr, assetId: 'TON', amount: 1n })).rejects.toThrow(/TON/)
      return
    }
    const jettonSender = tonAddressFromPub(pubOf(TW.jettonKey), true) // Trust Wallet's deployed v4R2 test wallet
    const toActive = await tonPrepareTransfer(testnet, { from: me.address, to: Address.parse(jettonSender).toString({ testOnly: true }), assetId: 'TON', amount: 1n, pub: me.pub })
    expect(Number.isInteger(toActive.seqno) && toActive.seqno >= 0).toBe(true)
    if (toActive.deploy) expect(toActive.seqno).toBe(0)
    expect(toActive.bounce).toBe(true)
    expect(toActive.estimatedFee > 0n && toActive.estimatedFee < 50_000_000n).toBe(true)
    // a real emulation, not the fixed fallback
    expect([TON_FEE_FALLBACK, TON_FEE_FALLBACK_DEPLOY]).not.toContain(toActive.estimatedFee)
    expect(toActive.validUntil).toBeGreaterThan(Math.floor(Date.now() / 1000) - 120)
    const fresh = tonAddressFromPub(ed25519.getPublicKey(ed25519.utils.randomSecretKey()), true)
    const toNew = await tonPrepareTransfer(testnet, { from: me.address, to: Address.parse(fresh).toString({ testOnly: true }), assetId: 'TON', amount: 1n, pub: me.pub })
    expect(toNew.bounce).toBe(false) // bounceable form, but nothing is deployed there
    // signs offline; the result is never sent
    const signed = tonSign(me.key, toNew)
    expect(openExternal(signed.boc, me.pub).head.seqno).toBe(toNew.seqno)
  })

  it('first transfer of an undeployed wallet: deploy, seqno 0, fee emulated with the state init', async () => {
    // the wallet of Trust Wallet's published test key; checked only while it is still undeployed and has some TON
    const pub = pubOf(TW.addrKey)
    const from = tonAddressFromPub(pub, true)
    const [ton] = await tonBalances(testnet, from)
    const p = await tonPrepareTransfer(testnet, { from, to: me.address, assetId: 'TON', amount: 1n, pub }).catch((e: Error) => e)
    if (p instanceof Error) {
      expect(p.message).toMatch(/TON/)
      return
    }
    if (!p.deploy) return
    expect(ton.amount > 0n).toBe(true)
    expect(p.seqno).toBe(0)
    expect([TON_FEE_FALLBACK, TON_FEE_FALLBACK_DEPLOY]).not.toContain(p.estimatedFee)
    expect(p.bounce).toBe(false) // the recipient was given in the non-bounceable form
    const m = openExternal(tonSign(fromHex(TW.addrKey), p).boc, pub)
    expect(m.msg.init).toBeTruthy()
  })

  it('prepare refuses clearly', async () => {
    const empty = tonAddressFromPub(ed25519.getPublicKey(ed25519.utils.randomSecretKey()), true)
    await expect(tonPrepareTransfer(testnet, { from: empty, to: TW.addr, assetId: 'TON', amount: 1n })).rejects.toThrow('The wallet has no TON to pay the fee')
    await expect(tonPrepareTransfer(testnet, { from: me.address, to: 'nope', assetId: 'TON', amount: 1n })).rejects.toThrow('Invalid TON recipient address')
    await expect(tonPrepareTransfer(mainnet, { from: ABANDON_MAINNET, to: ABANDON_TESTNET, assetId: 'TON', amount: 1n })).rejects.toThrow(/testnet address/)
  })

  it('status: the Trust Wallet jetton message (same BOC as ours) is confirmed; unknown and expired messages', async () => {
    const from = tonAddressFromPub(pubOf(TW.jettonKey), true)
    expect(await tonStatus(testnet, from, TW.jettonHash)).toBe('confirmed')
    const fresh = tonAddressFromPub(ed25519.getPublicKey(ed25519.utils.randomSecretKey()), true)
    const unknown = toHex(ed25519.utils.randomSecretKey())
    expect(await tonStatus(testnet, fresh, unknown)).toBe('pending')
    expect(await tonStatus(testnet, fresh, unknown, { seqno: 0, validUntil: 1 })).toBe('failed')
  })
})

describe.skipIf(!mainnetUp)('ton mainnet toncenter (read-only)', () => {
  it('USDT balance through the canonical jetton wallet; status of the Trust Wallet mainnet message', async () => {
    const from = tonAddressFromPub(pubOf(TW.tonKey), false)
    const b = await tonBalances(mainnet, from)
    expect(b.map((x) => x.id)).toEqual(['TON', 'EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs'])
    expect(b.every((x) => typeof x.amount === 'bigint' && x.amount >= 0n)).toBe(true)
    // that message sent 10 nanotons, bounceable, to an undeployed address: the destination ran a bounce phase
    expect(await tonStatus(mainnet, from, TW.tonHash)).toBe('failed')
  })
})
