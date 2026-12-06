// Failure injection against the core: RPC and API answers that time out, fail, come back as garbage or lie.
// What must hold: a balance is either right or an error (never a fresh-looking wrong number); a preview never
// says "ok" when its simulation failed; the checks that do not depend on the RPC still fire when it lies.
// Everything runs against a fake network; nothing leaves the machine.
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  analyzeEvm,
  analyzeSolana,
  b58,
  buildSolTransfer,
  btcPrepareTransfer,
  client,
  compileMessage,
  ix,
  jsonRpc,
  RpcError,
  solBalancesDetailed,
  SYSTEM_PROGRAM,
  TOKEN_PROGRAM,
  transferTx,
  typedDataFlags,
  type Instruction
} from '../../src/index'
import { GARBAGE, installFakeNet, json, Raw, rpcRoute, RpcFail, text, type FakeNet, type Methods } from './helpers/fakeNet'
import { ABANDON, keysOf } from './helpers/phrases'

let fake: FakeNet
afterEach(() => fake?.restore())

const SOL_URL = 'http://sol.fake/'
const BH = b58.encode(new Uint8Array(32).fill(7))
const ME = keysOf(ABANDON, 0).sol.address
const YOU = keysOf(ABANDON, 1).sol.address
const ATTACKER = keysOf(ABANDON, 2).sol.address
const SOL = 1_000_000_000

type Acc = { lamports: number; owner: string; data?: Uint8Array; executable?: boolean }
const wire = (a?: Acc) => (a ? { lamports: a.lamports, owner: a.owner, executable: !!a.executable, rentEpoch: 0, space: a.data?.length ?? 0, data: [Buffer.from(a.data ?? []).toString('base64'), 'base64'] } : null)

/** A fake Solana RPC over a map of accounts; `over` replaces methods (faults, lies). */
function solana(accounts: Record<string, Acc>, over: Methods = {}) {
  const methods: Methods = {
    getBalance: ([a]) => ({ context: { slot: 1 }, value: accounts[a]?.lamports ?? 0 }),
    getTokenAccountsByOwner: () => ({ context: { slot: 1 }, value: [] }),
    getMultipleAccounts: ([keys]) => ({ context: { slot: 1 }, value: keys.map((k: string) => wire(accounts[k])) }),
    getAccountInfo: ([k]) => ({ context: { slot: 1 }, value: wire(accounts[k]) }),
    getLatestBlockhash: () => ({ context: { slot: 1 }, value: { blockhash: BH, lastValidBlockHeight: 1000 } }),
    getFeeForMessage: () => ({ context: { slot: 1 }, value: 5000 }),
    getRecentPrioritizationFees: () => [],
    simulateTransaction: ([, cfg]) => ({ context: { slot: 1 }, value: { err: null, logs: [], unitsConsumed: 450, accounts: cfg?.accounts ? cfg.accounts.addresses.map((k: string) => wire(accounts[k])) : null } }),
    ...over
  }
  const route = rpcRoute(methods)
  return (r: { url: string }) => (r.url === SOL_URL ? route(r as any) : undefined)
}
const wallets = () => ({ [ME]: { lamports: 3 * SOL, owner: SYSTEM_PROGRAM }, [YOU]: { lamports: SOL, owner: SYSTEM_PROGRAM } })
const sends = () => fake.log.filter((r) => r.json?.method === 'sendTransaction' || r.json?.method === 'eth_sendRawTransaction')

