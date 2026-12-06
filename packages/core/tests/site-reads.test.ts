// A site's failed read through the wallet's node, as the page gets it: the node's code, its own words and the
// revert data; never the node's URL (a custom node can carry an API key in its path) or the request body.
import { describe, expect, it } from 'vitest'
import { HttpRequestError, InvalidInputRpcError, RpcRequestError } from 'viem'
import { accountsPermission, SITE_READ_METHODS, SITE_SIGN_METHODS, siteReadError, siteReadFailure } from '../src/index'

const NODE = 'https://eth-mainnet.example-rpc.io/v2/sEcReTkEy123'
const REVERT = '0x08c379a0' + '20'.padStart(64, '0') + '13'.padStart(64, '0') + Buffer.from('Too little received').toString('hex').padEnd(64, '0')

describe('site reads', () => {
  it('a revert: code 3, the node\'s words and the revert data; no URL, no request body', () => {
    const e = new RpcRequestError({ body: { method: 'eth_call', params: [{ to: '0x' + '11'.repeat(20) }] }, error: { code: 3, message: 'execution reverted: Too little received', data: REVERT }, url: NODE })
    expect(e.message).toContain('sEcReTkEy123') // what viem would have sent to the site
    const r = siteReadError(e)
    expect(r).toEqual({ code: 3, message: 'execution reverted: Too little received', data: REVERT })
    expect(JSON.stringify(r)).not.toMatch(/sEcReTkEy|example-rpc|eth_call/)
  })

  it('a mapped viem error (-32000) and revert data nested in an object; non-hex data is not passed on', () => {
    const inner = new RpcRequestError({ body: {}, error: { code: -32000, message: 'execution reverted', data: { data: REVERT } }, url: NODE })
    expect(siteReadError(new InvalidInputRpcError(inner))).toMatchObject({ code: -32000, data: REVERT })
    const junk = new RpcRequestError({ body: {}, error: { code: -32000, message: `rate limited, see ${NODE}`, data: { secret: 'x' } }, url: NODE })
    expect(siteReadError(junk)).toEqual({ code: -32000, message: 'rate limited, see [node]' })
  })

  it('no answer from the node: -32603 in plain words; the thrown form carries code and data', () => {
    expect(siteReadError(new HttpRequestError({ url: NODE, status: 503, body: {} }))).toEqual({ code: -32603, message: 'The network node did not respond: try again' })
    expect(siteReadError(new TypeError('fetch failed'))).toMatchObject({ code: -32603 })
    const f = siteReadFailure(new RpcRequestError({ body: {}, error: { code: 3, message: 'execution reverted', data: REVERT }, url: NODE }))
    expect(f).toBeInstanceOf(Error)
    expect(f).toMatchObject({ code: 3, data: REVERT, message: 'execution reverted' })
  })

  it('the read list never holds a method that signs, sends or keeps state on one node', () => {
    for (const m of SITE_READ_METHODS) expect(SITE_SIGN_METHODS.has(m), m).toBe(false)
    for (const m of ['eth_sendTransaction', 'eth_sendRawTransaction', 'eth_sign', 'personal_sign', 'eth_signTypedData_v4', 'eth_newFilter', 'eth_newBlockFilter', 'eth_getFilterChanges', 'eth_subscribe', 'eth_accounts', 'eth_requestAccounts']) expect(SITE_READ_METHODS.has(m), m).toBe(false)
    for (const m of ['eth_call', 'eth_estimateGas', 'eth_getBlockReceipts', 'eth_createAccessList', 'eth_syncing']) expect(SITE_READ_METHODS.has(m), m).toBe(true)
  })

  it('the eth_accounts permission (EIP-2255)', () => {
    expect(accountsPermission('https://app.uniswap.org', '0x' + 'ab'.repeat(20), 5)).toEqual({ invoker: 'https://app.uniswap.org', parentCapability: 'eth_accounts', caveats: [{ type: 'restrictReturnedAccounts', value: ['0x' + 'ab'.repeat(20)] }], date: 5 })
  })
})
