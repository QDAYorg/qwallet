// Addresses and call encoding of a QDAY quantum account (contracts/src/QdayAccount.sol, QdayAccountFactory.sol).
// Everything here is offline math: the blob address is a CREATE2 hash of the prepared key, the account address a
// CREATE2 hash of (owner, blob address, index), so the wallet knows its address before anything is deployed.
import { concat, encodeAbiParameters, encodeFunctionData, getContractAddress, keccak256, numberToHex, toHex, type Hex } from 'viem'
import { prepareBlob } from './mldsa'
import type { QuantumKeys } from './keys'

export const ENTRY_POINT_07 = '0x0000000071727De22E5E9d8BAf0edAc6f37da032' as const

export interface QuantumDeployment {
  factory: `0x${string}`
  /** QdayAccount implementation the factory made in its constructor (CREATE nonce 1 of the factory) */
  implementation: `0x${string}`
}

/**
 * Where the factory lives, per chain. Filled in after `contracts/script/Deploy.s.sol` runs on that chain;
 * a chain without an entry has no quantum accounts.
 */
export const QUANTUM_DEPLOYMENTS: Record<number, QuantumDeployment> = {
  // Robinhood Chain Testnet, deployed 2026-12-06 (contracts/broadcast/Deploy.s.sol/46630/run-latest.json)
  46630: { factory: '0xC15BF1a92FC562420858942108c460b4551CFFa5', implementation: '0xD42314f60cd68B4A550AedE0B6b9354743A6C4BD' },
}

export const implementationOf = (factory: `0x${string}`) => getContractAddress({ from: factory, nonce: 1n })

export function blobInitCode(blob: Uint8Array): Hex {
  if (blob.length > 0xffff) throw new Error('Blob too large')
  return concat(['0x61', numberToHex(blob.length, { size: 2 }), '0x80600a5f395ff3', toHex(blob)])
}

export const blobAddress = (factory: `0x${string}`, blob: Uint8Array) =>
  getContractAddress({ opcode: 'CREATE2', from: factory, salt: numberToHex(0, { size: 32 }), bytecodeHash: keccak256(blobInitCode(blob)) })

const cloneCode = (impl: `0x${string}`): Hex => concat(['0x3d602d80600a3d3981f3363d3d373d3d3d363d73', impl, '0x5af43d82803e903d91602b57fd5bf3'])

export function accountAddress(d: QuantumDeployment, owner: `0x${string}`, blob: `0x${string}`, index = 0n): `0x${string}` {
  const salt = keccak256(encodeAbiParameters([{ type: 'address' }, { type: 'address' }, { type: 'uint256' }], [owner, blob, index]))
  return getContractAddress({ opcode: 'CREATE2', from: d.factory, salt, bytecodeHash: keccak256(cloneCode(d.implementation)) })
}

export interface QuantumAccountInfo {
  address: `0x${string}`
  owner: `0x${string}`
  blob: Uint8Array
  blobAddress: `0x${string}`
  index: bigint
}

/** The account a set of quantum keys controls on a deployment. `index` 0 unless the user made more than one. */
export function quantumAccount(d: QuantumDeployment, k: QuantumKeys, index = 0n): QuantumAccountInfo {
  const blob = prepareBlob(k.mldsa.publicKey)
  const bAddr = blobAddress(d.factory, blob)
  return { address: accountAddress(d, k.owner.address, bAddr, index), owner: k.owner.address, blob, blobAddress: bAddr, index }
}

export const factoryAbi = [
  { type: 'function', name: 'deployBlob', stateMutability: 'nonpayable', inputs: [{ name: 'blob', type: 'bytes' }], outputs: [{ type: 'address' }] },
  {
    type: 'function',
    name: 'createAccount',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'owner', type: 'address' },
      { name: 'pkBlob', type: 'address' },
      { name: 'index', type: 'uint256' },
    ],
    outputs: [{ type: 'address' }],
  },
] as const

export const accountAbi = [
  {
    type: 'function',
    name: 'execute',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'to', type: 'address' },
      { name: 'value', type: 'uint256' },
      { name: 'data', type: 'bytes' },
    ],
    outputs: [],
  },
  {
    type: 'function',
    name: 'executeBatch',
    stateMutability: 'nonpayable',
    inputs: [
      {
        name: 'calls',
        type: 'tuple[]',
        components: [
          { name: 'to', type: 'address' },
          { name: 'value', type: 'uint256' },
          { name: 'data', type: 'bytes' },
        ],
      },
    ],
    outputs: [],
  },
  { type: 'function', name: 'owner', stateMutability: 'view', inputs: [], outputs: [{ type: 'address' }] },
  { type: 'function', name: 'pkBlob', stateMutability: 'view', inputs: [], outputs: [{ type: 'address' }] },
] as const

export interface QuantumCall {
  to: `0x${string}`
  value?: bigint
  data?: Hex
}

export function encodeCalls(calls: QuantumCall[]): Hex {
  if (!calls.length) throw new Error('Nothing to send')
  if (calls.length === 1) {
    const c = calls[0]
    return encodeFunctionData({ abi: accountAbi, functionName: 'execute', args: [c.to, c.value ?? 0n, c.data ?? '0x'] })
  }
  return encodeFunctionData({ abi: accountAbi, functionName: 'executeBatch', args: [calls.map((c) => ({ to: c.to, value: c.value ?? 0n, data: c.data ?? '0x' }))] })
}

/** Calldata for the ordinary transaction (from any funded address) that publishes the prepared key. */
export const deployBlobData = (blob: Uint8Array) => encodeFunctionData({ abi: factoryAbi, functionName: 'deployBlob', args: [toHex(blob)] })

export const createAccountData = (a: QuantumAccountInfo) => encodeFunctionData({ abi: factoryAbi, functionName: 'createAccount', args: [a.owner, a.blobAddress, a.index] })