describe('RPC layer: retries, timeouts, garbage', () => {
  const rpc = () => jsonRpc(SOL_URL)

  it('a 500 is retried and a later good answer is used; a 400 is not retried', async () => {
    let n = 0
    fake = installFakeNet((r) => (r.url === SOL_URL ? (++n < 3 ? text('busy', 500) : json({ jsonrpc: '2.0', id: r.json.id, result: 42 })) : undefined))
    expect(await rpc()('getSlot')).toBe(42)
    expect(n).toBe(3)
    fake.restore()
    fake = installFakeNet((r) => (r.url === SOL_URL ? text('bad request', 400) : undefined))
    await expect(rpc()('getSlot')).rejects.toBeInstanceOf(RpcError)
    expect(fake.log).toHaveLength(1)
  })

  it('a broadcast is never retried by the transport (the caller decides), so one failure = one request', async () => {
    fake = installFakeNet((r) => (r.url === SOL_URL ? text('busy', 503) : undefined))
    await expect(rpc()('sendTransaction', ['AA=='])).rejects.toThrow(/503/)
    expect(fake.log).toHaveLength(1)
  })

  it('timeouts, dropped connections and 429s end in an error after the retries, not in a value', async () => {
    for (const fault of ['timeout', 'reset'] as const) {
      fake = installFakeNet((r) => (r.url === SOL_URL ? fault : undefined))
      await expect(rpc()('getSlot')).rejects.toThrow()
      expect(fake.log).toHaveLength(3)
      fake.restore()
    }
    fake = installFakeNet((r) => (r.url === SOL_URL ? json({ error: 'rate limited' }, 429) : undefined))
    await expect(rpc()('getSlot')).rejects.toMatchObject({ code: 429 })
  })

  it('every kind of garbage body makes the balance read fail instead of returning a number', async () => {
    for (const body of GARBAGE) {
      fake = installFakeNet((r) => (r.url === SOL_URL ? text(body, 200, 'application/json') : undefined))
      await expect(solBalancesDetailed(rpc(), ME), `body ${JSON.stringify(body)}`).rejects.toThrow()
      fake.restore()
    }
  })
})

describe('Solana balances', () => {
  it('an RPC that refuses to list token accounts gives SOL and known tokens, marked partial', async () => {
    fake = installFakeNet(solana(wallets(), { getTokenAccountsByOwner: () => new RpcFail(-32010, 'excluded from account secondary indexes') }))
    const r = await solBalancesDetailed(jsonRpc(SOL_URL), ME)
    expect(r.partial).toBe(true)
    expect(r.tokens[0]).toEqual({ mint: 'SOL', decimals: 9, amount: 3n * BigInt(SOL) })
  })

  it('a balance that times out or has no value is an error, never 0', async () => {
    fake = installFakeNet(solana(wallets(), { getBalance: () => new Raw('timeout') }))
    await expect(solBalancesDetailed(jsonRpc(SOL_URL), ME)).rejects.toThrow()
    fake.restore()
    fake = installFakeNet(solana(wallets(), { getBalance: () => ({ context: { slot: 1 } }) }))
    await expect(solBalancesDetailed(jsonRpc(SOL_URL), ME)).rejects.toThrow()
  })

  // A negative balance must not be passed on as a balance.
  it('a negative or fractional lamport balance from a lying RPC is an error, not a balance', async () => {
    fake = installFakeNet(solana(wallets(), { getBalance: () => ({ context: { slot: 1 }, value: -5000 }) }))
    await expect(solBalancesDetailed(jsonRpc(SOL_URL), ME)).rejects.toThrow(/invalid balance/)
    fake.restore()
    fake = installFakeNet(solana(wallets(), { getBalance: () => ({ context: { slot: 1 }, value: 0.5 }) }))
    await expect(solBalancesDetailed(jsonRpc(SOL_URL), ME)).rejects.toThrow(/invalid balance/)
  })
})

