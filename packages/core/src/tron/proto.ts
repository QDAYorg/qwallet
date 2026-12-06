// Minimal protobuf for the Tron transactions this wallet signs: a TRX TransferContract, a TRC20
// transfer(address,uint256) through TriggerSmartContract, and the Stake 2.0 contracts (freeze, unfreeze,
// withdraw expired unfreezes, vote for super representatives, withdraw rewards). We build raw_data
// ourselves, so a remote node never hands us bytes to sign.
// Field numbers (java-tron, protocol/src/main/protos):
//   core/Tron.proto  Transaction { raw raw_data = 1; repeated bytes signature = 2 }
//                    Transaction.raw { ref_block_bytes = 1; ref_block_hash = 4; expiration = 8;
//                                      repeated Contract contract = 11; timestamp = 14; fee_limit = 18 }
//                    Transaction.Contract { ContractType type = 1; google.protobuf.Any parameter = 2 }
//   google.protobuf.Any { type_url = 1; value = 2 }
//   core/contract/balance_contract.proto TransferContract { owner_address = 1; to_address = 2; amount = 3 }
//   core/contract/smart_contract.proto   TriggerSmartContract { owner_address = 1; contract_address = 2;
//                                          call_value = 3; data = 4; call_token_value = 5; token_id = 6 }
//   core/contract/balance_contract.proto FreezeBalanceV2Contract { owner_address = 1; frozen_balance = 2; resource = 3 }
//                                        UnfreezeBalanceV2Contract { owner_address = 1; unfreeze_balance = 2; resource = 3 }
//                                        WithdrawExpireUnfreezeContract { owner_address = 1 }
//                                        WithdrawBalanceContract { owner_address = 1 }
//   core/contract/witness_contract.proto VoteWitnessContract { owner_address = 1; repeated Vote votes = 2; support = 3 }
//                                        Vote { vote_address = 1; vote_count = 2 }
//   core/contract/common.proto           ResourceCode { BANDWIDTH = 0; ENERGY = 1; TRON_POWER = 2 } (0 is left off the wire)
//   ContractType: TransferContract 1, VoteWitnessContract 4, WithdrawBalanceContract 13, TriggerSmartContract 31,
//                 FreezeBalanceV2Contract 54, UnfreezeBalanceV2Contract 55, WithdrawExpireUnfreezeContract 56
//   (java-tron master 4e8389f: protocol/src/main/protos/core/Tron.proto and core/contract/*.proto)
// The decoder is strict on purpose: it accepts exactly what the encoder produces (no memo, no
// permission id, no TRX attached to a contract call, one contract, canonical field order).
import { concat, eqBytes, fromHex, fromUtf8, toHex, utf8 } from '../bytes'
import { tronAddressFromBytes, tronAddressToBytes } from './address'

export const INT64_MAX = (1n << 63n) - 1n

/** Stake 2.0 resources a freeze buys (TRON_POWER is refused by the network while the new resource model is off). */
export type TronResource = 'BANDWIDTH' | 'ENERGY'
export type TronContract =
  | { type: 'TransferContract'; owner: string; to: string; amount: bigint }
  | { type: 'TriggerSmartContract'; owner: string; contract: string; data: Uint8Array }
  | { type: 'FreezeBalanceV2Contract'; owner: string; amount: bigint; resource: TronResource }
  | { type: 'UnfreezeBalanceV2Contract'; owner: string; amount: bigint; resource: TronResource }
  | { type: 'WithdrawExpireUnfreezeContract'; owner: string }
  | { type: 'VoteWitnessContract'; owner: string; votes: { address: string; count: bigint }[] }
  | { type: 'WithdrawBalanceContract'; owner: string }

export interface TronRaw {
  refBlockBytes: Uint8Array // bytes 6..8 of the reference block id (low 16 bits of its number)
  refBlockHash: Uint8Array // bytes 8..16 of the reference block id
  expiration: number // ms since epoch
  timestamp: number // ms since epoch
  feeLimit?: bigint // sun; only for TriggerSmartContract
  contract: TronContract
}

