// Real-chain check without deploying: eth_call runs test/Probe.sol's constructor on a Robinhood Chain node, with the
// Keccak helper and the test key blob placed by state override. Prints [valid, tampered, gas].
// Usage: node script/probe-chain.mjs <rpc url>
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { encodeAbiParameters, concat } from 'viem'

const here = dirname(fileURLToPath(import.meta.url))
const fx = JSON.parse(readFileSync(resolve(here, '../test/fixtures/abandon.json'), 'utf8'))
const probe = JSON.parse(readFileSync(resolve(here, '../out/Probe.sol/Probe.json'), 'utf8')).bytecode.object
const helperCode = '0x' + readFileSync(resolve(here, '../helpers/f1600_170.hex'), 'utf8').trim()
const HELPER = '0x00000000000000000000000000000000000f1600'
const BLOB = '0x000000000000000000000000000000000000b10b'
const data = concat([probe, encodeAbiParameters([{ type: 'address' }, { type: 'address' }, { type: 'bytes' }, { type: 'bytes' }], [HELPER, BLOB, fx.digest, '0x' + fx.signature.slice(2 + 130)])])
const res = await fetch(process.argv[2], {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_call', params: [{ data, gas: '0x1c9c380' }, 'latest', { [HELPER]: { code: helperCode }, [BLOB]: { code: fx.blob } }] }),
}).then((r) => r.json())
if (res.error) throw new Error(JSON.stringify(res.error))
const r = res.result.slice(2)
console.log({ valid: BigInt('0x' + r.slice(0, 64)) === 1n, tampered: BigInt('0x' + r.slice(64, 128)) === 1n, verifyGas: Number(BigInt('0x' + r.slice(128, 192))) })