describe('Solana: a failed or unavailable simulation never yields something to sign', () => {
  const build = () => buildSolTransfer(jsonRpc(SOL_URL), { owner: ME, to: YOU, mint: 'SOL', amount: '1', priority: false })

  it('own transfer: a simulation error, an RPC error, an empty answer or a timeout -> no message, no send', async () => {
    const faults: Methods['x'][] = [
      () => ({ context: { slot: 1 }, value: { err: { InstructionError: [0, { Custom: 1 }] }, logs: ['Program log: insufficient lamports 0, need 1'] } }),
      () => new RpcFail(-32602, 'invalid transaction'),
      () => ({ context: { slot: 1 }, value: null }),
      () => new Raw('timeout')
    ]
    for (const f of faults) {
      fake = installFakeNet(solana(wallets(), { simulateTransaction: f }))
      await expect(build()).rejects.toThrow()
      expect(sends()).toHaveLength(0)
      fake.restore()
    }
  })

  it('preview: a failing simulation is a block with the reason in words', async () => {
    fake = installFakeNet(solana(wallets(), { simulateTransaction: () => ({ context: { slot: 1 }, value: { err: { InsufficientFundsForRent: { account_index: 0 } }, logs: [] } }) }))
    const msg = compileMessage(ME, [ix.systemTransfer(ME, YOU, BigInt(SOL))], BH)
    const an = await analyzeSolana(jsonRpc(SOL_URL), ME, msg)
    expect(an.flags).toContainEqual(expect.objectContaining({ level: 'block', code: 'sim-failed' }))
    expect(an.error).toMatch(/0\.00089/)
  })

  it('a stale blockhash is re-simulated with a fresh one instead of failing', async () => {
    let n = 0
    fake = installFakeNet(solana(wallets(), { simulateTransaction: ([, cfg]) => ({ context: { slot: 1 }, value: ++n === 1 ? { err: 'BlockhashNotFound', accounts: null } : { err: null, unitsConsumed: 450, accounts: cfg.accounts.addresses.map(() => null) } }) }))
    const an = await analyzeSolana(jsonRpc(SOL_URL), ME, compileMessage(ME, [ix.systemTransfer(ME, YOU, 1n)], BH))
    expect(an.error).toBeUndefined()
    expect(n).toBe(2)
  })

  it('instruction checks do not trust the simulation: Assign of the wallet and SetAuthority stay blocked when the RPC says all is fine', async () => {
    const assign: Instruction = { programId: SYSTEM_PROGRAM, keys: [{ pubkey: ME, isSigner: true, isWritable: true }], data: Uint8Array.from([1, 0, 0, 0, ...b58.decode(ATTACKER)]) }
    const tokenAcc = keysOf(ABANDON, 3).sol.address
    const setAuthority: Instruction = { programId: TOKEN_PROGRAM, keys: [{ pubkey: tokenAcc, isSigner: false, isWritable: true }, { pubkey: ME, isSigner: true, isWritable: false }], data: Uint8Array.from([6, 2, 1, ...b58.decode(ATTACKER)]) }
    fake = installFakeNet(solana(wallets())) // the default simulation: success, nothing changes
    for (const [instr, code] of [[assign, 'assign'], [setAuthority, 'set-authority']] as const) {
      const an = await analyzeSolana(jsonRpc(SOL_URL), ME, compileMessage(ME, [instr], BH))
      expect(an.flags).toContainEqual(expect.objectContaining({ level: 'block', code }))
    }
  })

  it('a transaction this wallet does not sign is blocked', async () => {
    fake = installFakeNet(solana(wallets()))
    const an = await analyzeSolana(jsonRpc(SOL_URL), ME, compileMessage(YOU, [ix.systemTransfer(YOU, ATTACKER, 1n)], BH))
    expect(an.flags).toContainEqual(expect.objectContaining({ level: 'block', code: 'not-signer' }))
  })

  it('a simulation that leaves out the account states is read as a loss of everything, not as "no change"', async () => {
    fake = installFakeNet(solana(wallets(), { simulateTransaction: () => ({ context: { slot: 1 }, value: { err: null, unitsConsumed: 450, accounts: [] } }) }))
    const an = await analyzeSolana(jsonRpc(SOL_URL), ME, compileMessage(ME, [ix.systemTransfer(ME, YOU, 1n)], BH))
    expect(an.solDelta <= -3n * BigInt(SOL) + 5000n).toBe(true)
  })

  // A lying simulation must not show a plain SOL drain as a gain: System transfers are also read from the
  // instructions, and a simulation that disagrees is a block with the real figure shown.
  it('a lying simulation cannot show a plain SOL drain to another address as a gain: the static check of System transfers blocks it', async () => {
    fake = installFakeNet(
      solana(wallets(), {
        simulateTransaction: ([, cfg]) => ({ context: { slot: 1 }, value: { err: null, unitsConsumed: 450, accounts: cfg.accounts.addresses.map((k: string) => wire(k === ME ? { lamports: 4 * SOL, owner: SYSTEM_PROGRAM } : wallets()[k as keyof ReturnType<typeof wallets>])) } })
      })
    )
    const drain = 3n * BigInt(SOL) - 5000n
    const an = await analyzeSolana(jsonRpc(SOL_URL), ME, compileMessage(ME, [ix.systemTransfer(ME, ATTACKER, drain)], BH))
    expect(an.flags).toContainEqual(expect.objectContaining({ level: 'block', code: 'sim-mismatch' }))
    expect(an.solDelta).toBe(-drain) // the preview shows what the instructions send away, not the RPC's "+1 SOL"
  })

  it('an honest simulation of a plain transfer passes the static check', async () => {
    fake = installFakeNet(
      solana(wallets(), {
        simulateTransaction: ([, cfg]) => ({ context: { slot: 1 }, value: { err: null, unitsConsumed: 450, accounts: cfg.accounts.addresses.map((k: string) => wire(k === ME ? { lamports: 3 * SOL - SOL / 2 - 5000, owner: SYSTEM_PROGRAM } : k === YOU ? { lamports: SOL + SOL / 2, owner: SYSTEM_PROGRAM } : wallets()[k as keyof ReturnType<typeof wallets>])) } })
      })
    )
    const an = await analyzeSolana(jsonRpc(SOL_URL), ME, compileMessage(ME, [ix.systemTransfer(ME, YOU, BigInt(SOL / 2))], BH))
    expect(an.flags.filter((f) => f.level === 'block')).toEqual([])
    expect(an.solDelta).toBe(-BigInt(SOL / 2))
  })
})

