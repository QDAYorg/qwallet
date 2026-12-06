// Pure, offline Bitcoin transaction logic: size estimate, coin selection and signing.
// Everything spends from one P2WPKH address; the recipient output comes first, change (if any) second.
import { secp256k1 } from '@noble/curves/secp256k1.js'
import { Transaction, p2wpkh } from '@scure/btc-signer'
import { eqBytes, toHex } from '../bytes'
import { btcCanonicalAddress, btcDustLimit, btcNetwork, btcOutputScript, formatBtc, type BtcNet } from './address'

export const BTC_MIN_FEE_RATE = 1 // sat/vB; nodes with the classic 1 sat/vB relay floor still exist, so never go below it
export const BTC_MAX_FEE_RATE = 5000 // sat/vB; above any real fee spike so far, below a typo with an extra zero or two
const MAX_INPUTS = 500 // keeps the transaction far below the 100 kvB standardness limit
// nSequence below 0xfffffffe signals replace-by-fee (BIP125), so a stuck transfer can be bumped later
export const BTC_RBF_SEQUENCE = 0xfffffffd

export interface BtcUtxo {
  txid: string
  vout: number
  value: bigint
}

export interface BtcPrepared {
  from: string
  to: string
  amount: bigint
  fee: bigint
  feeRate: number
  change: bigint
  inputs: BtcUtxo[]
}

export const E_FUNDS_FEE = 'Not enough BTC to cover the fee'
export const E_FUNDS = 'Not enough BTC'

const varintLen = (n: number) => (n < 0xfd ? 1 : n <= 0xffff ? 3 : 5)

/**
 * Upper bound of the virtual size of a transaction spending `inputs` P2WPKH outputs, with outputs of the
 * given scriptPubKey lengths. The witness is counted with a 72-byte signature, so the real size is never
 * larger (low-R signatures are 71 bytes) and the real fee rate never lower than asked.
 */
export function btcEstimateVsize(inputs: number, outputScriptLengths: number[]): number {
  const base = 4 + varintLen(inputs) + inputs * (32 + 4 + 1 + 4) + varintLen(outputScriptLengths.length) + outputScriptLengths.reduce((s, l) => s + 8 + varintLen(l) + l, 0) + 4
  const witness = 2 + inputs * (1 + 1 + 72 + 1 + 33)
  return Math.ceil((base * 4 + witness) / 4)
}

const P2WPKH_INPUT_VBYTES = 68 // 41 bytes outside the witness + 108 / 4 inside

export function checkFeeRate(feeRate: number) {
  if (typeof feeRate !== 'number' || !Number.isFinite(feeRate) || feeRate < BTC_MIN_FEE_RATE || feeRate > BTC_MAX_FEE_RATE) {
    throw new Error(`The fee rate must be from ${BTC_MIN_FEE_RATE} to ${BTC_MAX_FEE_RATE} sat/vB`)
  }
}

const dustError = (min: bigint) => new Error(`The amount is too small: send at least ${formatBtc(min)} BTC (${min} sat) to this address`)

/**
 * Largest-first selection. Coins worth less than the fee to spend them are skipped. Change that would be
 * dust is left to the miners instead of creating an output nobody can afford to spend.
 * 'max' sends every economical coin minus the fee, without change.
 */
export function btcSelectCoins(
  utxos: BtcUtxo[],
  o: { amount: bigint | 'max'; feeRate: number; toScript: Uint8Array; changeScript: Uint8Array }
): { inputs: BtcUtxo[]; amount: bigint; fee: bigint; change: bigint } {
  checkFeeRate(o.feeRate)
  const toDust = btcDustLimit(o.toScript)
  const changeDust = btcDustLimit(o.changeScript)
  const toLen = o.toScript.length
  const feeFor = (n: number, outs: number[]) => BigInt(Math.ceil(btcEstimateVsize(n, outs) * o.feeRate))
  const inputCost = BigInt(Math.ceil(P2WPKH_INPUT_VBYTES * o.feeRate))
  const sorted = [...utxos].sort((a, b) => (a.value === b.value ? (a.txid + ':' + a.vout < b.txid + ':' + b.vout ? -1 : 1) : a.value > b.value ? -1 : 1))
  const economic = sorted.filter((u) => u.value > inputCost)
  const balance = utxos.reduce((s, u) => s + u.value, 0n)

  if (o.amount === 'max') {
    const inputs = economic.slice(0, MAX_INPUTS)
    const total = inputs.reduce((s, u) => s + u.value, 0n)
    const fee = feeFor(inputs.length, [toLen])
    const amount = total - fee
    if (!inputs.length || amount < toDust) throw new Error(E_FUNDS_FEE)
    return { inputs, amount, fee, change: 0n }
  }

  const amount = o.amount
  if (amount <= 0n) throw new Error('The amount must be more than zero')
  if (amount < toDust) throw dustError(toDust)
  if (amount > balance) throw new Error(E_FUNDS)
  const picked: BtcUtxo[] = []
  let total = 0n
  for (const u of economic) {
    if (picked.length >= MAX_INPUTS) throw new Error('Too many small coins for one transaction: send a smaller amount')
    picked.push(u)
    total += u.value
    const withChange = feeFor(picked.length, [toLen, o.changeScript.length])
    if (total >= amount + withChange) {
      const change = total - amount - withChange
      if (change >= changeDust) return { inputs: picked, amount, fee: withChange, change }
      return { inputs: picked, amount, fee: total - amount, change: 0n }
    }
    // not enough for a change output, but enough without one: the small excess goes to the fee
    if (total >= amount + feeFor(picked.length, [toLen])) return { inputs: picked, amount, fee: total - amount, change: 0n }
  }
  throw new Error(E_FUNDS_FEE)
}