const CONTRACT_TYPE = { TransferContract: 1, VoteWitnessContract: 4, WithdrawBalanceContract: 13, TriggerSmartContract: 31, FreezeBalanceV2Contract: 54, UnfreezeBalanceV2Contract: 55, WithdrawExpireUnfreezeContract: 56 } as const
const TYPE_OF = new Map<bigint, TronContract['type']>(Object.entries(CONTRACT_TYPE).map(([k, v]) => [BigInt(v), k as TronContract['type']]))
const RESOURCE_CODE: Record<TronResource, bigint> = { BANDWIDTH: 0n, ENERGY: 1n }
/** The network's limit of votes in one VoteWitnessContract (Parameter.MAX_VOTE_NUMBER). */
export const TRON_MAX_VOTES = 30
const typeUrl = (t: TronContract['type']) => `type.googleapis.com/protocol.${t}`

function varint(n: bigint): Uint8Array {
  if (n < 0n || n >= 1n << 64n) throw new Error('varint out of range')
  const out: number[] = []
  while (n > 0x7fn) {
    out.push(Number(n & 0x7fn) | 0x80)
    n >>= 7n
  }
  out.push(Number(n))
  return Uint8Array.from(out)
}

type Value = bigint | Uint8Array | undefined

/** Fields must be given in ascending order. proto3 defaults (0, empty) are left out, as protoc does. */
function message(fields: [number, Value][]): Uint8Array {
  const parts: Uint8Array[] = []
  for (const [num, v] of fields) {
    if (v === undefined) continue
    if (typeof v === 'bigint') {
      if (v === 0n) continue
      if (v < 0n || v > INT64_MAX) throw new Error(`protobuf field ${num}: int64 out of range`)
      parts.push(varint(BigInt(num << 3)), varint(v))
    } else {
      if (!v.length) continue
      parts.push(varint(BigInt((num << 3) | 2)), varint(BigInt(v.length)), v)
    }
  }
  return concat(...parts)
}

/** Reads a flat message whose fields are all listed in `spec`; anything else throws. */
function readMessage(b: Uint8Array, spec: Record<number, 'int' | 'bytes'>, what: string): Map<number, bigint | Uint8Array> {
  const out = new Map<number, bigint | Uint8Array>()
  let i = 0
  const readVarint = () => {
    let r = 0n
    for (let k = 0; k < 10; k++) {
      if (i >= b.length) throw new Error(`${what}: truncated`)
      const x = b[i++]
      r |= BigInt(x & 0x7f) << BigInt(7 * k)
      if (!(x & 0x80)) return r
    }
    throw new Error(`${what}: bad varint`)
  }
  while (i < b.length) {
    const key = readVarint()
    const num = Number(key >> 3n)
    const wire = Number(key & 7n)
    const kind = spec[num]
    if (!kind) throw new Error(`${what}: unexpected field ${num}`)
    if (out.has(num)) throw new Error(`${what}: field ${num} repeated`)
    if (kind === 'int') {
      if (wire !== 0) throw new Error(`${what}: field ${num} has wire type ${wire}`)
      const v = readVarint()
      if (v > INT64_MAX) throw new Error(`${what}: field ${num} is negative or too large`)
      out.set(num, v)
    } else {
      if (wire !== 2) throw new Error(`${what}: field ${num} has wire type ${wire}`)
      const len = readVarint()
      if (len > BigInt(b.length - i)) throw new Error(`${what}: truncated`)
      out.set(num, b.slice(i, i + Number(len)))
      i += Number(len)
    }
  }
  return out
}

/** Length-delimited fields of a message in order (for the one message with a repeated field). */
function splitFields(b: Uint8Array, what: string): [number, Uint8Array][] {
  const out: [number, Uint8Array][] = []
  let i = 0
  const readVarint = () => {
    let r = 0n
    for (let k = 0; k < 10; k++) {
      if (i >= b.length) throw new Error(`${what}: truncated`)
      const x = b[i++]
      r |= BigInt(x & 0x7f) << BigInt(7 * k)
      if (!(x & 0x80)) return r
    }
    throw new Error(`${what}: bad varint`)
  }
  while (i < b.length) {
    const key = readVarint()
    if ((key & 7n) !== 2n) throw new Error(`${what}: field ${key >> 3n} has wire type ${key & 7n}`)
    const len = readVarint()
    if (len > BigInt(b.length - i)) throw new Error(`${what}: truncated`)
    out.push([Number(key >> 3n), b.slice(i, i + Number(len))])
    i += Number(len)
  }
  return out
}