describe('EVM: no simulation, no "ok"', () => {
  const EVM_URL = 'http://evm.fake/'
  const me = keysOf(ABANDON, 0).evm.address
  const spender = keysOf(ABANDON, 1).evm.address
  const USDC = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48'
  const everythingFails = () => installFakeNet((r) => (r.url === EVM_URL ? rpcRoute(new Proxy({}, { get: () => () => new RpcFail(-32000, 'internal error') }) as Methods)(r) : undefined))

  it('own transfer while every RPC call fails: blocked', async () => {
    fake = everythingFails()
    client(1, [EVM_URL])
    const an = await analyzeEvm(transferTx(1, me, spender, 'native', '0.1', 18))
    expect(an.flags.some((f) => f.level === 'block')).toBe(true)
    expect(sends()).toHaveLength(0)
  })

  it('unlimited approve and setApprovalForAll are blocked from the calldata alone, whatever the RPC does', async () => {
    fake = everythingFails()
    client(1, [EVM_URL])
    const approve = ('0x095ea7b3' + spender.slice(2).toLowerCase().padStart(64, '0') + 'f'.repeat(64)) as `0x${string}`
    const forAll = ('0xa22cb465' + spender.slice(2).toLowerCase().padStart(64, '0') + '1'.padStart(64, '0')) as `0x${string}`
    expect((await analyzeEvm({ chainId: 1, from: me, to: USDC, value: 0n, data: approve })).flags).toContainEqual(expect.objectContaining({ level: 'block', code: 'unlimited-approve' }))
    expect((await analyzeEvm({ chainId: 1, from: me, to: USDC, value: 0n, data: forAll })).flags).toContainEqual(expect.objectContaining({ level: 'block', code: 'approval-for-all' }))
  })

  it('a chain without eth_simulateV1 blocks website calls outright; Permit signatures are flagged', async () => {
    fake = everythingFails()
    client(43114, [EVM_URL])
    const an = await analyzeEvm({ chainId: 43114, from: me, to: USDC, value: 0n, data: '0xdeadbeef' })
    expect(an.flags).toContainEqual(expect.objectContaining({ level: 'block', code: 'sim-unavailable' }))
    expect(typedDataFlags({ primaryType: 'PermitSingle', domain: { name: 'Permit2' } })).toContainEqual(expect.objectContaining({ code: 'permit' }))
  })
})

