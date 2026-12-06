// Foundry ffi helper: sign a 32-byte digest with the test keys in test/fixtures/abandon.json.
// Usage: node script/pq-sign.mjs <digestHex> [mode]
//   mode: both (default) | ecdsa-only | mldsa-only
// Prints the 2,485-byte account signature as 0x hex. Test keys only (public BIP39 test phrase).
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js'
import { secp256k1 } from '@noble/curves/secp256k1.js'

const here = dirname(fileURLToPath(import.meta.url))
const fx = JSON.parse(readFileSync(resolve(here, '../test/fixtures/abandon.json'), 'utf8'))
const hex = (h) => Uint8Array.from(Buffer.from(h.replace(/^0x/, ''), 'hex'))
const digest = hex(process.argv[2])
const mode = process.argv[3] ?? 'both'
const out = new Uint8Array(2485)
if (mode !== 'mldsa-only') {
  const ec = secp256k1.sign(digest, hex(fx.ownerKey), { prehash: false, lowS: true, format: 'recovered' })
  out.set(ec.subarray(1, 65), 0)
  out[64] = 27 + ec[0]
} else {
  // a valid ECDSA signature, but from a different key
  const other = new Uint8Array(32).fill(7)
  const ec = secp256k1.sign(digest, other, { prehash: false, lowS: true, format: 'recovered' })
  out.set(ec.subarray(1, 65), 0)
  out[64] = 27 + ec[0]
}
if (mode !== 'ecdsa-only') out.set(ml_dsa44.sign(digest, hex(fx.mldsaSecretKey), { extraEntropy: false }), 65)
else {
  // a valid ML-DSA signature, but from a different key
  const other = ml_dsa44.keygen(new Uint8Array(32).fill(9))
  out.set(ml_dsa44.sign(digest, other.secretKey, { extraEntropy: false }), 65)
}
process.stdout.write('0x' + Buffer.from(out).toString('hex'))
