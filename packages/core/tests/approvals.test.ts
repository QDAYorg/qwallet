// Spending rights and website requests. A fake EVM node answers the token's
// decimals(), symbol(), balanceOf() and allowance(); it cannot simulate, so every website call stays blocked, and the
// tests look at what the wallet reads from the calldata and the typed data themselves. No real network.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { encodeFunctionData, parseAbi } from 'viem'
import { analyzeEvm, analyzeTypedData, b64Capped, calldataCapped, client, DappError, evmSignRequest, evmTypedRequest, messageText, open, REQUEST_LIMITS, seal, toB64, typedDataFlags, type VaultFile } from '../src/index'
import { installFakeNet, rpcRoute, RpcFail, type FakeNet } from './reliability/helpers/fakeNet'
import { ABANDON, keysOf } from './reliability/helpers/phrases'

const URL_ = 'http://evm.approvals.fake/'
const ME = keysOf(ABANDON, 0).evm.address
const SPENDER = keysOf(ABANDON, 1).evm.address
const OTHER = keysOf(ABANDON, 2).evm.address
const TOKEN = '0x1111111111111111111111111111111111111111' as const
const NFT = '0x2222222222222222222222222222222222222222' as const
const PERMIT2 = '0x000000000022D473030F116dDEE9F6B43aC78BA3' as const
const E6 = 1_000_000n
const word = (n: bigint) => n.toString(16).padStart(64, '0')
const abiString = (s: string) => '0x' + word(32n) + word(BigInt(s.length)) + Buffer.from(s).toString('hex').padEnd(64, '0')

let fake: FakeNet
beforeAll(() => {
  fake = installFakeNet((r) =>
    r.url === URL_
      ? rpcRoute({
          eth_chainId: () => '0x1',
          eth_call: ([call]) => {
            const sel = String(call?.data || call?.input || '').slice(0, 10)
            if (String(call?.to).toLowerCase() !== TOKEN) return new RpcFail(3, 'execution reverted')
            if (sel === '0x313ce567') return '0x' + word(6n) // decimals
            if (sel === '0x95d89b41') return abiString('TKN') // symbol
            if (sel === '0x70a08231') return '0x' + word(1000n * E6) // balanceOf: 1000 TKN
            if (sel === '0xdd62ed3e') return '0x' + word(0n) // allowance
            return new RpcFail(3, 'execution reverted')
          },
          eth_simulateV1: () => new RpcFail(-32601, 'the method eth_simulateV1 does not exist'),
          eth_estimateGas: () => new RpcFail(-32000, 'no'),
          eth_getBlockByNumber: () => new RpcFail(-32000, 'no')
        })(r)
      : undefined
  )
  client(1, [URL_])
})
afterAll(() => fake.restore())

const ERC20 = parseAbi(['function approve(address spender, uint256 amount)', 'function setApprovalForAll(address operator, bool approved)'])
const P2 = parseAbi(['function approve(address token, address spender, uint160 amount, uint48 expiration)', 'function lockdown((address token, address spender)[] approvals)', 'function invalidateNonces(address token, address spender, uint48 newNonce)'])
const approveTx = (to: `0x${string}`, amount: bigint) => analyzeEvm({ chainId: 1, from: ME, to, value: 0n, data: encodeFunctionData({ abi: ERC20, functionName: 'approve', args: [SPENDER, amount] }) })

