// Bitcoin over an Esplora-compatible HTTP API (mempool.space by default): balance, coins, fee rate,
// broadcast and status. Every call has a timeout; nothing here touches keys.
import { Transaction } from '@scure/btc-signer'
import { fromHex, toHex } from '../bytes'
import { RpcError, getJson, timeoutSignal } from '../rpc'
import { btcCanonicalAddress, btcOutputScript, type BtcNet } from './address'
import { BTC_MAX_FEE_RATE, BTC_MIN_FEE_RATE, E_FUNDS, E_FUNDS_FEE, btcSelectCoins, checkFeeRate, type BtcPrepared, type BtcUtxo } from './tx'

const API_MAIN = 'https://mempool.space/api'
const API_TEST = 'https://mempool.space/testnet4/api'

const apiOf = (net: BtcNet) => (net.api || (net.testnet ? API_TEST : API_MAIN)).replace(/\/+$/, '')

export const btcExplorer = (net: BtcNet, txid: string): string => {
  const site = net.api && /\/api\/?$/.test(net.api) ? net.api.replace(/\/api\/?$/, '') : net.testnet ? 'https://mempool.space/testnet4' : 'https://mempool.space'
  return `${site}/tx/${txid}`
}

const sats = (x: unknown): bigint => {
  if (typeof x !== 'number' || !Number.isSafeInteger(x) || x < 0) throw new Error('The Bitcoin server returned an invalid amount')
  return BigInt(x)
}

/**
 * `amount` is the confirmed balance; `pending` is the signed change waiting in the mempool
 * (positive for an incoming transfer, negative while our own outgoing transfer is unconfirmed).
 * The expected balance is amount + pending.
 */
export async function btcBalances(net: BtcNet, address: string): Promise<{ id: 'BTC'; symbol: 'BTC'; decimals: 8; amount: bigint; pending: bigint }[]> {
  const a = btcCanonicalAddress(address, net.testnet)
  const r = await getJson<any>(`${apiOf(net)}/address/${a}`)
  const c = r?.chain_stats
  const m = r?.mempool_stats
  if (!c || !m) throw new Error('The Bitcoin server returned an unexpected response')
  return [{ id: 'BTC', symbol: 'BTC', decimals: 8, amount: sats(c.funded_txo_sum) - sats(c.spent_txo_sum), pending: sats(m.funded_txo_sum) - sats(m.spent_txo_sum) }]
}

/** Recommended rate for confirmation within about half an hour, sat/vB, never below BTC_MIN_FEE_RATE. */
export async function btcFeeRate(net: BtcNet): Promise<number> {
  const r = await getJson<any>(`${apiOf(net)}/v1/fees/recommended`)
  const rate = Number(r?.halfHourFee)
  if (!Number.isFinite(rate) || rate <= 0) throw new Error('The Bitcoin server did not return a suggested fee')
  const floor = Number(r?.minimumFee)
  const out = Math.max(BTC_MIN_FEE_RATE, rate, Number.isFinite(floor) ? floor : 0)
  if (out > BTC_MAX_FEE_RATE) throw new Error(`Bitcoin network fees are above ${BTC_MAX_FEE_RATE} sat/vB right now. Try again later`)
  return out
}

interface ApiUtxo {
  txid: string
  vout: number
  value: number
  status?: { confirmed?: boolean }
}

/**
 * Confirmed coins plus unconfirmed change of our own earlier transfers (a parent whose every input is ours
 * cannot be pulled back by someone else). Unconfirmed coins from other people are returned separately:
 * the sender can still replace that transaction, so they are not spent until confirmed.
 */
async function coins(net: BtcNet, address: string): Promise<{ spendable: BtcUtxo[]; foreign: BtcUtxo[] }> {
  const api = apiOf(net)
  const list = await getJson<ApiUtxo[]>(`${api}/address/${address}/utxo`)
  if (!Array.isArray(list)) throw new Error('The Bitcoin server returned an unexpected response')
  const ownScript = toHex(btcOutputScript(address, net.testnet))
  const spendable: BtcUtxo[] = []
  const foreign: BtcUtxo[] = []
  const parents = new Map<string, Promise<boolean>>()
  const isOwnParent = (txid: string) => {
    if (!parents.has(txid)) {
      parents.set(
        txid,
        getJson<any>(`${api}/tx/${txid}`).then(
          (t) => Array.isArray(t?.vin) && t.vin.length > 0 && t.vin.every((v: any) => v?.prevout?.scriptpubkey === ownScript),
          () => false
        )
      )
    }
    return parents.get(txid)!
  }
  const unconfirmed: BtcUtxo[] = []
  for (const u of list) {
    if (typeof u?.txid !== 'string' || !/^[0-9a-f]{64}$/i.test(u.txid) || !Number.isInteger(u.vout) || u.vout < 0) continue
    const value = sats(u.value)
    if (value === 0n) continue
    const c = { txid: u.txid.toLowerCase(), vout: u.vout, value }
    if (u.status?.confirmed) spendable.push(c)
    else unconfirmed.push(c)
  }
  // a handful of lookups at most; anything beyond waits for confirmation
  const checks = await Promise.all(unconfirmed.map((c, i) => (i < 20 ? isOwnParent(c.txid) : Promise.resolve(false))))
  unconfirmed.forEach((c, i) => (checks[i] ? spendable : foreign).push(c))
  return { spendable, foreign }
}

/**
 * Picks coins and the fee for a transfer from our P2WPKH address. Change goes back to `from`.
 * Without `feeRate` the API's half-hour recommendation is used.
 */
