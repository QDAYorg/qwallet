// EVM sends on a local anvil chain, through the same core functions the apps use (transferTx -> analyzeEvm ->
// signAndSendEvm -> waitEvm), then the chain is asked what really happened: the receiver's balance, the fee and
// what is left on the sender. A second part puts a fault-injecting layer in front of the same node.
// Skipped (with the reason in the test name) when anvil is not installed. Nothing leaves 127.0.0.1.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { analyzeEvm, client, EvmSendUnknownError, signAndSendEvm, transferTx, waitEvm, type EvmTx } from '../../src/index'
import { installFakeNet, json, Raw, type FakeNet } from './helpers/fakeNet'
import { findBinary, freePort, rawRpc, SEARCH, skipNote, startNode, tempDir, waitUntil, type LocalNode } from './helpers/localNode'
import { ABANDON, keysOf } from './helpers/phrases'

const ANVIL = findBinary('anvil', SEARCH.foundry, 'QWALLET_ANVIL')
const why = ANVIL ? '' : ' — ' + skipNote('anvil', 'QWALLET_ANVIL', 'Install Foundry (https://getfoundry.sh) to run it.')
const E18 = 10n ** 18n
const CHAIN = 31337 // the core's ANVIL chain: simulation on, never offered in the UI

/* A minimal ERC-20 (balanceOf, transfer with the Transfer event, decimals = 6, symbol = "TST"), assembled here so no
   compiler has to be downloaded. Balances live in the storage slot equal to the holder's address. */
const OPS: Record<string, number> = { ADD: 0x01, SUB: 0x03, LT: 0x10, EQ: 0x14, SHR: 0x1c, CALLER: 0x33, CALLDATALOAD: 0x35, MSTORE: 0x52, SLOAD: 0x54, SSTORE: 0x55, JUMPI: 0x57, JUMPDEST: 0x5b, DUP1: 0x80, DUP2: 0x81, DUP3: 0x82, LOG3: 0xa3, RETURN: 0xf3, REVERT: 0xfd }
function assemble(src: string): `0x${string}` {
  const lines = src.split('\n').map((l) => l.trim()).filter(Boolean)
  const labels: Record<string, number> = {}
  let pc = 0
  for (const l of lines) {
    if (l.startsWith(':')) labels[l.slice(1)] = pc++
    else if (l.startsWith('PUSH')) pc += 1 + Number(l.slice(4, l.indexOf(' ')))
    else pc++
  }
  let out = ''
  for (const l of lines) {
    if (l.startsWith(':')) out += '5b'
    else if (l.startsWith('PUSH')) {
      const [op, arg] = l.split(' ')
      const n = Number(op.slice(4))
      const v = arg.startsWith(':') ? labels[arg.slice(1)].toString(16) : arg.replace(/^0x/, '')
      out += (0x5f + n).toString(16) + v.padStart(n * 2, '0')
    } else out += OPS[l].toString(16).padStart(2, '0')
  }
  return ('0x' + out) as `0x${string}`
}
const TOKEN_CODE = assemble(`
PUSH1 0x00
CALLDATALOAD
PUSH1 0xe0
SHR
DUP1
PUSH4 0x70a08231
EQ
PUSH2 :balanceOf
JUMPI
DUP1
PUSH4 0xa9059cbb
EQ
PUSH2 :transfer
JUMPI
DUP1
PUSH4 0x313ce567
EQ
PUSH2 :decimals
JUMPI
DUP1
PUSH4 0x95d89b41
EQ
PUSH2 :symbol
JUMPI
:fail
PUSH1 0x00
DUP1
REVERT
:balanceOf
PUSH1 0x04
CALLDATALOAD
SLOAD
PUSH1 0x00
MSTORE
PUSH1 0x20
PUSH1 0x00
RETURN
:decimals
PUSH1 0x06
PUSH1 0x00
MSTORE
PUSH1 0x20
PUSH1 0x00
RETURN
:symbol
PUSH1 0x20
PUSH1 0x00
MSTORE
PUSH1 0x03
PUSH1 0x20
MSTORE
PUSH32 0x5453540000000000000000000000000000000000000000000000000000000000
PUSH1 0x40
MSTORE
PUSH1 0x60
PUSH1 0x00
RETURN
:transfer
CALLER
SLOAD
PUSH1 0x24
CALLDATALOAD
DUP1
DUP3
LT
PUSH2 :fail
JUMPI
DUP1
DUP3
SUB
CALLER
SSTORE
PUSH1 0x04
CALLDATALOAD
SLOAD
DUP2
ADD
PUSH1 0x04
CALLDATALOAD
SSTORE
PUSH1 0x00
MSTORE
PUSH1 0x04
CALLDATALOAD
CALLER
PUSH32 0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef
PUSH1 0x20
PUSH1 0x00
LOG3
PUSH1 0x01
PUSH1 0x00
MSTORE
PUSH1 0x20
PUSH1 0x00
RETURN
`)
const TOKEN = '0x00000000000000000000000000000000000c0ffe' as const
const pad32 = (x: string | bigint) => '0x' + (typeof x === 'bigint' ? x.toString(16) : x.slice(2).toLowerCase()).padStart(64, '0')
const blocking = (flags: { level: string }[]) => flags.filter((f) => f.level === 'block')