describe('approve: the amount in token units, anything above the balance counts as unlimited', () => {
  it('within the balance: a warning with the amount and the spender, and a spending right for the password rule', async () => {
    const an = await approveTx(TOKEN, 500n * E6)
    const f = an.flags.find((x) => x.code === 'approve')!
    expect(f.level).toBe('warn')
    expect(f.message).toMatch(/500 TKN/)
    expect(an.approvals).toEqual([expect.objectContaining({ kind: 'approve', token: TOKEN, spender: SPENDER, amount: 'up to 500 TKN', unlimited: false })])
  })

  it('2^127 (below a plain 2^128 threshold), more than the balance, or above 10^12 tokens: blocked as unlimited', async () => {
    for (const amount of [2n ** 127n, 1001n * E6, 10n ** 13n * E6]) {
      const an = await approveTx(TOKEN, amount)
      expect(an.flags, String(amount)).toContainEqual(expect.objectContaining({ level: 'block', code: 'unlimited-approve' }))
      expect(an.approvals[0].unlimited).toBe(true)
    }
  })

  it('approve(spender, 0) is a revoke, not a right', async () => {
    const an = await approveTx(TOKEN, 0n)
    expect(an.flags).toContainEqual(expect.objectContaining({ level: 'info', code: 'revoke' }))
    expect(an.approvals).toEqual([])
  })

  it('an ERC-721 approve (no decimals()) names the NFT; setApprovalForAll stays blocked', async () => {
    const an = await approveTx(NFT, 42n)
    expect(an.flags).toContainEqual(expect.objectContaining({ level: 'warn', code: 'approve' }))
    expect(an.approvals[0]).toMatchObject({ kind: 'nft', amount: '#42' })
    const all = await analyzeEvm({ chainId: 1, from: ME, to: NFT, value: 0n, data: encodeFunctionData({ abi: ERC20, functionName: 'setApprovalForAll', args: [SPENDER, true] }) })
    expect(all.flags).toContainEqual(expect.objectContaining({ level: 'block', code: 'approval-for-all' }))
  })
})

describe("Permit2's own approve (0x87517c45) and its revoke siblings are decoded", () => {
  const p2 = (fn: any, args: any) => analyzeEvm({ chainId: 1, from: ME, to: PERMIT2, value: 0n, data: encodeFunctionData({ abi: P2, functionName: fn, args }) })

  it('the maximum uint160 is blocked; a small amount is a warning with the amount and the expiry', async () => {
    const max = await p2('approve', [TOKEN, SPENDER, 2n ** 160n - 1n, 1_900_000_000])
    expect(max.flags).toContainEqual(expect.objectContaining({ level: 'block', code: 'unlimited-approve' }))
    expect(max.flags[0].message).toMatch(/Permit2/)
    const small = await p2('approve', [TOKEN, SPENDER, 100n * E6, 1_900_000_000])
    const f = small.flags.find((x) => x.code === 'approve')!
    expect(f.level).toBe('warn')
    expect(f.message).toMatch(/100 TKN/)
    expect(f.message).toMatch(/2030-03-17/)
    expect(small.approvals[0]).toMatchObject({ kind: 'permit2', spender: SPENDER, unlimited: false })
  })

  it('lockdown and invalidateNonces are revokes', async () => {
    expect((await p2('lockdown', [[{ token: TOKEN, spender: SPENDER }]])).flags).toContainEqual(expect.objectContaining({ level: 'info', code: 'revoke' }))
    expect((await p2('invalidateNonces', [TOKEN, SPENDER, 5])).flags).toContainEqual(expect.objectContaining({ level: 'info', code: 'revoke' }))
  })
})

