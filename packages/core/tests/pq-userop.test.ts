// Quantum account user operations against a fake chain and a fake bundler: what is sent, and what happens when
// the bundler refuses, answers garbage or goes silent after taking the operation.
import { afterEach, describe, expect, it } from 'vitest'
import { hexToBytes, keccak256, numberToHex, recoverAddress, toHex, type Hex } from 'viem'
import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js'
import { entropyFromWords, pq } from '../src/index'
import { installFakeNet, rpcRoute, RpcFail, type FakeNet } from './reliability/helpers/fakeNet'
import { ABANDON } from './reliability/helpers/phrases'

const CHAIN = 'https://chain.test/rpc'
const BUNDLER = 'https://bundler.test/rpc'
const FACTORY = '0xfac7000000000000000000000000000000000001' as const
const D: pq.QuantumDeployment = { factory: FACTORY, implementation: pq.implementationOf(FACTORY) }
const k = pq.deriveQuantumKeys(entropyFromWords(ABANDON.split(' ')))
const acct = pq.quantumAccount(D, k)
const net = pq.quantumNet(46630, CHAIN, BUNDLER)
const RCPT = '0x000000000000000000000000000000000000b0b0' as const

let fake: FakeNet | undefined
afterEach(() => fake?.restore())

interface World {
  deployed?: boolean
  published?: boolean
  balance?: bigint
  send?: (op: any) => unknown
}

function world(w: World = {}) {
  const sent: any[] = []
  const chain = rpcRoute({
    eth_getCode: ([addr]) => {
      if (addr.toLowerCase() === acct.address.toLowerCase()) return w.deployed ? '0x3d3d' : '0x'
      if (addr.toLowerCase() === acct.blobAddress.toLowerCase()) return w.published === false ? '0x' : toHex(acct.blob)
      return '0x'
    },
    eth_getBalance: () => numberToHex(w.balance ?? 10n ** 18n),
    eth_call: () => numberToHex(7n, { size: 32 }),
    eth_gasPrice: () => numberToHex(20_000_000n),
  })
  const bundler = rpcRoute({
    pimlico_getUserOperationGasPrice: () => ({ standard: { maxFeePerGas: '0x1312d00', maxPriorityFeePerGas: '0x1e8480' } }),
    eth_estimateUserOperationGas: ([op]) => {
      // the stub signature must have the real shape so the bundler measures the full ML-DSA path
      expect((op.signature.length - 2) / 2).toBe(2485)
      return { callGasLimit: '0x186a0', verificationGasLimit: '0x16e360', preVerificationGas: '0x30d40' }
    },
    eth_sendUserOperation: ([op]) => {
      sent.push(op)
      return w.send ? w.send(op) : pq.userOpHash(46630, fromRpc(op))
    },
    eth_getUserOperationReceipt: () => ({ success: true, actualGasCost: '0x100', receipt: { transactionHash: '0x' + 'ab'.repeat(32) } }),
  })
  fake = installFakeNet((req) => (req.url === CHAIN ? chain(req) : req.url === BUNDLER ? bundler(req) : undefined))
  return { sent }
}

const big = (h: string | undefined) => (h ? BigInt(h) : 0n)
function fromRpc(op: any): pq.UserOp {
  return {
    sender: op.sender,
    nonce: big(op.nonce),
    factory: op.factory,
    factoryData: op.factoryData,
    callData: op.callData,
    callGasLimit: big(op.callGasLimit),
    verificationGasLimit: big(op.verificationGasLimit),
    preVerificationGas: big(op.preVerificationGas),
    maxFeePerGas: big(op.maxFeePerGas),
    maxPriorityFeePerGas: big(op.maxPriorityFeePerGas),
    signature: op.signature,
  }
}

