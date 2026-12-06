// One interface over Bitcoin, Tron, TON and Zcash for both apps: keys, balances, a prepared transfer for the
// preview, signing + broadcast, status, and the recipient-check hooks. Solana and EVM keep their own code.
import './ton/buffer' // before @ton/core: it needs a global Buffer while loading
import { Address } from '@ton/core'
import * as btc from './btc'
import * as ton from './ton'
import * as tron from './tron'
import * as zec from './zcash'
import { wipe } from './bytes'
import type { RecipientContext } from './rules'

export type ExtraChain = 'bitcoin' | 'tron' | 'ton' | 'zcash'
export const EXTRA_CHAINS: ExtraChain[] = ['bitcoin', 'tron', 'ton', 'zcash']
export const EXTRA_NAME: Record<ExtraChain, string> = { bitcoin: 'Bitcoin', tron: 'Tron', ton: 'TON', zcash: 'Zcash' }
export const EXTRA_NATIVE: Record<ExtraChain, { symbol: string; decimals: number }> = { bitcoin: { symbol: 'BTC', decimals: 8 }, tron: { symbol: 'TRX', decimals: 6 }, ton: { symbol: 'TON', decimals: 9 }, zcash: { symbol: 'ZEC', decimals: 8 } }

export interface ExtraKeys {
  btcMain: { key: Uint8Array; address: string }
  btcTest: { key: Uint8Array; address: string }
  tron: { key: Uint8Array; address: string }
  ton: { key: Uint8Array; pub: Uint8Array; main: string; test: string }
  /** transparent t1… / tm… (BIP44 coin 133 / 1) */
  zecMain: { key: Uint8Array; address: string }
  zecTest: { key: Uint8Array; address: string }
}
/** `seed` is the 64-byte BIP39 seed; `account` picks the wallet number on the same phrase. */
export function deriveExtra(seed: Uint8Array, account = 0): ExtraKeys {
  const tm = ton.deriveTon(seed, false, account)
  // the same key: only the address form differs between TON mainnet and testnet
  const test = ton.tonAddressFromPub(tm.pub, true)
  return {
    btcMain: btc.deriveBtc(seed, false, account),
    btcTest: btc.deriveBtc(seed, true, account),
    tron: tron.deriveTron(seed, account),
    ton: { key: tm.key, pub: tm.pub, main: tm.address, test },
    zecMain: zec.deriveZcash(seed, false, account),
    zecTest: zec.deriveZcash(seed, true, account)
  }
}
export const wipeExtra = (k?: ExtraKeys) => k && wipe(k.btcMain.key, k.btcTest.key, k.tron.key, k.ton.key, k.zecMain.key, k.zecTest.key)
export function extraAddress(k: ExtraKeys, chain: ExtraChain, testnet: boolean): string {
  if (chain === 'bitcoin') return (testnet ? k.btcTest : k.btcMain).address
  if (chain === 'tron') return k.tron.address
  if (chain === 'zcash') return (testnet ? k.zecTest : k.zecMain).address
  return testnet ? k.ton.test : k.ton.main
}

export interface ExtraNet {
  testnet: boolean
  tronKey?: string
  tonKey?: string
}
const bnet = (n: ExtraNet): btc.BtcNet => ({ testnet: n.testnet })
const tnet = (n: ExtraNet): tron.TronNet => ({ testnet: n.testnet, apiKey: n.tronKey })
const onet = (n: ExtraNet): ton.TonNet => ({ testnet: n.testnet, apiKey: n.tonKey })
const znet = (n: ExtraNet): zec.ZecNet => ({ testnet: n.testnet })
export const extraNetworkName = (chain: ExtraChain, testnet: boolean) => (testnet ? { bitcoin: 'Bitcoin Testnet4', tron: 'Tron Nile', ton: 'TON Testnet', zcash: 'Zcash Testnet' }[chain] : EXTRA_NAME[chain])

