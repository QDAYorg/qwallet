// Hyperliquid's two signing schemes, as the official Python SDK does them
// (https://github.com/hyperliquid-dex/hyperliquid-python-sdk, hyperliquid/utils/signing.py) and the docs describe
// (https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/signing):
//  - L1 actions (order, cancel, updateLeverage…): keccak256(msgpack(action) ‖ nonce u64 BE ‖ vault flag [‖ vault]
//    [‖ 0x00 ‖ expiresAfter u64 BE]) is the `connectionId` of a "phantom agent" {source: 'a' mainnet / 'b' testnet},
//    signed as EIP-712 `Agent(string source,bytes32 connectionId)` in the domain {name 'Exchange', version '1',
//    chainId 1337, verifyingContract 0x0}. (signing.py: action_hash, construct_phantom_agent, l1_payload)
//  - user-signed actions (withdraw3, approveAgent, usdSend…): the action's own fields as EIP-712 in the domain
//    {name 'HyperliquidSignTransaction', version '1', chainId = signatureChainId, verifyingContract 0x0}, primary type
//    'HyperliquidTransaction:<Name>'. (signing.py: user_signed_payload, sign_user_signed_action)
// Tested against the SDK's published vectors (tests/signing_test.py): see tests/hyperliquid.test.ts.
// EIP-712 is encoded here by hand (flat structs only, the types these actions use), so the ':' in the primary type
// name is hashed exactly as the SDK's eth_account does.
import { concat, hexToBytes, keccak256, numberToHex, padHex, stringToBytes, toHex, type Hex } from 'viem'
import { privateKeyToAddress, sign } from 'viem/accounts'
import { packb, type Packable } from './msgpack'

export interface HlSignature {
  r: Hex
  s: Hex
  v: number
}
export type Field = { name: string; type: 'string' | 'address' | 'uint64' | 'uint256' | 'bool' | 'bytes32' }

const ZERO = '0x0000000000000000000000000000000000000000'
const DOMAIN_TYPE: Field[] = [
  { name: 'name', type: 'string' },
  { name: 'version', type: 'string' },
  { name: 'chainId', type: 'uint256' },
  { name: 'verifyingContract', type: 'address' }
]

const typeString = (primary: string, fields: Field[]) => `${primary}(${fields.map((f) => `${f.type} ${f.name}`).join(',')})`

function encodeValue(f: Field, v: unknown): Hex {
  switch (f.type) {
    case 'string':
      return keccak256(stringToBytes(String(v)))
    case 'bytes32': {
      const h = typeof v === 'string' ? (v as Hex) : toHex(v as Uint8Array)
      if (hexToBytes(h).length !== 32) throw new Error(`${f.name}: needs 32 bytes`)
      return h
    }
    case 'address': {
      const a = String(v)
      if (!/^0x[0-9a-fA-F]{40}$/.test(a)) throw new Error(`${f.name}: invalid address`)
      return padHex(a.toLowerCase() as Hex, { size: 32 })
    }
    case 'bool':
      return numberToHex(v ? 1 : 0, { size: 32 })
    case 'uint64':
    case 'uint256': {
      const n = BigInt(v as number | bigint | string)
      if (n < 0n || (f.type === 'uint64' && n >= 1n << 64n)) throw new Error(`${f.name}: out of range`)
      return numberToHex(n, { size: 32 })
    }
  }
}

/** hashStruct of a flat EIP-712 struct. */
export function hashStruct(primary: string, fields: Field[], message: Record<string, unknown>): Hex {
  const typeHash = keccak256(stringToBytes(typeString(primary, fields)))
  return keccak256(concat([typeHash, ...fields.map((f) => encodeValue(f, message[f.name]))]))
}
/** The EIP-712 digest: keccak256(0x1901 ‖ domainSeparator ‖ hashStruct(message)). */
export function typedDigest(domain: { name: string; version: string; chainId: number | bigint }, primary: string, fields: Field[], message: Record<string, unknown>): Hex {
  const sep = hashStruct('EIP712Domain', DOMAIN_TYPE, { ...domain, verifyingContract: ZERO })
  return keccak256(concat(['0x1901', sep, hashStruct(primary, fields, message)]))
}