describe.skipIf(!ANVIL)('EVM sends on a local anvil chain' + why, () => {
  const me = keysOf(ABANDON, 0).evm
  const you = keysOf(ABANDON, 1).evm
  let node: LocalNode
  let url = ''
  const c = () => client(CHAIN)
  const tokenBalance = async (owner: string) => BigInt(await rawRpc<string>(url, 'eth_call', [{ to: TOKEN, data: '0x70a08231' + pad32(owner).slice(2) }, 'latest']))

  beforeAll(async () => {
    const port = await freePort()
    url = `http://127.0.0.1:${port}`
    node = startNode(ANVIL!, ['--port', String(port), '--host', '127.0.0.1', '--chain-id', String(CHAIN)], tempDir('anvil'))
    await waitUntil(async () => (await rawRpc(url, 'eth_chainId')) === '0x7a69', 30_000, 'anvil', node)
    client(CHAIN, [url]) // registers the local RPC for chain 31337
    await rawRpc(url, 'anvil_setBalance', [me.address, '0x' + (10n * E18).toString(16)])
    await rawRpc(url, 'anvil_setCode', [TOKEN, TOKEN_CODE])
    await rawRpc(url, 'anvil_setStorageAt', [TOKEN, pad32(me.address), pad32(1_000_000_000n)]) // 1000 TST
  })
  afterAll(async () => {
    await node?.stop()
  })

  it('native ETH: the receiver gets exactly the amount, the fee is gasUsed x price and within the preview, the rest stays', async () => {
    const before = { me: await c().getBalance({ address: me.address }), you: await c().getBalance({ address: you.address }) }
    const tx = transferTx(CHAIN, me.address, you.address, 'native', '1,25', 18) // comma decimal, as typed on a Russian keyboard
    expect(tx.value).toBe((125n * E18) / 100n)
    const an = await analyzeEvm(tx)
    expect(an.error).toBeUndefined()
    expect(blocking(an.flags)).toEqual([])
    expect(an.changes).toContainEqual(expect.objectContaining({ token: 'native', delta: -(125n * E18) / 100n }))
    const hash = await signAndSendEvm(me.key, tx, an)
    expect(await waitEvm(CHAIN, hash)).toBe('confirmed')
    const rc = await c().getTransactionReceipt({ hash })
    const fee = rc.gasUsed * rc.effectiveGasPrice
    const after = { me: await c().getBalance({ address: me.address }), you: await c().getBalance({ address: you.address }) }
    expect(after.you - before.you).toBe((125n * E18) / 100n)
    expect(fee > 0n).toBe(true)
    expect(fee <= an.feeWei).toBe(true) // the preview shows "up to" this fee
    expect(before.me - after.me).toBe((125n * E18) / 100n + fee)
  })

  it('ERC-20: token balances move by exactly the amount, the ETH fee is exact, the token contract gets no ETH', async () => {
    const before = { me: await tokenBalance(me.address), you: await tokenBalance(you.address), eth: await c().getBalance({ address: me.address }), tokenEth: await c().getBalance({ address: TOKEN }) }
    const tx = transferTx(CHAIN, me.address, you.address, TOKEN, '12.5', 6)
    expect(tx.to.toLowerCase()).toBe(TOKEN)
    expect(tx.value).toBe(0n)
    const an = await analyzeEvm(tx)
    expect(an.error).toBeUndefined()
    expect(blocking(an.flags)).toEqual([])
    const hash = await signAndSendEvm(me.key, tx, an)
    expect(await waitEvm(CHAIN, hash)).toBe('confirmed')
    const rc = await c().getTransactionReceipt({ hash })
    expect(await tokenBalance(you.address)).toBe(before.you + 12_500_000n)
    expect(await tokenBalance(me.address)).toBe(before.me - 12_500_000n)
    expect(before.eth - (await c().getBalance({ address: me.address }))).toBe(rc.gasUsed * rc.effectiveGasPrice)
    expect(await c().getBalance({ address: TOKEN })).toBe(before.tokenEth)
  })

  it('a transfer above the token balance is blocked in the preview (the simulation reverts), so it is never signed', async () => {
    const tx = transferTx(CHAIN, me.address, you.address, TOKEN, '1000000', 6)
    const an = await analyzeEvm(tx)
    expect(blocking(an.flags).length).toBeGreaterThan(0)
    expect(an.error).toBeTruthy()
  })

  it('an amount the user cannot have meant is refused before any request', () => {
    expect(() => transferTx(CHAIN, me.address, you.address, 'native', '0', 18)).toThrow(/greater than zero/)
    expect(() => transferTx(CHAIN, me.address, you.address, 'native', '-1', 18)).toThrow()
    expect(() => transferTx(CHAIN, me.address, you.address, 'native', '1e3', 18)).toThrow()
    expect(() => transferTx(CHAIN, me.address, you.address, 'native', 'abc', 18)).toThrow()
  })

  describe('the same node behind a fault-injecting RPC layer', () => {
    let net: FakeNet
    let fault: Record<string, (body: any) => Promise<Response | Raw> | Response | Raw | undefined> = {}
    const realFetch = globalThis.fetch
    const forward = (body: string) => realFetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body })
    beforeAll(() => {
      net = installFakeNet(async (req) => {
        if (!req.url.startsWith('http://anvil.fault')) return undefined
        const f = fault[req.json?.method]
        const r = f ? await f(req.json) : undefined
        if (r instanceof Raw) return r.reply
        return r ?? forward(req.body)
      })
      client(CHAIN, ['http://anvil.fault/'])
    })
    afterAll(() => {
      net.restore()
      client(CHAIN, [url])
    })
    const site = (data: `0x${string}`): EvmTx => ({ chainId: CHAIN, from: me.address, to: TOKEN, value: 0n, data }) // a website's call: no `expect`

    it('a website call the node cannot simulate is blocked (no "ok" without a simulation)', async () => {
      fault = { eth_simulateV1: (b) => json({ jsonrpc: '2.0', id: b.id, error: { code: -32601, message: 'the method eth_simulateV1 does not exist' } }) }
      const an = await analyzeEvm(site(transferTx(CHAIN, me.address, you.address, TOKEN, '1', 6).data))
      expect(an.flags.some((f) => f.level === 'block' && f.code === 'sim-unavailable')).toBe(true)
    })

    it('a simulation that times out blocks the preview', async () => {
      fault = { eth_simulateV1: () => new Raw('timeout'), eth_call: () => new Raw('timeout') }
      const own = await analyzeEvm(transferTx(CHAIN, me.address, you.address, 'native', '0.1', 18))
      expect(blocking(own.flags).length).toBeGreaterThan(0)
      const web = await analyzeEvm(site('0xa9059cbb' as `0x${string}`))
      expect(blocking(web.flags).length).toBeGreaterThan(0)
    })

    it('a node that lies "success" for a reverting call is still caught: the gas estimate fails and blocks', async () => {
      fault = {
        eth_simulateV1: async (b) => {
          const real = (await (await forward(JSON.stringify(b))).json()) as any
          for (const block of real.result || []) for (const call of block.calls || []) Object.assign(call, { status: '0x1', error: undefined, returnData: '0x' + '0'.repeat(63) + '1' })
          return json(real)
        }
      }
      const an = await analyzeEvm(transferTx(CHAIN, me.address, you.address, TOKEN, '999999', 6))
      expect(an.flags.some((f) => f.code === 'sim-failed')).toBe(false) // the lie got through the simulation...
      expect(an.flags.some((f) => f.level === 'block' && f.code === 'gas')).toBe(true) // ...and the real gas estimate stopped it
    })

    it('a gas estimate that times out blocks the preview', async () => {
      fault = { eth_estimateGas: () => new Raw('timeout') }
      const an = await analyzeEvm(transferTx(CHAIN, me.address, you.address, 'native', '0.1', 18))
      expect(an.flags.some((f) => f.level === 'block' && f.code === 'gas')).toBe(true)
    })

    it('garbage instead of JSON from the node is an error, never a preview', async () => {
      fault = { eth_simulateV1: () => new Raw(new Response('<html>502 Bad Gateway</html>', { status: 200 })), eth_call: () => new Raw(new Response('{"jsonrpc":"2.0","res', { status: 200 })) }
      const an = await analyzeEvm(transferTx(CHAIN, me.address, you.address, 'native', '0.1', 18))
      expect(blocking(an.flags).length).toBeGreaterThan(0)
    })

    // A ceiling for the EVM fee: a priority fee far above the base fee is a warning.
    it('a fee 1000x above the network rate (lying eth_maxPriorityFeePerGas) is flagged; an honest one is not', async () => {
      fault = { eth_maxPriorityFeePerGas: (b) => json({ jsonrpc: '2.0', id: b.id, result: '0x' + (1000n * 10n ** 9n * 1000n).toString(16) }) }
      const an = await analyzeEvm(transferTx(CHAIN, me.address, you.address, 'native', '0.1', 18))
      expect(an.feeWei > 10n * E18).toBe(true) // the node asks a fee of more than 10 ETH for a 0.1 ETH transfer...
      expect(an.flags).toContainEqual(expect.objectContaining({ level: 'warn', code: 'fee-high' })) // ...and the preview says so
      fault = {}
      const ok = await analyzeEvm(transferTx(CHAIN, me.address, you.address, 'native', '0.1', 18))
      expect(ok.flags.some((f) => f.code === 'fee-high')).toBe(false)
    })

    // A lost broadcast response must not look like a failure, or a retry would pay twice: the transaction is looked
    // up by its hash (and the same bytes re-sent), so the send reports success with that hash.
    it('a lost broadcast response is recovered by the hash: the send succeeds once, nothing to retry', async () => {
      const amount = '0.5'
      const youBefore = await rawRpc<string>(url, 'eth_getBalance', [you.address, 'latest']).then(BigInt)
      fault = {
        eth_sendRawTransaction: async (b) => {
          await forward(JSON.stringify(b)) // the node accepts and mines it...
          return new Raw('reset') // ...and the answer never arrives
        }
      }
      const tx = transferTx(CHAIN, me.address, you.address, 'native', amount, 18)
      const an = await analyzeEvm(tx)
      const hash = await signAndSendEvm(me.key, tx, an)
      fault = {}
      expect(await waitEvm(CHAIN, hash)).toBe('confirmed')
      const youAfter = await rawRpc<string>(url, 'eth_getBalance', [you.address, 'latest']).then(BigInt)
      expect(youAfter - youBefore).toBe(E18 / 2n) // paid once
    })

    it('a broadcast the node never got and never answers is reported with its hash (EvmSendUnknownError), not as a plain failure', async () => {
      fault = { eth_sendRawTransaction: () => new Raw('reset'), eth_getTransactionByHash: (b) => json({ jsonrpc: '2.0', id: b.id, result: null }) }
      const tx = transferTx(CHAIN, me.address, you.address, 'native', '0.01', 18)
      const an = await analyzeEvm(tx)
      const err = await signAndSendEvm(me.key, tx, an).catch((e) => e)
      fault = {}
      expect(err).toBeInstanceOf(EvmSendUnknownError)
      expect(err.hash).toMatch(/^0x[0-9a-f]{64}$/)
    }, 20_000)
  })
})