export interface ExtraBalance {
  chain: ExtraChain
  id: string
  symbol: string
  decimals: number
  amount: bigint
}
export async function extraBalances(chain: ExtraChain, net: ExtraNet, address: string): Promise<ExtraBalance[]> {
  if (chain === 'bitcoin') {
    const [b] = await btc.btcBalances(bnet(net), address)
    const total = b.amount + b.pending
    return [{ chain, id: 'BTC', symbol: 'BTC', decimals: 8, amount: total > 0n ? total : 0n }]
  }
  if (chain === 'zcash') return (await zec.zecBalances(znet(net), address)).map((x) => ({ chain, id: x.id, symbol: x.symbol, decimals: x.decimals, amount: x.amount }))
  const list = chain === 'tron' ? await tron.tronBalances(tnet(net), address) : await ton.tonBalances(onet(net), address)
  return list.map((x) => ({ chain, id: x.id, symbol: x.symbol, decimals: x.decimals, amount: x.amount }))
}

export interface ExtraPrepared {
  chain: ExtraChain
  net: ExtraNet
  from: string
  to: string
  assetId: string
  amount: bigint
  /** network fee in the chain's coin, in base units */
  fee: bigint
  notes: { level: 'info' | 'warn'; message: string }[]
  raw: btc.BtcPrepared | tron.TronPrepared | ton.TonPrepared | zec.ZecPrepared
}
/** `tonPub` (public, may be stored) lets TON emulate the exact fee of a wallet's first, deploying transfer. */
export async function extraPrepare(chain: ExtraChain, net: ExtraNet, p: { from: string; to: string; assetId: string; amount: bigint | 'max'; tonPub?: Uint8Array }): Promise<ExtraPrepared> {
  const notes: ExtraPrepared['notes'] = []
  if (chain === 'bitcoin') {
    const raw = await btc.btcPrepareTransfer(bnet(net), { from: p.from, to: p.to, amount: p.amount })
    notes.push({ level: 'info', message: 'A Bitcoin transfer cannot be canceled. Confirmation usually takes 10 to 30 minutes' })
    return { chain, net, from: raw.from, to: raw.to, assetId: 'BTC', amount: raw.amount, fee: raw.fee, notes, raw }
  }
  if (chain === 'zcash') {
    const raw = await zec.zecPrepareTransfer(znet(net), { from: p.from, to: p.to, amount: p.amount })
    notes.push({ level: 'info', message: 'A Zcash transfer cannot be canceled. Confirmation usually takes 1 to 3 minutes. A transfer that does not get into a block within about 50 minutes cancels itself' })
    return { chain, net, from: raw.from, to: raw.to, assetId: 'ZEC', amount: raw.amount, fee: raw.fee, notes, raw }
  }
  if (p.amount === 'max') throw new Error('Enter an amount')
  if (chain === 'tron') {
    const raw = await tron.tronPrepareTransfer(tnet(net), { from: p.from, to: p.to, assetId: p.assetId, amount: p.amount })
    if (raw.activatesRecipient) notes.push({ level: 'warn', message: 'The recipient address is not activated on Tron yet: the network charges an extra TRX fee for this' })
    return { chain, net, from: p.from, to: p.to, assetId: p.assetId, amount: p.amount, fee: raw.estimatedFee, notes, raw }
  }
  const raw = await ton.tonPrepareTransfer(onet(net), { from: p.from, to: p.to, assetId: p.assetId, amount: p.amount, pub: p.tonPub })
  if (raw.deploy) notes.push({ level: 'info', message: 'This is the first transaction of this wallet on TON: the network activates the wallet together with the transfer' })
  return { chain, net, from: p.from, to: p.to, assetId: p.assetId, amount: p.amount, fee: raw.estimatedFee, notes, raw }
}

