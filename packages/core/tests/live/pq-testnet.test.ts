// The quantum account on the real Robinhood Chain Testnet: a fresh phrase, its key published, the account funded,
// an operation with a wrong ML-DSA signature refused by the bundler, then two real transfers signed by both keys.
// Runs only with QWALLET_PQ_FUNDER set to a funded testnet key (0x...); otherwise skipped. Testnet ETH only.
import { describe, expect, it } from 'vitest'
import { createPublicClient, createWalletClient, defineChain, http, parseEther, toHex, type Hex } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js'
import { pq } from '../../src/index'

const FUNDER = process.env.QWALLET_PQ_FUNDER as Hex | undefined
const RPC = 'https://rpc.testnet.chain.robinhood.com'
const chain = defineChain({ id: 46630, name: 'Robinhood Chain Testnet', nativeCurrency: { name: 'ETH', symbol: 'ETH', decimals: 18 }, rpcUrls: { default: { http: [RPC] } } })
const D = pq.QUANTUM_DEPLOYMENTS[46630]
const log = (...a: unknown[]) => console.log('[pq-live]', ...a)

describe.skipIf(!FUNDER)(`quantum account on Robinhood Chain Testnet${FUNDER ? '' : ' (skipped: set QWALLET_PQ_FUNDER)'}`, () => {
  it('publishes the key, refuses a wrong ML-DSA signature, then moves ETH with both signatures', async () => {
    const pub = createPublicClient({ chain, transport: http(RPC) })
    const funder = privateKeyToAccount(FUNDER!)
    const wallet = createWalletClient({ chain, transport: http(RPC), account: funder })
    expect(pq.implementationOf(D.factory).toLowerCase()).toBe(D.implementation.toLowerCase())
    expect((await pub.getCode({ address: D.factory }))?.length).toBeGreaterThan(2)

    const entropy = crypto.getRandomValues(new Uint8Array(16))
    const k = pq.deriveQuantumKeys(entropy)
    const a = pq.quantumAccount(D, k)
    const net = pq.quantumNet(46630, RPC)
    log('owner', k.owner.address, 'account', a.address)

    // 1. publish the ML-DSA key (an ordinary transaction anyone can send) and fund the account
    const h1 = await wallet.sendTransaction({ to: D.factory, data: pq.deployBlobData(a.blob) })
    const r1 = await pub.waitForTransactionReceipt({ hash: h1 })
    expect(r1.status).toBe('success')
    log('key published', h1, 'gas', r1.gasUsed)
    const h2 = await wallet.sendTransaction({ to: a.address, value: parseEther('0.002') })
    await pub.waitForTransactionReceipt({ hash: h2 })
    let st = await pq.quantumState(net, a)
    expect(st).toMatchObject({ deployed: false, keyPublished: true })

    const back = { to: funder.address, value: parseEther('0.0001'), data: '0x' as Hex }

    // 2. right ECDSA, ML-DSA from a different key: the bundler's simulation must refuse it
    const p0 = await pq.prepareQuantumOp(net, D, a, k, [back])
    const good = pq.signDigest(k, hexBytes(p0.hash))
    const stranger = ml_dsa44.keygen(crypto.getRandomValues(new Uint8Array(32)))
    const bad = new Uint8Array(good); bad.set(ml_dsa44.sign(hexBytes(p0.hash), stranger.secretKey), 65)
    const refused = await net.bundler('eth_sendUserOperation', [rpcOp({ ...p0.op, signature: toHex(bad) }), pq.ENTRY_POINT_07]).then(() => null, (e: Error) => e)
    expect(refused).toBeInstanceOf(Error)
    log('ECDSA alone refused:', String(refused?.message).slice(0, 120))

    // 3. the first real operation: creates the account and sends ETH back, signed by both keys
    const p1 = await pq.prepareQuantumOp(net, D, a, k, [back])
    const op1 = await pq.sendQuantumOp(net, k, p1)
    const rc1 = await pq.waitQuantum(net, op1, { timeoutMs: 180_000 })
    expect(rc1.success).toBe(true)
    log('first op', op1, 'tx', rc1.txHash, 'cost', rc1.cost)
    st = await pq.quantumState(net, a)
    expect(st.deployed).toBe(true)

    // 4. a second operation on the live account
    const p2 = await pq.prepareQuantumOp(net, D, a, k, [back])
    expect(p2.op.factory).toBeUndefined()
    const op2 = await pq.sendQuantumOp(net, k, p2)
    const rc2 = await pq.waitQuantum(net, op2, { timeoutMs: 180_000 })
    expect(rc2.success).toBe(true)
    const tx2 = await pub.getTransactionReceipt({ hash: rc2.txHash })
    log('second op', op2, 'tx', rc2.txHash, 'cost', rc2.cost, 'bundle gas', tx2.gasUsed)
    pq.wipeQuantumKeys(k)
  }, 600_000)
})

function hexBytes(h: Hex): Uint8Array {
  const out = new Uint8Array((h.length - 2) / 2)
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.slice(2 + 2 * i, 4 + 2 * i), 16)
  return out
}

const rpcOp = (op: pq.UserOp) => ({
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