async function signDigest(key: Uint8Array, digest: Hex): Promise<HlSignature> {
  const s = await sign({ hash: digest, privateKey: toHex(key) })
  return { r: s.r, s: s.s, v: Number(s.v ?? 27n + BigInt(s.yParity ?? 0)) }
}

/** signing.py action_hash: msgpack(action) ‖ nonce (8 bytes BE) ‖ vault flag and address ‖ optional expiresAfter. */
export function actionHash(action: Packable, nonce: number | bigint, vault?: string | null, expiresAfter?: number | bigint | null): Hex {
  const u64 = (x: number | bigint) => hexToBytes(numberToHex(BigInt(x), { size: 8 }))
  const parts: Uint8Array[] = [packb(action), u64(nonce)]
  if (vault) parts.push(new Uint8Array([1]), hexToBytes(vault.toLowerCase() as Hex))
  else parts.push(new Uint8Array([0]))
  if (expiresAfter !== undefined && expiresAfter !== null) parts.push(new Uint8Array([0]), u64(expiresAfter))
  return keccak256(concat(parts.map((p) => toHex(p))))
}

const AGENT: Field[] = [
  { name: 'source', type: 'string' },
  { name: 'connectionId', type: 'bytes32' }
]
/** The digest an L1 action's signer signs (phantom agent, domain "Exchange", chainId 1337). */
export function l1Digest(action: Packable, nonce: number | bigint, mainnet: boolean, vault?: string | null, expiresAfter?: number | bigint | null): Hex {
  const connectionId = actionHash(action, nonce, vault, expiresAfter)
  return typedDigest({ name: 'Exchange', version: '1', chainId: 1337 }, 'Agent', AGENT, { source: mainnet ? 'a' : 'b', connectionId })
}
/** signing.py sign_l1_action. */
export const signL1Action = (key: Uint8Array, action: Packable, nonce: number | bigint, mainnet: boolean, vault?: string | null, expiresAfter?: number | bigint | null) => signDigest(key, l1Digest(action, nonce, mainnet, vault, expiresAfter))

/** EIP-712 fields of the user-signed actions (signing.py: WITHDRAW_SIGN_TYPES, sign_agent, USD_SEND_SIGN_TYPES). */
export const USER_TYPES = {
  'HyperliquidTransaction:Withdraw': [
    { name: 'hyperliquidChain', type: 'string' },
    { name: 'destination', type: 'string' },
    { name: 'amount', type: 'string' },
    { name: 'time', type: 'uint64' }
  ],
  'HyperliquidTransaction:UsdSend': [
    { name: 'hyperliquidChain', type: 'string' },
    { name: 'destination', type: 'string' },
    { name: 'amount', type: 'string' },
    { name: 'time', type: 'uint64' }
  ],
  'HyperliquidTransaction:ApproveAgent': [
    { name: 'hyperliquidChain', type: 'string' },
    { name: 'agentAddress', type: 'address' },
    { name: 'agentName', type: 'string' },
    { name: 'nonce', type: 'uint64' }
  ]
} satisfies Record<string, Field[]>
export type UserPrimary = keyof typeof USER_TYPES

/**
 * The SDK's signatureChainId for user-signed actions ("can be any chain", signing.py sign_user_signed_action): 0x66eee
 * (421614). The domain's chainId is this value, and the action carries it, so Hyperliquid checks the same one.
 */
export const SIGNATURE_CHAIN_ID = '0x66eee'

/** The digest of a user-signed action: `action` already holds signatureChainId and hyperliquidChain. */
export function userDigest(primary: UserPrimary, action: Record<string, unknown>): Hex {
  const chainId = BigInt(String(action.signatureChainId))
  return typedDigest({ name: 'HyperliquidSignTransaction', version: '1', chainId }, primary, USER_TYPES[primary], action)
}
/** signing.py sign_user_signed_action: sets signatureChainId and hyperliquidChain on `action`, then signs it. */
export async function signUserAction(key: Uint8Array, primary: UserPrimary, action: Record<string, unknown>, mainnet: boolean): Promise<HlSignature> {
  action.signatureChainId = SIGNATURE_CHAIN_ID
  action.hyperliquidChain = mainnet ? 'Mainnet' : 'Testnet'
  return signDigest(key, userDigest(primary, action))
}

export const addressOfKey = (key: Uint8Array) => privateKeyToAddress(toHex(key))