export async function btcPrepareTransfer(net: BtcNet, p: { from: string; to: string; amount: bigint | 'max'; feeRate?: number }): Promise<BtcPrepared> {
  const from = btcCanonicalAddress(p.from, net.testnet, 'sender address')
  const to = btcCanonicalAddress(p.to, net.testnet, 'recipient address')
  if (p.amount !== 'max' && (typeof p.amount !== 'bigint' || p.amount <= 0n)) throw new Error('The amount must be more than zero')
  if (p.feeRate !== undefined) checkFeeRate(p.feeRate)
  const [feeRate, { spendable, foreign }] = await Promise.all([p.feeRate ?? btcFeeRate(net), coins(net, from)])
  const o = { amount: p.amount, feeRate, toScript: btcOutputScript(to, net.testnet), changeScript: btcOutputScript(from, net.testnet) }
  let sel: ReturnType<typeof btcSelectCoins>
  try {
    sel = btcSelectCoins(spendable, o)
  } catch (e) {
    const msg = (e as Error).message
    // would it work once the incoming transfers confirm? then say so instead of "not enough"
    if (foreign.length && (msg === E_FUNDS || msg === E_FUNDS_FEE)) {
      let later = true
      try {
        btcSelectCoins([...spendable, ...foreign], o)
      } catch {
        later = false
      }
      if (later) throw new Error('Some of the BTC is not confirmed by the network yet. Wait for confirmation and try again')
    }
    throw e
  }
  return { from, to, amount: sel.amount, fee: sel.fee, feeRate, change: sel.change, inputs: sel.inputs }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
// only used to read a txid and inputs back from raw bytes, so accept any output script
const RAW_OPTS = { allowUnknownOutputs: true, allowUnknownInputs: true, disableScriptCheck: true }

function explainReject(text: string): string {
  if (/rejecting replacement|txn-mempool-conflict/i.test(text)) return 'These coins are already used in another unconfirmed transaction'
  if (/missingorspent|missing-inputs|missing inputs|inputs-spent/i.test(text)) return 'These coins are already spent. Refresh the balance and prepare the transfer again'
  if (/min relay fee not met|mempool min fee not met|insufficient fee/i.test(text)) return 'The fee is too low for the network right now. Prepare the transfer again'
  if (/dust/i.test(text)) return 'The amount is too small: the network does not accept transfers this small'
  if (/script-verify|signature/i.test(text)) return 'The network did not accept the transaction signature'
  return 'The Bitcoin network rejected the transaction: ' + text.slice(0, 200)
}

/**
 * Sends a signed transaction; returns its txid. Re-sending the same bytes is harmless in Bitcoin, so a
 * dropped connection or a busy server is retried once, and "already known" counts as success.
 */
export async function btcBroadcast(net: BtcNet, hex: string): Promise<string> {
  let txid: string
  let body: string
  try {
    const raw = fromHex(hex.trim())
    txid = Transaction.fromRaw(raw, RAW_OPTS).id
    body = toHex(raw)
  } catch {
    throw new Error('Damaged transaction')
  }
  let last = ''
  for (let a = 0; a < 2; a++) {
    if (a) await sleep(1500)
    let res: Response
    try {
      res = await fetch(`${apiOf(net)}/tx`, { method: 'POST', headers: { 'content-type': 'text/plain' }, body, signal: timeoutSignal(30_000) })
    } catch (e) {
      last = (e as Error)?.message || String(e)
      continue
    }
    const text = (await res.text().catch(() => '')).trim()
    if (res.ok) {
      if (text.toLowerCase() !== txid) throw new Error('The Bitcoin server returned a different transaction ID')
      return txid
    }
    if (/already in block ?chain|already in utxo set|txn-already-known|txn-already-in-mempool/i.test(text)) return txid
    if (res.status === 429 || res.status >= 500) {
      last = `HTTP ${res.status}`
      continue
    }
    throw new Error(explainReject(text))
  }
  throw new Error(`Could not reach the Bitcoin network (${last}). The transaction may not have been sent: check its status later`)
}

/**
 * 'confirmed' once in a block, otherwise 'pending'. A transaction the API does not know is 'pending' too
 * (right after broadcast the index may lag a few seconds), unless the signed `hex` is passed and one of its
 * coins has meanwhile been spent by another transaction: then it can never confirm and is 'failed'.
 */
export async function btcStatus(net: BtcNet, txid: string, hex?: string): Promise<'pending' | 'confirmed' | 'failed'> {
  if (!/^[0-9a-f]{64}$/i.test(txid)) throw new Error('Invalid transaction ID')
  const api = apiOf(net)
  try {
    const s = await getJson<any>(`${api}/tx/${txid.toLowerCase()}/status`)
    return s?.confirmed ? 'confirmed' : 'pending'
  } catch (e) {
    if (!(e instanceof RpcError && e.code === 404)) throw e
  }
  if (!hex) return 'pending'
  let tx: Transaction
  try {
    tx = Transaction.fromRaw(fromHex(hex.trim()), RAW_OPTS)
  } catch {
    return 'pending'
  }
  if (tx.id !== txid.toLowerCase()) return 'pending'
  for (let i = 0; i < tx.inputsLength; i++) {
    const inp = tx.getInput(i)
    if (!inp.txid || inp.index === undefined) continue
    const o = await getJson<any>(`${api}/tx/${toHex(inp.txid)}/outspend/${inp.index}`).catch(() => null)
    if (o?.spent && typeof o.txid === 'string' && o.txid.toLowerCase() !== txid.toLowerCase()) return 'failed'
  }
  return 'pending'
}
