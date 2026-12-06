// Build, sign and send ERC-4337 v0.7 user operations for a QDAY quantum account, and wait for them.
// Gas is paid by the account itself in ETH (no paymaster). The bundler is any ERC-4337 bundler;
// the default is Pimlico's public endpoint, which serves Robinhood Chain and its testnet.
import { getUserOperationHash } from 'viem/account-abstraction'
import { encodeFunctionData, hexToBigInt, toHex, type Hex } from 'viem'
import { RpcError, jsonRpc, type Rpc } from '../rpc'
import { ENTRY_POINT_07, createAccountData, encodeCalls, type QuantumAccountInfo, type QuantumCall, type QuantumDeployment } from './account'
import { signDigest, type QuantumKeys } from './keys'

export const defaultBundler = (chainId: number) => `https://public.pimlico.io/v2/${chainId}/rpc`

export interface QuantumNet {
  chainId: number
  /** the chain's JSON-RPC */
  rpc: Rpc
  /** an ERC-4337 bundler for the chain */
  bundler: Rpc
}

export const quantumNet = (chainId: number, rpcUrl: string, bundlerUrl = defaultBundler(chainId)): QuantumNet => ({ chainId, rpc: jsonRpc(rpcUrl), bundler: jsonRpc(bundlerUrl) })

/** The unpacked v0.7 user operation, as bundlers take it over JSON-RPC. */
export interface UserOp {
  sender: `0x${string}`
  nonce: bigint
  factory?: `0x${string}`
  factoryData?: Hex
  callData: Hex
  callGasLimit: bigint
  verificationGasLimit: bigint
  preVerificationGas: bigint
  maxFeePerGas: bigint
  maxPriorityFeePerGas: bigint
  signature: Hex
}

/** The key blob is not on chain yet: one ordinary transaction to factory.deployBlob(blob) has to come first. */
export class QuantumKeyNotPublishedError extends Error {
  constructor(public blobAddress: `0x${string}`) {
    super('The quantum key is not published on chain yet')
  }
}

/** The account cannot pay for its own gas. `need` is the worst case the EntryPoint reserves, in wei. */
export class QuantumGasError extends Error {
  constructor(
    public need: bigint,
    public have: bigint
  ) {
    super('Not enough ETH on the quantum account to pay for gas')
  }
}

/**
 * The bundler got the operation but its answer was lost. It may still land: look it up by `hash` with
 * quantumReceipt before sending anything again. Never reported as a plain failure to retry.
 */
export class QuantumSendUnknownError extends Error {
  constructor(public hash: Hex) {
    super('Sent, but the bundler did not answer. Check the activity before sending again.')
  }
}

const rpcOp = (op: UserOp) => ({
  sender: op.sender,
  nonce: toHex(op.nonce),
  ...(op.factory ? { factory: op.factory, factoryData: op.factoryData ?? '0x' } : {}),
  callData: op.callData,
  callGasLimit: toHex(op.callGasLimit),
  verificationGasLimit: toHex(op.verificationGasLimit),
  preVerificationGas: toHex(op.preVerificationGas),
  maxFeePerGas: toHex(op.maxFeePerGas),
  maxPriorityFeePerGas: toHex(op.maxPriorityFeePerGas),
  signature: op.signature,
})

const getNonceAbi = [
  {
    type: 'function',
    name: 'getNonce',
    stateMutability: 'view',
    inputs: [
      { name: 'sender', type: 'address' },
      { name: 'key', type: 'uint192' },
    ],
    outputs: [{ type: 'uint256' }],
  },
] as const

async function fees(net: QuantumNet): Promise<{ maxFeePerGas: bigint; maxPriorityFeePerGas: bigint }> {
  try {
    const r = await net.bundler<{ standard: { maxFeePerGas: Hex; maxPriorityFeePerGas: Hex } }>('pimlico_getUserOperationGasPrice')
    return { maxFeePerGas: hexToBigInt(r.standard.maxFeePerGas), maxPriorityFeePerGas: hexToBigInt(r.standard.maxPriorityFeePerGas) }
  } catch {
    const price = hexToBigInt(await net.rpc<Hex>('eth_gasPrice'))
    return { maxFeePerGas: price * 2n, maxPriorityFeePerGas: 0n }
  }
}

const pct = (v: bigint, p: bigint) => (v * (100n + p)) / 100n

/** Is the account already deployed, and is the key blob behind it on chain? */
export async function quantumState(net: QuantumNet, a: QuantumAccountInfo): Promise<{ deployed: boolean; keyPublished: boolean; balance: bigint }> {
  const [code, blobCode, bal] = await Promise.all([
    net.rpc<Hex>('eth_getCode', [a.address, 'latest']),
    net.rpc<Hex>('eth_getCode', [a.blobAddress, 'latest']),
    net.rpc<Hex>('eth_getBalance', [a.address, 'latest']),
  ])
  return { deployed: code !== '0x' && code.length > 2, keyPublished: (blobCode.length - 2) / 2 === a.blob.length, balance: hexToBigInt(bal) }
}