const fail = (m: string): never => {
  throw new Error(m)
}

/**
 * Builds and signs the transfer `p` describes, offline. Before returning, the signed transaction is parsed
 * back and its inputs, outputs and fee are compared with `p`, so the bytes say exactly what the user saw.
 */
export function btcSign(net: BtcNet, key: Uint8Array, p: BtcPrepared): { hex: string; txid: string } {
  const network = btcNetwork(net.testnet)
  const from = btcCanonicalAddress(p.from, net.testnet, 'sender address')
  btcCanonicalAddress(p.to, net.testnet, 'recipient address')
  const own = p2wpkh(secp256k1.getPublicKey(key, true), network)
  if (own.address !== from) fail('The key does not match the sender address')
  const toScript = btcOutputScript(p.to, net.testnet)

  if (!p.inputs.length) fail('No coins to send')
  const seen = new Set<string>()
  for (const i of p.inputs) {
    if (!/^[0-9a-f]{64}$/i.test(i.txid) || !Number.isInteger(i.vout) || i.vout < 0 || typeof i.value !== 'bigint' || i.value <= 0n) fail('Damaged coin data')
    const k = i.txid.toLowerCase() + ':' + i.vout
    if (seen.has(k)) fail('The same coin is listed twice')
    seen.add(k)
  }
  const total = p.inputs.reduce((s, i) => s + i.value, 0n)
  if (p.amount < btcDustLimit(toScript)) throw dustError(btcDustLimit(toScript))
  if (p.change < 0n || (p.change > 0n && p.change < btcDustLimit(own.script))) fail('Invalid change amount')
  if (p.fee <= 0n || total !== p.amount + p.fee + p.change) fail('The coins do not add up to the amount, change and fee')

  const tx = new Transaction({ lowR: true })
  for (const i of p.inputs) tx.addInput({ txid: i.txid.toLowerCase(), index: i.vout, sequence: BTC_RBF_SEQUENCE, witnessUtxo: { script: own.script, amount: i.value } })
  tx.addOutput({ script: toScript, amount: p.amount })
  if (p.change > 0n) tx.addOutput({ script: own.script, amount: p.change })
  if (tx.sign(key) !== p.inputs.length) fail('Could not sign all coins')
  tx.finalize()
  const raw = tx.extract()

  // independent re-read of the final bytes
  const back = Transaction.fromRaw(raw)
  const want = p.change > 0n ? [{ script: toScript, amount: p.amount }, { script: own.script, amount: p.change }] : [{ script: toScript, amount: p.amount }]
  if (back.outputsLength !== want.length || back.inputsLength !== p.inputs.length) fail('The signed transaction does not match the prepared one')
  let outSum = 0n
  want.forEach((w, idx) => {
    const o = back.getOutput(idx)
    if (!o.script || !eqBytes(o.script, w.script) || o.amount !== w.amount) fail('The signed transaction does not match the prepared one')
    outSum += o.amount!
  })
  p.inputs.forEach((i, idx) => {
    const x = back.getInput(idx)
    if (!x.txid || toHex(x.txid) !== i.txid.toLowerCase() || x.index !== i.vout) fail('The signed transaction does not match the prepared one')
  })
  if (total - outSum !== p.fee) fail('The fee of the signed transaction does not match the prepared one')
  // absorbed dust change can lift the rate a little above the target, hence the dust allowance
  if (p.fee > BigInt(Math.ceil(back.vsize * BTC_MAX_FEE_RATE)) + btcDustLimit(own.script)) fail('The fee is suspiciously high')
  return { hex: toHex(raw), txid: back.id }
}
