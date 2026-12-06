// How website requests are judged (src/siteRisk.ts) and the Solana fee ceiling (src/sol/analyze.ts), shared by the
// extension and Android. The wallet is the public test phrase; the node is a fake that understates the fee.
import { afterEach, describe, expect, it } from 'vitest'
import { DANGER_CODES, SOL_FEE_MAX, SOL_FEE_WARN, SYSTEM_PROGRAM, analyzeSolana, b58, compileMessage, decodeMessage, idnFlag, ix, jsonRpc, parseChainId, siteLevel, solFeeFlags, staticSolFee } from '../src/index'
import { installFakeNet, rpcRoute, type FakeNet } from './reliability/helpers/fakeNet'
import { ABANDON, keysOf } from './reliability/helpers/phrases'

const me = keysOf(ABANDON, 0)
const you = keysOf(ABANDON, 1)
const BH = b58.encode(new Uint8Array(32).fill(9))
const red = (code?: string) => ({ level: 'block', code })

describe('siteLevel: which red flags a person may override', () => {
  it('unlimited approvals and collection-wide rights are a danger; every other red flag is a hard block', () => {
    expect(siteLevel([])).toBe('ok')
    expect(siteLevel([{ level: 'info' }, { level: 'warn', code: 'approve' }])).toBe('warn')
    expect(siteLevel([red('unlimited-approve')])).toBe('danger')
    expect(siteLevel([red('approval-for-all'), { level: 'warn' }])).toBe('danger')
    for (const code of ['assign', 'set-authority', 'owner-change', 'close-authority', 'sim-failed', 'sim-mismatch', 'sim-unavailable', 'permit-unreadable', 'order-free', 'chain', 'fee-abusive', 'not-signer', 'something-new', undefined])
      expect(siteLevel([red('unlimited-approve'), red(code)]), String(code)).toBe('block')
  })
  it('a warning with a danger code is only a warning; the danger codes are exactly these two', () => {
    expect(siteLevel([{ level: 'warn', code: 'unlimited-approve' }])).toBe('warn')
    expect([...DANGER_CODES].sort()).toEqual(['approval-for-all', 'unlimited-approve'])
  })
})

describe('idnFlag and parseChainId', () => {
  it('punycode labels get the warning, plain Latin hosts do not', () => {
    expect(idnFlag('https://xn--pple-43d.com')).toEqual({ level: 'warn', code: 'idn', message: 'The site address uses letters from other alphabets: check that this is the right site' })
    expect(idnFlag('https://app.xn--80ak6aa92e.com:8443')).not.toBeNull()
    expect(idnFlag('https://app.uniswap.org')).toBeNull()
    expect(idnFlag('not a url')).toBeNull()
  })
  it('0x-hex strings and numbers; nothing else', () => {
    expect(parseChainId('0xaa36a7')).toBe(11155111)
    expect(parseChainId('0x38')).toBe(56)
    expect(parseChainId(11155111)).toBe(11155111)
    for (const bad of ['11155111', '0x', 'aa36a7', '0xzz', 0, -1, 1.5, Number.MAX_SAFE_INTEGER + 2, null, undefined, {}, '0x' + 'f'.repeat(20)]) expect(() => parseChainId(bad), String(bad)).toThrow(expect.objectContaining({ code: -32602 }))
  })
})

describe('the Solana fee ceiling', () => {
  it('a normal fee passes, above 0.005 SOL warns, above 0.05 SOL or 5% of the balance is a hard block', () => {
    expect(solFeeFlags(5000n, 100n * 10n ** 9n)).toEqual([])
    expect(solFeeFlags(SOL_FEE_WARN)).toEqual([])
    expect(solFeeFlags(SOL_FEE_WARN + 1n)[0]).toMatchObject({ level: 'warn', code: 'fee-high' })
    expect(solFeeFlags(SOL_FEE_MAX)[0]).toMatchObject({ level: 'warn', code: 'fee-high' })
    expect(solFeeFlags(SOL_FEE_MAX + 1n, 10n ** 15n)[0]).toMatchObject({ level: 'block', code: 'fee-abusive', message: 'Fee of 0.050000001 SOL: a normal transaction never costs this much. This is a way to drain money through the fee' })
    // 0.006 SOL: 6% of 0.1 SOL is a block, 0.6% of 1 SOL only a warning
    expect(solFeeFlags(6_000_000n, 100_000_000n)[0].code).toBe('fee-abusive')
    expect(solFeeFlags(6_000_000n, 1_000_000_000n)[0].code).toBe('fee-high')
    // a small wallet keeps paying normal fees: under 0.005 SOL the share does not matter
    expect(solFeeFlags(4_000_000n, 10_000_000n)).toEqual([])
  })

  it('staticSolFee: 5000 a signature plus unit limit x price (micro-lamports), 200 000 units an instruction by default', () => {
    const plain = decodeMessage(compileMessage(me.sol.address, [ix.systemTransfer(me.sol.address, you.sol.address, 1n)], BH))
    expect(staticSolFee(plain, plain.accountKeys)).toBe(5000n)
    const priced = decodeMessage(compileMessage(me.sol.address, [ix.computeUnitLimit(1_400_000), ix.computeUnitPrice(70_000_000_000n), ix.systemTransfer(me.sol.address, you.sol.address, 1n)], BH))
    expect(staticSolFee(priced, priced.accountKeys)).toBe(98_000_005_000n)
    const noLimit = decodeMessage(compileMessage(me.sol.address, [ix.computeUnitPrice(1_000_000n), ix.systemTransfer(me.sol.address, you.sol.address, 1n), ix.systemTransfer(me.sol.address, you.sol.address, 1n)], BH))
    expect(staticSolFee(noLimit, noLimit.accountKeys)).toBe(5000n + 400_000n)
  })

  describe('a node that understates the fee', () => {
    let fake: FakeNet
    afterEach(() => fake?.restore())
    it('cannot hide a priority fee the site set: the fee is the one the message asks for, and it is blocked', async () => {
      const wire = (lamports: number) => ({ lamports, owner: SYSTEM_PROGRAM, executable: false, rentEpoch: 0, space: 0, data: ['', 'base64'] })
      fake = installFakeNet(
        rpcRoute({
          getMultipleAccounts: ([keys]) => ({ context: { slot: 1 }, value: keys.map((k: string) => (k === me.sol.address ? wire(100e9) : null)) }),
          // quotes and simulates the base fee only, as if there were no priority fee
          getFeeForMessage: () => ({ context: { slot: 1 }, value: 5000 }),
          simulateTransaction: ([, cfg]) => ({ context: { slot: 1 }, value: { err: null, logs: [], unitsConsumed: 300, accounts: cfg.accounts.addresses.map((k: string) => (k === me.sol.address ? wire(100e9 - 5000) : null)) } })
        })
      )
      const msg = compileMessage(me.sol.address, [ix.computeUnitLimit(1_400_000), ix.computeUnitPrice(70_000_000_000n)], BH)
      const an = await analyzeSolana(jsonRpc('https://solana.node.test'), me.sol.address, msg)
      expect(an.fee).toBe(98_000_005_000n)
      expect(an).toMatchObject({ solDelta: 0n, paysFee: true, balance: 100_000_000_000n })
      expect(an.flags).toContainEqual(expect.objectContaining({ level: 'block', code: 'fee-abusive' }))
    })
  })
})