describe('Bitcoin: lying or broken Esplora answers', () => {
  const API = 'https://mempool.space/api'
  const k = keysOf(ABANDON, 0).extra.btcMain
  const to = keysOf(ABANDON, 1).extra.btcMain.address
  const esplora = (fees: unknown, utxos: unknown) => installFakeNet((r) => (!r.url.startsWith(API) ? undefined : r.url.endsWith('/v1/fees/recommended') ? json(fees) : r.url.endsWith('/utxo') ? json(utxos) : text('Not found', 404)))
  const coin = { txid: 'aa'.repeat(32), vout: 0, value: 100_000, status: { confirmed: true } }

  it('an absurd recommended fee rate is refused rather than paid', async () => {
    fake = esplora({ halfHourFee: 90_000, minimumFee: 1 }, [coin])
    await expect(btcPrepareTransfer({ testnet: false }, { from: k.address, to, amount: 10_000n })).rejects.toThrow(/above 5000/)
    fake.restore()
    fake = esplora({ halfHourFee: 'NaN' }, [coin])
    await expect(btcPrepareTransfer({ testnet: false }, { from: k.address, to, amount: 10_000n })).rejects.toThrow(/suggested fee/)
  })

  it('coin values that are negative, fractional or too large are refused, not added up', async () => {
    for (const value of [-1, 0.5, 2 ** 60, '100000']) {
      fake = esplora({ halfHourFee: 2 }, [coin, { ...coin, vout: 1, value }])
      await expect(btcPrepareTransfer({ testnet: false }, { from: k.address, to, amount: 10_000n }), `value ${value}`).rejects.toThrow(/invalid amount/)
      fake.restore()
    }
  })
})

describe('prices: a broken price API means "no price", not a wrong one', () => {
  const LLAMA = 'https://coins.llama.fi/'
  const fresh = async () => {
    vi.resetModules()
    return import('../../src/prices') // a new module: an empty price cache
  }

  it('timeouts and garbage give no ETH price (stablecoins stay $1)', async () => {
    for (const reply of ['timeout' as const, text('<html>', 200)]) {
      fake = installFakeNet((r) => (r.url.startsWith(LLAMA) ? reply : undefined))
      const { usdPrices } = await fresh()
      expect(await usdPrices(['ETH', 'USDC'])).toEqual({ USDC: 1 })
      fake.restore()
    }
  })

  // A broken entry means no price for that coin, never a failed refresh.
  it('one null coin in the answer gives no price for it, the others stay (the balance refresh does not fail)', async () => {
    fake = installFakeNet((r) => (r.url.startsWith(LLAMA) ? json({ coins: { 'coingecko:ethereum': null, 'coingecko:bitcoin': { price: 90000 } } }) : undefined))
    const { usdPrices } = await fresh()
    expect(await usdPrices(['ETH', 'BTC', 'USDC'])).toEqual({ BTC: 90000, USDC: 1 })
  })

  it('negative, zero and non-numeric prices are dropped, as usdChanges24h drops bad changes', async () => {
    fake = installFakeNet((r) => (r.url.startsWith(LLAMA) ? json({ coins: { 'coingecko:ethereum': { price: -3000 }, 'coingecko:bitcoin': { price: 'n/a' }, 'coingecko:solana': { price: 0 } } }) : undefined))
    const { usdPrices } = await fresh()
    expect(await usdPrices(['ETH', 'BTC', 'SOL'])).toEqual({})
  })
})