describe('quantum user operations', () => {
  it('first use carries the factory call and is signed by both keys over the op hash', async () => {
    const { sent } = world({ deployed: false })
    const p = await pq.prepareQuantumOp(net, D, acct, k, [{ to: RCPT, value: 10n ** 15n }])
    expect(p.op.factory).toBe(FACTORY)
    expect(p.op.nonce).toBe(7n)
    // margins on top of the bundler estimate
    expect(p.op.verificationGasLimit).toBe((1_500_000n * 115n) / 100n)
    const hash = await pq.sendQuantumOp(net, k, p)
    expect(sent).toHaveLength(1)
    const op = fromRpc(sent[0])
    expect(hash).toBe(pq.userOpHash(46630, op))
    const sig = hexToBytes(op.signature)
    expect(await recoverAddress({ hash, signature: toHex(sig.subarray(0, 65)) })).toBe(k.owner.address)
    expect(ml_dsa44.verify(sig.subarray(65), hexToBytes(hash), k.mldsa.publicKey)).toBe(true)
    expect(fake!.unexpected).toHaveLength(0)
  })

  it('a deployed account sends no factory call', async () => {
    world({ deployed: true })
    const p = await pq.prepareQuantumOp(net, D, acct, k, [{ to: RCPT, value: 1n }])
    expect(p.op.factory).toBeUndefined()
  })

  it('stops before the bundler when the key is not published', async () => {
    world({ deployed: false, published: false })
    await expect(pq.prepareQuantumOp(net, D, acct, k, [{ to: RCPT, value: 1n }])).rejects.toBeInstanceOf(pq.QuantumKeyNotPublishedError)
    expect(fake!.hits('bundler.test')).toHaveLength(0)
  })

  it('stops before signing when the account cannot pay for gas', async () => {
    const { sent } = world({ deployed: true, balance: 1000n })
    await expect(pq.prepareQuantumOp(net, D, acct, k, [{ to: RCPT, value: 1n }])).rejects.toBeInstanceOf(pq.QuantumGasError)
    expect(sent).toHaveLength(0)
  })

  it('a bundler refusal is a plain error, nothing to look up', async () => {
    world({ deployed: true, send: () => new RpcFail(-32507, 'AA24 signature error') })
    const p = await pq.prepareQuantumOp(net, D, acct, k, [{ to: RCPT, value: 1n }])
    const e = await pq.sendQuantumOp(net, k, p).catch((x) => x)
    expect(e).not.toBeInstanceOf(pq.QuantumSendUnknownError)
    expect(String(e.message)).toMatch(/AA24/)
  })

  it('a lost answer after sending is reported with the hash, never as a failure to retry', async () => {
    let calls = 0
    const { sent } = world({ deployed: true })
    const p = await pq.prepareQuantumOp(net, D, acct, k, [{ to: RCPT, value: 1n }])
    fake!.restore()
    fake = installFakeNet((req) => {
      if (req.url === BUNDLER && req.json?.method === 'eth_sendUserOperation') {
        calls++
        return 'reset'
      }
      return undefined
    })
    const e = await pq.sendQuantumOp(net, k, p).catch((x) => x)
    expect(e).toBeInstanceOf(pq.QuantumSendUnknownError)
    expect(e.hash).toBe(p.hash)
    expect(calls).toBe(1) // sending is never retried
    expect(sent).toHaveLength(0)
  })

  it('a bundler that answers with a different hash is not trusted', async () => {
    world({ deployed: true, send: () => keccak256('0x01') as Hex })
    const p = await pq.prepareQuantumOp(net, D, acct, k, [{ to: RCPT, value: 1n }])
    await expect(pq.sendQuantumOp(net, k, p)).rejects.toBeInstanceOf(pq.QuantumSendUnknownError)
  })

  it('waits for the receipt', async () => {
    world({ deployed: true })
    const r = await pq.waitQuantum(net, ('0x' + '11'.repeat(32)) as Hex, { everyMs: 1 })
    expect(r).toEqual({ success: true, txHash: '0x' + 'ab'.repeat(32), cost: 256n })
  })

  it('batches several calls into executeBatch', () => {
    expect(pq.encodeCalls([{ to: RCPT, value: 1n }]).slice(0, 10)).toBe('0xb61d27f6') // execute(address,uint256,bytes)
    expect(pq.encodeCalls([{ to: RCPT }, { to: RCPT, data: '0x1234' }]).slice(0, 10)).toBe('0x34fcd5be') // executeBatch((address,uint256,bytes)[])
  })

  it('the planned Robinhood deployment computes the implementation the dry run printed', () => {
    expect(pq.implementationOf('0xC15BF1a92FC562420858942108c460b4551CFFa5')).toBe('0xD42314f60cd68B4A550AedE0B6b9354743A6C4BD')
  })
})
