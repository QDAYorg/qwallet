// The Quantum tab: the post-quantum account of a phrase wallet on Robinhood Chain Testnet, from start to use.
// Both apps call these; the keys come from the app (the phrase is never read here).
//
//  1. publish  the ML-DSA key blob, an ordinary transaction from the wallet's usual EVM address (about 4.5M gas, once)
//  2. fund     test ETH from the usual address to the account, which pays its own gas
//  3. activate the first user operation, signed by both keys: it creates the account (a call to itself, no value)
//  then send   transfers out of the account, every one signed by both keys
//
// Testnet only: the chain is fixed here, so nothing in this file can touch mainnet money.
import { createPublicClient, createWalletClient, defineChain, formatEther, http, isAddress, parseEther, type Hex } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import type { QuantumKeys } from './keys'
import { deployBlobData, QUANTUM_DEPLOYMENTS, quantumAccount, type QuantumAccountInfo } from './account'
import { prepareQuantumOp, quantumNet, quantumState, sendQuantumOp, waitQuantum, type QuantumReceipt } from './userop'

export const QTEST = {
  chainId: 46630,
  name: 'Robinhood Chain Testnet',
  rpc: 'https://rpc.testnet.chain.robinhood.com',
  explorer: 'https://explorer.testnet.chain.robinhood.com',
  faucet: 'https://faucet.testnet.chain.robinhood.com',
} as const

/** Test ETH moved to the account on setup: enough for well over a hundred operations at testnet prices. */
export const QTEST_FUND = parseEther('0.002')
/** What the usual address needs for setup: the fund plus the key transaction (about 4.5M gas, 0.0001 ETH covers it up to 0.02 gwei). */
export const QTEST_SETUP_NEED = parseEther('0.0021')

const chain = defineChain({ id: QTEST.chainId, name: QTEST.name, nativeCurrency: { name: 'ETH', symbol: 'ETH', decimals: 18 }, rpcUrls: { default: { http: [QTEST.rpc] } } })
const pub = () => createPublicClient({ chain, transport: http(QTEST.rpc) })
const net = () => quantumNet(QTEST.chainId, QTEST.rpc)
const D = () => {
  const d = QUANTUM_DEPLOYMENTS[QTEST.chainId]
  if (!d) throw new Error('The quantum account is not deployed on this network yet')
  return d
}

export const qtestAccount = (k: QuantumKeys): QuantumAccountInfo => quantumAccount(D(), k)
export const qtestTx = (hash: string) => `${QTEST.explorer}/tx/${hash}`
export const qtestAddressUrl = (a: string) => `${QTEST.explorer}/address/${a}`

export interface QTestOverview {
  account: `0x${string}`
  owner: `0x${string}`
  /** the wallet's usual EVM address, which pays for setup */
  regular: `0x${string}`
  balance: string
  regularBalance: string
  keyPublished: boolean
  deployed: boolean
  /** setup can start: the usual address holds enough test ETH for what is left to do */
  canSetup: boolean
}

/** What the app may keep without the keys: enough to show the account and its state with no fingerprint. */
export interface QTestPublic {
  account: `0x${string}`
  owner: `0x${string}`
  blobAddress: `0x${string}`
  blobSize: number
}
export function qtestPublic(k: QuantumKeys): QTestPublic {
  const a = qtestAccount(k)
  return { account: a.address, owner: a.owner, blobAddress: a.blobAddress, blobSize: a.blob.length }
}

export async function qtestOverview(k: QuantumKeys, regular: `0x${string}`): Promise<QTestOverview> {
  return qtestOverviewOf(qtestPublic(k), regular)
}

/** The same overview from the public part only (the Android app keeps it, so opening the tab needs no fingerprint). */
export async function qtestOverviewOf(p: QTestPublic, regular: `0x${string}`): Promise<QTestOverview> {
  const c = pub()
  const [code, blobCode, bal, rb] = await Promise.all([c.getCode({ address: p.account }), c.getCode({ address: p.blobAddress }), c.getBalance({ address: p.account }), c.getBalance({ address: regular })])
  const deployed = !!code && code.length > 2
  const keyPublished = !!blobCode && (blobCode.length - 2) / 2 === p.blobSize
  const left = (keyPublished ? 0n : parseEther('0.0001')) + (bal >= QTEST_FUND / 2n ? 0n : QTEST_FUND)
  return {
    account: p.account,
    owner: p.owner,
    regular,
    balance: formatEther(bal),
    regularBalance: formatEther(rb),
    keyPublished,
    deployed,
    canSetup: deployed || rb >= left,
  }
}

async function eoaSend(eoaKey: Uint8Array, to: `0x${string}`, value: bigint, data?: Hex): Promise<Hex> {
  const account = privateKeyToAccount(('0x' + Array.from(eoaKey, (b) => b.toString(16).padStart(2, '0')).join('')) as Hex)
  const w = createWalletClient({ chain, transport: http(QTEST.rpc), account })
  const hash = await w.sendTransaction({ to, value, data })
  const r = await pub().waitForTransactionReceipt({ hash, timeout: 120_000 })
  if (r.status !== 'success') throw new Error('The transaction failed on chain')
  return hash
}

/** Step 1: publish the ML-DSA key from the usual address. Nothing to do when it is already on chain. */
export async function qtestPublish(k: QuantumKeys, eoaKey: Uint8Array): Promise<Hex | null> {
  const a = qtestAccount(k)
  if ((await quantumState(net(), a)).keyPublished) return null
  return eoaSend(eoaKey, D().factory, 0n, deployBlobData(a.blob))
}

/** Step 2: test ETH from the usual address to the account, unless it already holds some. */
export async function qtestFund(k: QuantumKeys, eoaKey: Uint8Array): Promise<Hex | null> {
  const a = qtestAccount(k)
  if ((await quantumState(net(), a)).balance >= QTEST_FUND / 2n) return null
  return eoaSend(eoaKey, a.address, QTEST_FUND)
}

/** Step 3: the first operation signed by both keys; it creates the account. */
export async function qtestActivate(k: QuantumKeys): Promise<QuantumReceipt & { op: Hex }> {
  const a = qtestAccount(k)
  return run(k, a, [{ to: a.address, value: 0n }])
}

/** A transfer out of the account, signed by ECDSA and ML-DSA-44. `amount` in ETH. */
export async function qtestSend(k: QuantumKeys, to: string, amount: string): Promise<QuantumReceipt & { op: Hex }> {
  if (!isAddress(to)) throw new Error('Not an address')
  const value = parseEther(amount)
  if (value <= 0n) throw new Error('Enter an amount')
  return run(k, qtestAccount(k), [{ to: to as `0x${string}`, value }])
}

async function run(k: QuantumKeys, a: QuantumAccountInfo, calls: { to: `0x${string}`; value: bigint }[]) {
  const p = await prepareQuantumOp(net(), D(), a, k, calls)
  const op = await sendQuantumOp(net(), k, p)
  const r = await waitQuantum(net(), op, { timeoutMs: 180_000 })
  if (!r.success) throw new Error('The operation reverted on chain')
  return { ...r, op }
}
