// QDAY quantum account: key derivation, the prepared key blob, signatures and address math.
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js'
import { hexToBytes, keccak256, recoverAddress, toHex } from 'viem'
import { entropyFromWords, pq } from '../src/index'
import { ABANDON, TEST_JUNK, keysOf } from './reliability/helpers/phrases'

const here = dirname(fileURLToPath(import.meta.url))
const qk = (phrase: string, account = 0) => pq.deriveQuantumKeys(entropyFromWords(phrase.split(' ')), account)
const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')

// Fake but fixed deployment, the same numbers the Foundry tests use (contracts/test/fixtures/abandon.json).
const FAKE_FACTORY = '0xfac7000000000000000000000000000000000001' as const
const D: pq.QuantumDeployment = { factory: FAKE_FACTORY, implementation: pq.implementationOf(FAKE_FACTORY) }

describe('ML-DSA-44 key blob', () => {
  it('is byte-identical to the upstream prepare.py output', () => {
    // pk = ml_dsa44.keygen(0x00..0x1f).publicKey; blob hash from `python prepare/prepare.py` at fireblocks commit cca262b
    const pk = hexToBytes(('0x' + readFileSync(resolve(here, 'vectors/mldsa44-pk-seed0to31.hex'), 'utf8').trim()) as `0x${string}`)
    expect(toHex(pk)).toBe(toHex(ml_dsa44.keygen(Uint8Array.from({ length: 32 }, (_, i) => i)).publicKey))
    const blob = pq.prepareBlob(pk)
    expect(blob.length).toBe(20545)
    expect(blob[0]).toBe(0)
    expect(sha256(blob)).toBe('c61c173bb43bd9e24e9e5dbe8b7f263d1c11d5d0cee114209cd503a787020d07')
  })

  it('refuses a key of the wrong size', () => {
    expect(() => pq.prepareBlob(new Uint8Array(1311))).toThrow()
  })
})

describe('quantum keys', () => {
  it('are deterministic per phrase and wallet number', () => {
    const a = qk(ABANDON)
    const b = qk(ABANDON)
    expect(toHex(a.mldsa.publicKey)).toBe(toHex(b.mldsa.publicKey))
    expect(a.owner.address).toBe(b.owner.address)
    expect(a.mldsa.publicKey.length).toBe(1312)
    expect(qk(ABANDON, 1).owner.address).not.toBe(a.owner.address)
    expect(toHex(qk(ABANDON, 1).mldsa.publicKey)).not.toBe(toHex(a.mldsa.publicKey))
    expect(qk(TEST_JUNK).owner.address).not.toBe(a.owner.address)
  })

  it('never reuse the EVM key the wallet already signs with', () => {
    const k = qk(ABANDON)
    const evm = keysOf(ABANDON).evm
    expect(k.owner.address).not.toBe(evm.address)
    expect(toHex(k.owner.key)).not.toBe(toHex(evm.key))
  })

  it('keep their published vectors (changing them would move every user to a new address)', () => {
    const k = qk(ABANDON)
    expect(k.owner.address).toMatchInlineSnapshot(`"0xF0300f842C8033948B9D68c33d6958fCB1Bb56De"`)
    expect(keccak256(k.mldsa.publicKey)).toMatchInlineSnapshot(`"0x15d9d6f9b6691a095ee2c72c7296beea0ba2941867eec6e4dccbda5ff8c4dafa"`)
  })

  it('wipe their secrets', () => {
    const k = qk(ABANDON)
    pq.wipeQuantumKeys(k)
    expect(k.owner.key.every((x) => x === 0)).toBe(true)
    expect(k.mldsa.secretKey.every((x) => x === 0)).toBe(true)
  })
})

describe('account signature', () => {
  const k = qk(ABANDON)
  const digest = hexToBytes(keccak256(toHex('qday')))

  it('is ECDSA(owner) r||s||v then a valid ML-DSA-44 signature over the same digest', async () => {
    const sig = pq.signDigest(k, digest)
    expect(sig.length).toBe(65 + 2420)
    expect([27, 28]).toContain(sig[64])
    expect(await recoverAddress({ hash: toHex(digest), signature: toHex(sig.subarray(0, 65)) })).toBe(k.owner.address)
    expect(ml_dsa44.verify(sig.subarray(65), digest, k.mldsa.publicKey)).toBe(true)
    // low-s
    const s = BigInt(toHex(sig.subarray(32, 64)))
    expect(s <= 0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0n).toBe(true)
  })

  it('is deterministic with randomness off and hedged by default', () => {
    expect(toHex(pq.signDigest(k, digest, { random: false }))).toBe(toHex(pq.signDigest(k, digest, { random: false })))
    expect(toHex(pq.signDigest(k, digest).subarray(65))).not.toBe(toHex(pq.signDigest(k, digest).subarray(65)))
  })

  it('refuses anything but a 32-byte digest', () => {
    expect(() => pq.signDigest(k, new Uint8Array(31))).toThrow()
  })
})

describe('addresses', () => {
  it('match the factory math and change with every input', () => {
    const k = qk(ABANDON)
    const a = pq.quantumAccount(D, k)
    expect(a.blobAddress).toBe(pq.blobAddress(D.factory, a.blob))
    expect(pq.quantumAccount(D, k, 1n).address).not.toBe(a.address)
    expect(pq.quantumAccount(D, qk(ABANDON, 1)).address).not.toBe(a.address)
    expect(pq.accountAddress(D, k.owner.address, '0x000000000000000000000000000000000000dEaD')).not.toBe(a.address)
  })

  it('write the fixture the Foundry tests read', () => {
    if (!process.env.QDAY_WRITE_FIXTURES) return
    const k = qk(ABANDON)
    const a = pq.quantumAccount(D, k)
    const digest = hexToBytes(keccak256(toHex('qday')))
    const out = resolve(here, '../../../contracts/test/fixtures/abandon.json')
    mkdirSync(dirname(out), { recursive: true })
    writeFileSync(
      out,
      JSON.stringify(
        {
          note: 'Keys of the public BIP39 test phrase "abandon ... about". Never use for funds. Written by packages/core/tests/pq.test.ts with QDAY_WRITE_FIXTURES=1.',
          ownerKey: toHex(k.owner.key),
          owner: k.owner.address,
          mldsaSecretKey: toHex(k.mldsa.secretKey),
          mldsaPublicKey: toHex(k.mldsa.publicKey),
          blob: toHex(a.blob),
          factory: D.factory,
          blobAddress: a.blobAddress,
          account: a.address,
          digest: toHex(digest),
          signature: toHex(pq.signDigest(k, digest, { random: false })),
        },
        null,
        1
      )
    )
  })
})