export interface PreparedOp {
  op: UserOp
  hash: Hex
  /** the most the EntryPoint can charge the account, in wei */
  maxCost: bigint
}

/**
 * A ready-to-sign operation: nonce, initCode on the first use, bundler gas estimate (with a stub signature of the
 * real shape, so verification gas is measured on the full ML-DSA path), fees and the hash to sign.
 */
export async function prepareQuantumOp(net: QuantumNet, d: QuantumDeployment, a: QuantumAccountInfo, k: QuantumKeys, calls: QuantumCall[]): Promise<PreparedOp> {
  const st = await quantumState(net, a)
  if (!st.deployed && !st.keyPublished) throw new QuantumKeyNotPublishedError(a.blobAddress)
  const nonceHex = await net.rpc<Hex>('eth_call', [{ to: ENTRY_POINT_07, data: encodeFunctionData({ abi: getNonceAbi, functionName: 'getNonce', args: [a.address, 0n] }) }, 'latest'])
  const f = await fees(net)
  const stub = toHex(signDigest(k, new Uint8Array(32).fill(0x11)))
  const op: UserOp = {
    sender: a.address,
    nonce: hexToBigInt(nonceHex),
    ...(st.deployed ? {} : { factory: d.factory, factoryData: createAccountData(a) }),
    callData: encodeCalls(calls),
    callGasLimit: 0n,
    verificationGasLimit: 0n,
    preVerificationGas: 0n,
    ...f,
    signature: stub,
  }
  const est = await net.bundler<{ callGasLimit: Hex; verificationGasLimit: Hex; preVerificationGas: Hex }>('eth_estimateUserOperationGas', [rpcOp(op), ENTRY_POINT_07])
  // ML-DSA verification gas moves a little with the signature; Arbitrum's L1 share of preVerificationGas moves with L1 prices
  op.callGasLimit = pct(hexToBigInt(est.callGasLimit), 10n)
  op.verificationGasLimit = pct(hexToBigInt(est.verificationGasLimit), 15n)
  op.preVerificationGas = pct(hexToBigInt(est.preVerificationGas), 15n)
  const maxCost = (op.callGasLimit + op.verificationGasLimit + op.preVerificationGas) * op.maxFeePerGas
  if (st.balance < maxCost) throw new QuantumGasError(maxCost, st.balance)
  return { op, hash: userOpHash(net.chainId, op), maxCost }
}

export function userOpHash(chainId: number, op: UserOp): Hex {
  return getUserOperationHash({ chainId, entryPointAddress: ENTRY_POINT_07, entryPointVersion: '0.7', userOperation: { ...op, signature: '0x' } as any })
}

/** Sign with both keys and hand the operation to the bundler. Returns the user operation hash. */
export async function sendQuantumOp(net: QuantumNet, k: QuantumKeys, p: PreparedOp): Promise<Hex> {
  // recompute rather than trust p.hash, so a mutated op can never be signed under a stale hash
  const hash = userOpHash(net.chainId, p.op)
  const op = { ...p.op, signature: toHex(signDigest(k, hexToBytes32(hash))) }
  try {
    const got = await net.bundler<Hex>('eth_sendUserOperation', [rpcOp(op), ENTRY_POINT_07])
    if (got.toLowerCase() !== hash.toLowerCase()) throw new Error('Bundler returned a different operation hash')
    return hash
  } catch (e) {
    // A JSON-RPC error with a code is a refusal: nothing was queued. Anything else may have reached the bundler.
    if (e instanceof RpcError && e.code !== undefined && !(e.code >= 500)) throw e
    throw new QuantumSendUnknownError(hash)
  }
}

export interface QuantumReceipt {
  success: boolean
  txHash: Hex
  /** wei the account paid */
  cost: bigint
}

export async function quantumReceipt(net: QuantumNet, hash: Hex): Promise<QuantumReceipt | null> {
  const r = await net.bundler<any>('eth_getUserOperationReceipt', [hash])
  if (!r) return null
  return { success: !!r.success, txHash: r.receipt?.transactionHash ?? r.transactionHash, cost: hexToBigInt(r.actualGasCost) }
}

export async function waitQuantum(net: QuantumNet, hash: Hex, opts: { timeoutMs?: number; everyMs?: number } = {}): Promise<QuantumReceipt> {
  const until = Date.now() + (opts.timeoutMs ?? 120_000)
  for (;;) {
    const r = await quantumReceipt(net, hash).catch(() => null)
    if (r) return r
    if (Date.now() > until) throw new QuantumSendUnknownError(hash)
    await new Promise((res) => setTimeout(res, opts.everyMs ?? 2000))
  }
}

function hexToBytes32(h: Hex): Uint8Array {
  const out = new Uint8Array(32)
  for (let i = 0; i < 32; i++) out[i] = parseInt(h.slice(2 + 2 * i, 4 + 2 * i), 16)
  return out
}