/** Sign with the chain key and broadcast. `status` is what extraStatus needs later. */
export interface ExtraStatusArgs {
  hash: string
  from: string
  /** Bitcoin: the signed transaction, to notice a double spend */
  hex?: string
  /** Tron: expiration (ms); TON: seqno and validUntil, so an expired message is reported as failed */
  expiration?: number
  seqno?: number
  validUntil?: number
  /** Zcash: the last block that may include it; past it, an unknown transaction has failed */
  expiryHeight?: number
}
export async function extraSend(k: ExtraKeys, p: ExtraPrepared): Promise<{ hash: string; explorer: string; status: ExtraStatusArgs }> {
  if (p.chain === 'bitcoin') {
    const key = (p.net.testnet ? k.btcTest : k.btcMain).key
    const { hex, txid } = btc.btcSign(bnet(p.net), key, p.raw as btc.BtcPrepared)
    const hash = await btc.btcBroadcast(bnet(p.net), hex)
    if (hash !== txid) throw new Error('The network returned a different transaction ID')
    return { hash, explorer: btc.btcExplorer(bnet(p.net), hash), status: { hash, from: p.from, hex } }
  }
  if (p.chain === 'zcash') {
    const raw = p.raw as zec.ZecPrepared
    const { hex, txid } = zec.zecSign(znet(p.net), (p.net.testnet ? k.zecTest : k.zecMain).key, raw)
    const hash = await zec.zecBroadcast(znet(p.net), hex)
    if (hash !== txid) throw new Error('The network returned a different transaction ID')
    return { hash, explorer: zec.zecExplorer(znet(p.net), hash), status: { hash, from: p.from, expiryHeight: raw.expiryHeight } }
  }
  if (p.chain === 'tron') {
    const raw = p.raw as tron.TronPrepared
    const { signature } = tron.tronSign(k.tron.key, raw)
    const hash = await tron.tronBroadcast(tnet(p.net), raw, signature)
    return { hash, explorer: tron.tronExplorer(tnet(p.net), hash), status: { hash, from: p.from, expiration: raw.expiration } }
  }
  const raw = p.raw as ton.TonPrepared
  const { boc } = ton.tonSign(k.ton.key, raw)
  const hash = await ton.tonBroadcast(onet(p.net), boc)
  return { hash, explorer: ton.tonExplorer(onet(p.net), hash), status: { hash, from: p.from, seqno: raw.seqno, validUntil: raw.validUntil } }
}

export async function extraStatus(chain: ExtraChain, net: ExtraNet, s: ExtraStatusArgs): Promise<'pending' | 'confirmed' | 'failed'> {
  if (chain === 'bitcoin') return btc.btcStatus(bnet(net), s.hash, s.hex)
  if (chain === 'zcash') return zec.zecStatus(znet(net), s.hash, s.expiryHeight)
  if (chain === 'tron') return tron.tronStatus(tnet(net), s.hash, s.expiration)
  return ton.tonStatus(onet(net), s.from, s.hash, s.seqno !== undefined && s.validUntil !== undefined ? { seqno: s.seqno, validUntil: s.validUntil } : undefined)
}

/** Hooks for checkRecipient: the chain's own address check and canonical form. */
export function extraRecipientHooks(chain: ExtraChain, testnet: boolean): Pick<RecipientContext, 'validate' | 'normalize' | 'visible'> {
  if (chain === 'bitcoin')
    return {
      validate: (a) => (btc.isBtcAddress(a, testnet) ? null : btc.isBtcAddress(a, !testnet) ? `This is a Bitcoin ${testnet ? 'mainnet' : 'testnet'} address, but ${testnet ? 'testnet' : 'mainnet'} is on now` : 'Not a Bitcoin address'),
      normalize: (a) => (/^(bc|tb)1/i.test(a) ? a.toLowerCase() : a)
    }
  if (chain === 'tron') return { validate: (a) => (tron.isTronAddress(a) ? null : 'Not a Tron address: it starts with T and has 34 characters'), normalize: (a) => a }
  if (chain === 'zcash') return { validate: (a) => zec.zecAddressError(a, testnet), normalize: (a) => zecPlain(a, testnet) }
  return { validate: (a) => (ton.isTonAddress(a) ? null : 'Not a TON address'), normalize: tonRaw, visible: (a) => tonVisible(a, testnet) }
}

/** The user-friendly forms of a TON address a person may see (bounceable EQ… and non-bounceable UQ…). */
function tonVisible(a: string, testnet: boolean): string[] {
  try {
    const x = Address.parse(a.trim())
    return [false, true].map((bounceable) => x.toString({ urlSafe: true, bounceable, testOnly: testnet }))
  } catch {
    return []
  }
}

/** A TEX address and its t1 twin are one recipient. */
function zecPlain(a: string, testnet: boolean) {
  try {
    return zec.zecPlainAddress(a, testnet)
  } catch {
    return a.trim()
  }
}

/** UQ…/EQ…/0Q… and raw forms of one TON account all map to its raw form, so they compare as equal. */
function tonRaw(a: string) {
  try {
    return Address.parse(a.trim()).toRawString()
  } catch {
    return a
  }
}