const getBytes = (m: Map<number, bigint | Uint8Array>, n: number) => {
  const v = m.get(n)
  return v instanceof Uint8Array ? v : new Uint8Array(0)
}
const getInt = (m: Map<number, bigint | Uint8Array>, n: number) => {
  const v = m.get(n)
  return typeof v === 'bigint' ? v : 0n
}
const safeNumber = (v: bigint, what: string) => {
  if (v > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error(`${what} out of range`)
  return Number(v)
}

export function encodeTronRaw(r: TronRaw): Uint8Array {
  if (r.refBlockBytes.length !== 2 || r.refBlockHash.length !== 8) throw new Error('bad reference block')
  if (!Number.isSafeInteger(r.expiration) || !Number.isSafeInteger(r.timestamp) || r.expiration <= 0 || r.timestamp <= 0) throw new Error('bad expiration or timestamp')
  const c = r.contract
  let value: Uint8Array
  if (c.type === 'TriggerSmartContract') {
    if (!c.data.length) throw new Error('empty call data')
    if (r.feeLimit === undefined || r.feeLimit <= 0n) throw new Error('fee_limit is required for contract calls')
    value = message([[1, tronAddressToBytes(c.owner)], [2, tronAddressToBytes(c.contract)], [4, c.data]])
  } else {
    if (r.feeLimit !== undefined) throw new Error('fee_limit is only for contract calls')
    const owner = tronAddressToBytes(c.owner)
    if (c.type === 'TransferContract') {
      if (c.amount <= 0n || c.amount > INT64_MAX) throw new Error('bad amount')
      value = message([[1, owner], [2, tronAddressToBytes(c.to)], [3, c.amount]])
    } else if (c.type === 'FreezeBalanceV2Contract' || c.type === 'UnfreezeBalanceV2Contract') {
      if (c.amount <= 0n || c.amount > INT64_MAX) throw new Error('bad amount')
      if (!(c.resource in RESOURCE_CODE)) throw new Error('bad resource')
      value = message([[1, owner], [2, c.amount], [3, RESOURCE_CODE[c.resource]]])
    } else if (c.type === 'VoteWitnessContract') {
      if (!c.votes.length || c.votes.length > TRON_MAX_VOTES) throw new Error('bad number of votes')
      const seen = new Set<string>()
      const votes = c.votes.map((v): [number, Value] => {
        if (v.count <= 0n || v.count > INT64_MAX) throw new Error('bad vote count')
        if (seen.has(v.address)) throw new Error('the same witness twice')
        seen.add(v.address)
        return [2, message([[1, tronAddressToBytes(v.address)], [2, v.count]])]
      })
      value = message([[1, owner], ...votes])
    } else value = message([[1, owner]])
  }
  const any = message([[1, utf8(typeUrl(c.type))], [2, value]])
  const contract = message([[1, BigInt(CONTRACT_TYPE[c.type])], [2, any]])
  return message([[1, r.refBlockBytes], [4, r.refBlockHash], [8, BigInt(r.expiration)], [11, contract], [14, BigInt(r.timestamp)], [18, r.feeLimit]])
}

export function decodeTronRaw(raw: Uint8Array): TronRaw {
  const f = readMessage(raw, { 1: 'bytes', 4: 'bytes', 8: 'int', 11: 'bytes', 14: 'int', 18: 'int' }, 'raw_data')
  const c = readMessage(getBytes(f, 11), { 1: 'int', 2: 'bytes' }, 'contract')
  const any = readMessage(getBytes(c, 2), { 1: 'bytes', 2: 'bytes' }, 'parameter')
  const code = getInt(c, 1)
  const type = TYPE_OF.get(code)
  if (!type) throw new Error(`unsupported contract type ${code}`)
  if (fromUtf8(getBytes(any, 1)) !== typeUrl(type)) throw new Error('contract type_url does not match its type')
  const body = getBytes(any, 2)
  let contract: TronContract
  if (type === 'TransferContract') {
    const v = readMessage(body, { 1: 'bytes', 2: 'bytes', 3: 'int' }, 'TransferContract')
    contract = { type, owner: tronAddressFromBytes(getBytes(v, 1)), to: tronAddressFromBytes(getBytes(v, 2)), amount: getInt(v, 3) }
  } else if (type === 'TriggerSmartContract') {
    const v = readMessage(body, { 1: 'bytes', 2: 'bytes', 4: 'bytes' }, 'TriggerSmartContract')
    contract = { type, owner: tronAddressFromBytes(getBytes(v, 1)), contract: tronAddressFromBytes(getBytes(v, 2)), data: getBytes(v, 4) }
  } else if (type === 'FreezeBalanceV2Contract' || type === 'UnfreezeBalanceV2Contract') {
    const v = readMessage(body, { 1: 'bytes', 2: 'int', 3: 'int' }, type)
    const rc = getInt(v, 3)
    const resource = rc === 0n ? 'BANDWIDTH' : rc === 1n ? 'ENERGY' : undefined
    if (!resource) throw new Error(`${type}: unsupported resource ${rc}`)
    contract = { type, owner: tronAddressFromBytes(getBytes(v, 1)), amount: getInt(v, 2), resource }
  } else if (type === 'VoteWitnessContract') {
    // the only message with a repeated field: the owner (1) once, then the votes (2) in order
    const parts = splitFields(body, 'VoteWitnessContract')
    if (!parts.length || parts[0][0] !== 1 || parts.slice(1).some((x) => x[0] !== 2)) throw new Error('VoteWitnessContract: unexpected fields')
    const votes = parts.slice(1).map(([, b]) => {
      const v = readMessage(b, { 1: 'bytes', 2: 'int' }, 'Vote')
      return { address: tronAddressFromBytes(getBytes(v, 1)), count: getInt(v, 2) }
    })
    contract = { type, owner: tronAddressFromBytes(parts[0][1]), votes }
  } else {
    const v = readMessage(body, { 1: 'bytes' }, type)
    contract = { type, owner: tronAddressFromBytes(getBytes(v, 1)) }
  }
  const out: TronRaw = {
    refBlockBytes: getBytes(f, 1),
    refBlockHash: getBytes(f, 4),
    expiration: safeNumber(getInt(f, 8), 'expiration'),
    timestamp: safeNumber(getInt(f, 14), 'timestamp'),
    ...(f.has(18) ? { feeLimit: getInt(f, 18) } : {}),
    contract
  }
  // Re-encoding must give the same bytes: no hidden fields, no non-minimal varints, no reordering.
  if (!eqBytes(encodeTronRaw(out), raw)) throw new Error('raw_data is not in canonical form')
  return out
}

/** Signed transaction as /wallet/broadcasthex expects it. */
export const encodeTronTransaction = (raw: Uint8Array, signature: Uint8Array) => {
  if (signature.length !== 65) throw new Error('bad signature length')
  return message([[1, raw], [2, signature]])
}

/** Bandwidth java-tron charges: size of the signed transaction plus 64 bytes reserved for the result. */
export const tronBandwidth = (raw: Uint8Array) => encodeTronTransaction(raw, new Uint8Array(65)).length + 64

// ---- TRC20 transfer(address,uint256) call data ----

export const TRC20_TRANSFER_SELECTOR = fromHex('a9059cbb') // keccak256('transfer(address,uint256)')[0..4]

/** ABI word for an address: 12 zero bytes + the 20 address bytes (without 0x41). */
export const abiAddress = (a: string) => concat(new Uint8Array(12), tronAddressToBytes(a).subarray(1))

export function trc20TransferData(to: string, amount: bigint): Uint8Array {
  if (amount <= 0n || amount >= 1n << 256n) throw new Error('bad amount')
  return concat(TRC20_TRANSFER_SELECTOR, abiAddress(to), fromHex(amount.toString(16).padStart(64, '0')))
}

export function decodeTrc20Transfer(data: Uint8Array): { to: string; amount: bigint } {
  if (data.length !== 68 || !eqBytes(data.subarray(0, 4), TRC20_TRANSFER_SELECTOR) || data.subarray(4, 16).some((x) => x !== 0)) throw new Error('not a TRC20 transfer call')
  return { to: tronAddressFromBytes(concat(Uint8Array.of(0x41), data.subarray(16, 36))), amount: BigInt('0x' + toHex(data.subarray(36))) }
}