describe('typed data: permits and marketplace orders in words', () => {
  const domain = { name: 'Token', version: '1', chainId: 1, verifyingContract: TOKEN }
  const permit = (value: bigint) => ({ primaryType: 'Permit', domain, types: {}, message: { owner: ME, spender: SPENDER, value: value.toString(), nonce: '0', deadline: '1900000000' } })

  it('EIP-2612 Permit: spender, amount in token units and deadline are shown; it is a spending right', async () => {
    const t = await analyzeTypedData(permit(100n * E6), 1, ME)
    expect(t.grantsSpend).toBe(true)
    expect(t.flags).toContainEqual(expect.objectContaining({ level: 'warn', code: 'permit' }))
    expect(t.details).toEqual(expect.arrayContaining([{ label: 'Approved spender', value: SPENDER }, { label: 'Amount', value: 'up to 100 TKN' }, { label: 'Expires', value: '2030-03-17 17:46 UTC' }]))
  })

  it('an unlimited Permit, a DAI permit with allowed = true and an unlimited PermitSingle are blocked', async () => {
    expect((await analyzeTypedData(permit(2n ** 256n - 1n), 1, ME)).flags).toContainEqual(expect.objectContaining({ level: 'block', code: 'unlimited-approve' }))
    const dai = { primaryType: 'Permit', domain, types: {}, message: { holder: ME, spender: SPENDER, nonce: 0, expiry: 0, allowed: true } }
    expect((await analyzeTypedData(dai, 1, ME)).flags).toContainEqual(expect.objectContaining({ level: 'block', code: 'unlimited-approve' }))
    const single = (amount: bigint) => ({ primaryType: 'PermitSingle', domain: { name: 'Permit2', chainId: 1, verifyingContract: PERMIT2 }, types: {}, message: { details: { token: TOKEN, amount: amount.toString(), expiration: '1900000000', nonce: '0' }, spender: SPENDER, sigDeadline: '1900000000' } })
    expect((await analyzeTypedData(single(2n ** 160n - 1n), 1, ME)).flags).toContainEqual(expect.objectContaining({ level: 'block', code: 'unlimited-approve' }))
    const ok = await analyzeTypedData(single(50n * E6), 1, ME)
    expect(ok.flags).toContainEqual(expect.objectContaining({ level: 'warn', code: 'permit' }))
    expect(ok.details).toContainEqual({ label: 'Amount', value: 'up to 50 TKN' })
  })

  it('a Permit2 witness transfer (an intent order) is one pull of the shown amount', async () => {
    const t = await analyzeTypedData({ primaryType: 'PermitWitnessTransferFrom', domain: { name: 'Permit2', chainId: 1, verifyingContract: PERMIT2 }, types: {}, message: { permitted: { token: TOKEN, amount: String(10n * E6) }, spender: SPENDER, nonce: '1', deadline: '1900000000', witness: {} } }, 1, ME)
    expect(t.flags).toContainEqual(expect.objectContaining({ level: 'warn', code: 'permit' }))
    expect(t.flags).toContainEqual(expect.objectContaining({ code: 'permit-witness' }))
  })

  it('a Seaport order that gives an NFT away and pays the wallet nothing is blocked; a paid one lists both sides', async () => {
    const order = (consideration: unknown[]) => ({ primaryType: 'OrderComponents', domain: { name: 'Seaport', version: '1.6', chainId: 1, verifyingContract: '0x0000000000000068F116a894984e2DB1123eB395' }, types: {}, message: { offerer: ME, offer: [{ itemType: 2, token: NFT, identifierOrCriteria: '7', startAmount: '1', endAmount: '1' }], consideration, endTime: '1900000000' } })
    const free = await analyzeTypedData(order([{ itemType: 0, token: '0x0000000000000000000000000000000000000000', identifierOrCriteria: '0', startAmount: '1', endAmount: '1', recipient: OTHER }]), 1, ME)
    expect(free.flags).toContainEqual(expect.objectContaining({ level: 'block', code: 'order-free' }))
    const paid = await analyzeTypedData(order([{ itemType: 0, token: '0x0000000000000000000000000000000000000000', identifierOrCriteria: '0', startAmount: String(2n * 10n ** 18n), endAmount: String(2n * 10n ** 18n), recipient: ME }]), 1, ME)
    expect(paid.flags).toContainEqual(expect.objectContaining({ level: 'warn', code: 'order' }))
    expect(paid.details).toEqual(expect.arrayContaining([{ label: 'You give', value: expect.stringMatching(/NFT .*#7/) }, { label: 'You get', value: '2 ETH' }]))
    expect(typedDataFlags(order([]))).toContainEqual(expect.objectContaining({ code: 'order' }))
  })

  it('a Blur Merkle root (bulk orders it cannot show) is blocked; another network is blocked', async () => {
    expect((await analyzeTypedData({ primaryType: 'Root', domain: { name: 'Blur Exchange', chainId: 1 }, types: {}, message: { root: '0x' + '11'.repeat(32) } }, 1, ME)).flags).toContainEqual(expect.objectContaining({ level: 'block', code: 'order-unreadable' }))
    expect((await analyzeTypedData({ ...permit(1n), domain: { ...domain, chainId: 10 } }, 1, ME)).flags).toContainEqual(expect.objectContaining({ level: 'block', code: 'chain' }))
  })
})

describe('website requests: sizes, the personal_sign address, the text shown', () => {
  const hex = (s: string) => '0x' + Buffer.from(s, 'utf8').toString('hex')
  const code = (f: () => unknown) => {
    try {
      f()
    } catch (e) {
      return (e as DappError).code
    }
    return 'no error'
  }

  it('personal_sign with a lone address is refused instead of signing "undefined"; another address is refused', () => {
    expect(code(() => evmSignRequest('personal_sign', [OTHER], ME))).toBe(-32602)
    expect(code(() => evmSignRequest('personal_sign', [hex('hi'), OTHER], ME))).toBe(4100)
    expect(code(() => evmSignRequest('eth_sign', [OTHER, hex('hi')], ME))).toBe(4100)
    expect(code(() => evmSignRequest('personal_sign', [undefined, ME], ME))).toBe(-32602)
  })

  it('the message and its text: hex as UTF-8, swapped arguments, eth_sign order', () => {
    expect(evmSignRequest('personal_sign', [hex('hello'), ME], ME)).toEqual({ message: hex('hello'), text: 'hello' })
    expect(evmSignRequest('personal_sign', [ME.toLowerCase(), 'plain text'], ME)).toEqual({ message: 'plain text', text: 'plain text' })
    expect(evmSignRequest('eth_sign', [ME, hex('x')], ME).text).toBe('x')
    expect(evmSignRequest('personal_sign', ['just text'], ME).text).toBe('just text')
  })

  it('size caps: message 64 KB, typed data 100 KB, Solana transaction 1232 bytes, calldata 128 KB', () => {
    expect(code(() => evmSignRequest('personal_sign', ['a'.repeat(REQUEST_LIMITS.message + 1), ME], ME))).toBe(-32602)
    expect(evmSignRequest('personal_sign', [hex('A'.repeat(6000)), ME], ME).text).toHaveLength(6000) // shown in full, never cut at 4000
    expect(code(() => b64Capped(toB64(new Uint8Array(1233)), REQUEST_LIMITS.solTransaction, 'tx'))).toBe(-32602)
    expect(b64Capped(toB64(new Uint8Array(1232)), REQUEST_LIMITS.solTransaction, 'tx')).toHaveLength(1232)
    expect(code(() => b64Capped('A'.repeat(10_000_000), REQUEST_LIMITS.solTransaction, 'tx'))).toBe(-32602)
    expect(code(() => b64Capped(42, 10, 'tx'))).toBe(-32602)
    expect(code(() => calldataCapped('0x' + '00'.repeat(REQUEST_LIMITS.calldata + 1)))).toBe(-32602)
    expect(code(() => calldataCapped('0xzz'))).toBe(-32602)
    expect(calldataCapped(undefined)).toBe('0x')
    const big = { primaryType: 'Mail', types: { Mail: [] }, domain: {}, message: { x: 'a'.repeat(REQUEST_LIMITS.typedData) } }
    expect(code(() => evmTypedRequest([ME, JSON.stringify(big)], ME))).toBe(-32602)
    expect(code(() => evmTypedRequest([OTHER, { ...big, message: {} }], ME))).toBe(4100)
    expect(code(() => evmTypedRequest([ME, '{not json'], ME))).toBe(-32602)
    expect(evmTypedRequest([ME, { ...big, message: { a: 1 } }], ME).message).toEqual({ a: 1 })
  })

  it('text that is not clean UTF-8, or that has bidi overrides, is shown as hex', () => {
    expect(messageText(Uint8Array.from([0xc3, 0x28]))).toBe('0xc328')
    expect(messageText(new TextEncoder().encode('pay ' + String.fromCharCode(0x202e) + 'evil'))).toMatch(/^0x/)
    expect(messageText(new TextEncoder().encode('Привет, мир 👋'))).toBe('Привет, мир 👋') // non-Latin text and emoji stay text
  })
})

describe('vault: KDF parameters with an upper bound', () => {
  it('a planted vault asking for 64 GiB of memory is refused at once, not hung on', async () => {
    const v = await seal(new Uint8Array(16).fill(7), 'password-123', { sol: '', evm: '', createdAt: '', imported: false })
    const bad: VaultFile = { ...v, kdf: { ...v.kdf, m: 64 * 1024 * 1024 } }
    const t0 = Date.now()
    await expect(open(bad, 'password-123')).rejects.toThrow(/invalid settings/)
    expect(Date.now() - t0).toBeLessThan(500)
    await expect(open({ ...v, kdf: { ...v.kdf, t: 1000 } }, 'password-123')).rejects.toThrow(/invalid settings/)
    expect(await open(v, 'password-123')).toEqual(new Uint8Array(16).fill(7))
  })
})
