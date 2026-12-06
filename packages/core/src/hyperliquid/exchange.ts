// Hyperliquid's write side: signed actions POSTed to https://api.hyperliquid.xyz/exchange, mainnet only.
// Payload {action, nonce, signature, vaultAddress, expiresAfter} as the Python SDK's Exchange._post_action
// (hyperliquid/exchange.py); withdraw3 and approveAgent as its withdraw_from_bridge and approve_agent; answers as the
// exchange endpoint docs show them (https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/exchange-endpoint).
// Nonces: milliseconds, strictly rising per signer (docs: for-developers/api/nonces-and-api-wallets).
// Nothing here runs on its own: the app calls it only from a button.
import { secp256k1 } from '@noble/curves/secp256k1.js'
import { HL_API } from './info'
import type { Packable } from './msgpack'
import { addressOfKey, signL1Action, signUserAction, type HlSignature } from './sign'

/** The name of the wallet's agent: re-approving it replaces (deregisters) the previous one with that name. */
export const AGENT_NAME = 'QWallet'
/** The withdrawal fee Hyperliquid takes (exchange endpoint docs: "There is a $1 fee for withdrawing"). */
export const WITHDRAW_FEE = 1

let last = 0
/** A fresh nonce: now in ms, always above the previous one (two actions in the same ms stay distinct). */
export function nextNonce(now = Date.now()) {
  last = Math.max(now, last + 1)
  return last
}

export class HlError extends Error {}

async function post(body: Record<string, unknown>, f: typeof fetch = fetch): Promise<any> {
  const r = await f(`${HL_API}/exchange`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  const text = await r.text()
  let j: any
  try {
    j = JSON.parse(text)
  } catch {
    throw new HlError(text.slice(0, 160) || `Hyperliquid did not respond (${r.status})`)
  }
  if (j?.status !== 'ok') throw new HlError(typeof j?.response === 'string' ? j.response : 'Hyperliquid refused the request')
  return j.response
}

export type Status = { resting: { oid: number } } | { filled: { totalSz: string; avgPx: string; oid: number } } | { error: string } | 'success' | string
/** The statuses of an order or cancel answer; the first error (if any) as the message. */
export function statusesOf(resp: any): { statuses: Status[]; error?: string } {
  const statuses: Status[] = resp?.data?.statuses || []
  const err = statuses.find((s): s is { error: string } => typeof s === 'object' && s !== null && 'error' in s)
  return { statuses, error: err?.error }
}

/** An L1 action (order, cancel, updateLeverage) signed by `key` (the agent's), mainnet. Throws on any refusal. */
export async function sendL1(key: Uint8Array, action: Packable & Record<string, any>, o: { fetch?: typeof fetch } = {}) {
  const nonce = nextNonce()
  const signature = await signL1Action(key, action, nonce, true)
  const resp = await post({ action, nonce, signature, vaultAddress: null, expiresAfter: null }, o.fetch)
  const st = statusesOf(resp)
  if (st.error) throw new HlError(st.error)
  return { resp, statuses: st.statuses }
}

/** withdraw3 to `destination` on Arbitrum, signed by the account's own key. */
export async function sendWithdraw(key: Uint8Array, destination: string, amount: string, o: { fetch?: typeof fetch } = {}) {
  if (!/^0x[0-9a-fA-F]{40}$/.test(destination)) throw new Error('Invalid address')
  if (!/^\d+(\.\d{1,6})?$/.test(amount) || !(Number(amount) > WITHDRAW_FEE)) throw new Error(`Must be more than $${WITHDRAW_FEE}`)
  const time = nextNonce()
  const action: Record<string, unknown> = { type: 'withdraw3', destination, amount, time }
  const signature = await signUserAction(key, 'HyperliquidTransaction:Withdraw', action, true)
  return post({ action, nonce: time, signature, vaultAddress: null, expiresAfter: null }, o.fetch)
}

/** approveAgent for `agent` under AGENT_NAME, signed by the account's own key (SDK approve_agent with a name). */
export async function sendApproveAgent(key: Uint8Array, agent: string, o: { fetch?: typeof fetch; name?: string } = {}) {
  const nonce = nextNonce()
  const action: Record<string, unknown> = { type: 'approveAgent', agentAddress: agent, agentName: o.name ?? AGENT_NAME, nonce }
  const signature: HlSignature = await signUserAction(key, 'HyperliquidTransaction:ApproveAgent', action, true)
  return post({ action, nonce, signature, vaultAddress: null, expiresAfter: null }, o.fetch)
}

/** A new agent key: 32 random bytes that make a valid secp256k1 key, and its address. */
export function newAgentKey(): { key: Uint8Array; address: `0x${string}` } {
  for (;;) {
    const key = crypto.getRandomValues(new Uint8Array(32))
    if (secp256k1.utils.isValidSecretKey(key)) return { key, address: addressOfKey(key) }
  }
}
