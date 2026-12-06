// From Solana to EVM networks through LI.FI: recorded /quote answers of the four bridges that answer from Solana
// (NEAR Intents, Relay, Layerswap, LI.FI Intents) and NEAR Intents' own status answers (tests/vectors/lifi), a fake
// Solana node that simulates what a test says, and fetch replaced: no real network, nothing is ever sent.
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ed25519 } from '@noble/curves/ed25519.js'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { fromB64, toB64 } from '../src/bytes'
import { checkSwapQuote, LIFI_SOL, LIFI_SOLANA, lifiCheckedQuote, parseQuote, type SwapQuote, type SwapRequest } from '../src/evm/lifi'
import { checkNearDeposit, checkSolSwapSimulation, depositsOf, intentPays, LIFI_SOL_FEE_WALLET, readSvmTx, RELAY_DEPOSITORY_PROGRAM, SOL_RENT_CAP } from '../src/evm/lifiSolana'
import { planSolSwap, quoteView, sendSolSwap, swapRequest, watchBridges, type BridgeEntry, type JournalPatch } from '../src/evm/swapflow'
import { swapTokens } from '../src/evm/swapList'
import type { Rpc } from '../src/rpc'
import { b58, decodeMessage, getAta, parseTransaction, serializeTransaction, SYSTEM_PROGRAM, TOKEN_PROGRAM, type Bytes } from '../src/sol/tx'
import { installFakeNet, json, type FakeNet } from './reliability/helpers/fakeNet'

const dir = resolve(dirname(fileURLToPath(import.meta.url)), 'vectors/lifi')
const load = (name: string) => JSON.parse(readFileSync(resolve(dir, `${name}.json`), 'utf8'))
const raw = (name: string) => load(`quote-${name}`)
const ME = '0xf153b67e34d0EaDaE057B41FA45082F353707CC1'
const MY_SOL = 'HzdzUCKE8heNiqetCbfmKCojMzPos6N1KtUJSgMrWGig'
const THIEF = '0x000000000000000000000000000000000000bEEF'
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
const NEAR_USDC_DEPOSIT = '6ZY63yJSVzexMHv9iZMneuhawRGcCmVwcvRhi8mZdy5E'
const NEAR_SOL_DEPOSIT = '5LdMseE3iqvKA26YFtA7cHsEZ59opSZuZrfNECGHNTqX'
const ROUTES = ['sol-base-usdc', 'sol-arb-eth-near', 'sol-base-usdc-relay', 'sol-base-usdc-layerswap', 'sol-base-usdc-intents']
const tok = (chain: number | 'solana', symbol: string) => swapTokens(chain).find((t) => t.symbol === symbol)!

function wantOf(r: any): SwapRequest {
  const a = r.action
  return { fromChain: a.fromChainId, toChain: a.toChainId, fromToken: a.fromToken.address, toToken: a.toToken.address, fromAmount: BigInt(a.fromAmount), fromAddress: a.fromAddress, toAddress: a.toAddress, slippage: 0.005 }
}
const codes = (q: SwapQuote, w: SwapRequest) => checkSwapQuote(q, w).map((f) => f.code)
/** The recorded answer with its Solana transaction changed by `patch` (signature slots and message bytes). */
function withSvm(name: string, patch: (t: { signatures: Bytes[]; message: Bytes }) => void) {
  const r = raw(name)
  const t = parseTransaction(fromB64(r.transactionRequest.data))
  patch(t)
  r.transactionRequest.data = toB64(serializeTransaction(t.signatures, t.message))
  return { r, q: parseQuote(r), want: wantOf(r) }
}
/** Replace every copy of one 32-byte key in a message. */
function swapKeyBytes(msg: Bytes, from: string, to: string) {
  const a = b58.decode(from)
  const b = b58.decode(to)
  for (let i = 0; i + 32 <= msg.length; i++) if (a.every((x, k) => msg[i + k] === x)) msg.set(b, i)
}
/** NEAR's recorded status answer for a deposit address; `patch` forges it, its deadline is moved to the future. */
function nearStatus(name: string, patch?: (r: any) => void) {
  const r = load(`near-status-${name}`)
  r.quoteResponse.quoteRequest.deadline = new Date(Date.now() + 3_600_000).toISOString()
  patch?.(r)
  return r
}

/* ---------------- a fake Solana node: accounts as the test sets them, a simulation that applies `effect` ---------------- */
type Acc = { lamports: number; owner: string; data: [string, 'base64'] } | null
const tokenAcc = (mint: string, owner: string, amount: bigint, delegate?: string): Acc => {
  const d = new Uint8Array(165)
  d.set(b58.decode(mint), 0)
  d.set(b58.decode(owner), 32)
  new DataView(d.buffer).setBigUint64(64, amount, true)
  if (delegate) {
    d[72] = 1
    d.set(b58.decode(delegate), 76)
  }
  d[108] = 1
  return { lamports: 2_039_280, owner: TOKEN_PROGRAM, data: [toB64(d), 'base64'] }
}
const mintAcc = (decimals: number): Acc => {
  const d = new Uint8Array(82)
  d[44] = decimals
  return { lamports: 1_000_000, owner: TOKEN_PROGRAM, data: [toB64(d), 'base64'] }
}
const walletAcc = (lamports: bigint): Acc => ({ lamports: Number(lamports), owner: SYSTEM_PROGRAM, data: ['', 'base64'] })
const MY_USDC = getAta(MY_SOL, USDC, TOKEN_PROGRAM)
const FEE = 37_500n
interface Chain {
  sol: bigint
  usdc: bigint
  /** what the simulation does to the wallet: SOL and USDC leaving (fee excluded), a delegate set on its USDC account */
  effect: { sol?: bigint; usdc?: bigint; delegate?: string }
  calls: string[]
  /** lookup tables by address (Relay's route uses one) */
  tables: Map<string, string[]>
}
function fakeSol(c: Chain): Rpc {
  const state = (k: string, after: boolean): Acc => {
    if (k === MY_SOL) return walletAcc(c.sol - (after ? (c.effect.sol ?? 0n) + FEE : 0n))
    if (k === MY_USDC) return tokenAcc(USDC, MY_SOL, c.usdc - (after ? c.effect.usdc ?? 0n : 0n), after ? c.effect.delegate : undefined)
    if (k === USDC) return mintAcc(6)
    const t = c.tables.get(k)
    if (t) {
      const d = new Uint8Array(56 + 32 * t.length)
      t.forEach((a, i) => d.set(b58.decode(a), 56 + 32 * i))
      return { lamports: 1, owner: 'AddressLookupTab1e1111111111111111111111111', data: [toB64(d), 'base64'] }
    }
    return null
  }
  return (async (method: string, params: any[] = []) => {
    c.calls.push(method)
    if (method === 'getMultipleAccounts') return { value: params[0].map((k: string) => state(k, false)) }
    if (method === 'simulateTransaction') return { value: { err: null, unitsConsumed: 60_000, logs: [], accounts: params[1].accounts.addresses.map((k: string) => state(k, true)) } }
    if (method === 'getFeeForMessage') return { value: Number(FEE) }
    if (method === 'getLatestBlockhash') return { value: { blockhash: b58.encode(new Uint8Array(32).fill(7)), lastValidBlockHeight: 4242 } }
    throw new Error('fake Solana node: unexpected ' + method)
  }) as Rpc
}

let fake: FakeNet
let quote: any
let near: Record<string, any> = {}
let statuses: unknown[] = []
beforeAll(() => {
  fake = installFakeNet((r) => {
    if (r.url.startsWith('https://li.quest/v1/quote')) return json(typeof quote === 'function' ? quote(r.url) : quote)
    if (r.url.startsWith('https://li.quest/v1/status')) return json(statuses.shift() || { status: 'PENDING' })
    if (r.url.startsWith('https://1click.chaindefuser.com/v0/status')) {
      const a = new URL(r.url).searchParams.get('depositAddress')!
      const v = near[a]
      return v === 'reset' ? 'reset' : v ? json(v) : json({ message: `Deposit address ${a} not found`, statusCode: 404 }, 404)
    }
    return undefined
  })
})
afterAll(() => fake.restore())
beforeEach(() => {
  near = { [NEAR_USDC_DEPOSIT]: nearStatus('base-usdc'), [NEAR_SOL_DEPOSIT]: nearStatus('arb-eth') }
})

describe('what LI.FI sends from Solana (recorded 14.11.2026)', () => {
  it('one unsigned v0 transaction: this wallet the fee payer and only signer, a blockhash of LI.FI’s own', () => {
    for (const name of ROUTES) {
      const r = raw(name)
      const t = readSvmTx(r.transactionRequest.data)!
      expect(t.m.version).toBe(0)
      expect(t.m.numRequiredSignatures).toBe(1)
      expect(t.signatures).toHaveLength(1)
      expect(t.signatures[0].every((b) => b === 0)).toBe(true)
      expect(t.m.accountKeys[0]).toBe(MY_SOL)
      expect(r.transactionRequest.to).toBeUndefined()
    }
  })

  it('the bridges that answer, and all their transactions pass the static checks', () => {
    expect(ROUTES.map((n) => raw(n).tool)).toEqual(['near', 'near', 'relaydepository', 'layerswap', 'lifiIntents'])
    for (const name of ROUTES) {
      const r = raw(name)
      expect(codes(parseQuote(r), wantOf(r)), name).toEqual([])
    }
  })

  it('NEAR Intents: the deposit is a plain transfer to a one-time address, LI.FI’s fee goes to its own wallet', () => {
    const usdc = readSvmTx(raw('sol-base-usdc').transactionRequest.data)!
    expect(depositsOf(usdc.m, MY_SOL)).toEqual([{ owner: NEAR_USDC_DEPOSIT, account: getAta(NEAR_USDC_DEPOSIT, USDC, TOKEN_PROGRAM), amount: 19_950_000n }])
    const sol = readSvmTx(raw('sol-arb-eth-near').transactionRequest.data)!
    expect(depositsOf(sol.m, MY_SOL)).toEqual([{ owner: NEAR_SOL_DEPOSIT, account: NEAR_SOL_DEPOSIT, amount: 498_750_000n }])
    expect(getAta(LIFI_SOL_FEE_WALLET, USDC, TOKEN_PROGRAM)).toBe(usdc.m.accountKeys[3])
  })

  it('LI.FI Intents: the order names the chain, the token, the amount and the receiver', () => {
    const r = raw('sol-base-usdc-intents')
    const t = readSvmTx(r.transactionRequest.data)!
    const order = t.m.instructions.find((i) => i.programId === 'LiFiRp8RM7nJUZyUYC9FPPpDr7sAy5XPfBN6ABzBgT7')!
    const o = { chainId: 8453, token: r.action.toToken.address, minAmount: BigInt(r.estimate.toAmountMin), receiver: ME }
    expect(intentPays(order.data, o)).toBe(true)
    expect(intentPays(order.data, { ...o, receiver: THIEF })).toBe(false)
    expect(intentPays(order.data, { ...o, chainId: 42161 })).toBe(false)
    expect(intentPays(order.data, { ...o, minAmount: o.minAmount + 1n })).toBe(false)
  })
})

describe('forged or changed Solana transactions are blocked before any simulation', () => {
  it('a second signer, a pre-signed transaction, another fee payer', () => {
    const two = withSvm('sol-base-usdc', (t) => (t.message[1] = 2)) // numRequiredSignatures 2, one slot
    expect(codes(two.q, two.want)).toContain('lifi-signers')
    const signed = withSvm('sol-base-usdc', (t) => t.signatures[0].fill(9))
    expect(codes(signed.q, signed.want)).toEqual(['lifi-signers'])
    const r = raw('sol-base-usdc')
    expect(codes(parseQuote(r), { ...wantOf(r), fromAddress: NEAR_USDC_DEPOSIT })).toEqual(expect.arrayContaining(['lifi-from', 'lifi-signers']))
  })

  it('a program that is not pinned: blocked (Relay’s depository swapped for an unknown one)', () => {
    const f = withSvm('sol-base-usdc-relay', (t) => swapKeyBytes(t.message, RELAY_DEPOSITORY_PROGRAM, 'Stake11111111111111111111111111111111111111'))
    expect(codes(f.q, f.want)).toEqual(['lifi-program'])
  })

  it('a bridge with a program that is not pinned (Mayan, on most routes to Base): asked again without it', async () => {
    const mayan = () => {
      const r = withSvm('sol-base-usdc-relay', (t) => swapKeyBytes(t.message, RELAY_DEPOSITORY_PROGRAM, 'Stake11111111111111111111111111111111111111')).r
      r.tool = 'mayanFastMCTP'
      return r
    }
    const w = wantOf(raw('sol-base-usdc-relay'))
    // the first answer cannot be signed, the second (another bridge) can
    quote = (url: string) => (new URL(url).searchParams.get('denyBridges') ? raw('sol-base-usdc-relay') : mayan())
    const n = fake.hits('li.quest/v1/quote').length
    const ok = await lifiCheckedQuote(w)
    expect(ok.flags.filter((f) => f.level === 'block')).toEqual([])
    expect(ok.quote.tool).toBe('relaydepository')
    expect(fake.hits('li.quest/v1/quote').slice(n).map((r) => new URL(r.url).searchParams.get('denyBridges'))).toEqual([null, 'mayanFastMCTP'])
    // every answer has it: two retries, then the block stays
    quote = () => mayan()
    const m = fake.hits('li.quest/v1/quote').length
    expect((await lifiCheckedQuote(w)).flags.map((f) => f.code)).toContain('lifi-program')
    expect(fake.hits('li.quest/v1/quote').length - m).toBe(2)
  })

  it('LI.FI Intents order paying someone else', () => {
    const f = withSvm('sol-base-usdc-intents', (t) => {
      const h = Buffer.from(t.message).toString('hex').replace(ME.slice(2).toLowerCase(), THIEF.slice(2).toLowerCase())
      t.message.set(Buffer.from(h, 'hex'))
    })
    expect(codes(f.q, f.want)).toEqual(['lifi-receiver'])
  })

  it('garbage, an EVM transaction for a Solana swap, a Solana transaction for an EVM swap, another receiver', () => {
    const r = raw('sol-base-usdc')
    r.transactionRequest.data = 'AAAA'
    expect(codes(parseQuote(r), wantOf(r))).toEqual(['lifi-calldata'])
    const e = raw('sol-base-usdc')
    e.transactionRequest = { to: '0x1231DEB6f5749EF6cE6943a275A1D3E7486F4EaE', data: '0x', value: '0x0', chainId: 8453, from: ME }
    expect(codes(parseQuote(e), wantOf(e))).toEqual(['lifi-svm'])
    const q = parseQuote(raw('sol-base-usdc'))
    expect(codes(q, { ...wantOf(raw('sol-base-usdc')), toAddress: THIEF })).toEqual(['lifi-to'])
  })
})

describe('NEAR Intents is asked directly about the deposit address', () => {
  const route = () => {
    const r = raw('sol-base-usdc')
    return { q: parseQuote(r), want: wantOf(r), m: readSvmTx(r.transactionRequest.data)!.m }
  }
  it('it names this wallet as receiver and for refunds, the same amount and minimum: confirmed', async () => {
    const { q, want, m } = route()
    const r = await checkNearDeposit(m, q, want)
    expect(r.receiver).toBe('bridge')
    expect(r.flags.map((f) => [f.level, f.code])).toEqual([['info', 'lifi-near-ok']])
    expect(new URL(fake.hits('1click.chaindefuser.com').at(-1)!.url).searchParams.get('depositAddress')).toBe(NEAR_USDC_DEPOSIT)
  })
  it('another receiver, another refund address, another amount, a lower minimum, a late order: blocked', async () => {
    const { q, want, m } = route()
    const cases: [(r: any) => void, string][] = [
      [(r) => (r.quoteResponse.quoteRequest.recipient = THIEF), 'lifi-receiver'],
      [(r) => (r.quoteResponse.quoteRequest.recipientType = 'INTENTS'), 'lifi-receiver'],
      [(r) => (r.quoteResponse.quoteRequest.refundTo = NEAR_USDC_DEPOSIT), 'lifi-refund'],
      [(r) => (r.quoteResponse.quote.amountIn = '1'), 'lifi-near-amount'],
      [(r) => (r.quoteResponse.quote.minAmountOut = String(q.toAmountMin - 1n)), 'lifi-near-min'],
      [(r) => (r.quoteResponse.quote.depositAddress = NEAR_SOL_DEPOSIT), 'lifi-near-deposit'],
      [(r) => (r.quoteResponse.quoteRequest.deadline = new Date(Date.now() - 1000).toISOString()), 'lifi-near-late']
    ]
    for (const [patch, code] of cases) {
      near[NEAR_USDC_DEPOSIT] = nearStatus('base-usdc', patch)
      const r = await checkNearDeposit(m, q, want)
      expect(r.flags.map((f) => [f.level, f.code]), code).toEqual([['block', code]])
    }
  })
  it('an address NEAR does not know: blocked; NEAR not answering: only a warning, the receiver stays a promise', async () => {
    const { q, want, m } = route()
    delete near[NEAR_USDC_DEPOSIT]
    expect((await checkNearDeposit(m, q, want)).flags.map((f) => [f.level, f.code])).toEqual([['block', 'lifi-near-unknown']])
    near[NEAR_USDC_DEPOSIT] = 'reset'
    const r = await checkNearDeposit(m, q, want)
    expect([r.receiver, r.flags.map((f) => [f.level, f.code])]).toEqual(['promise', [['warn', 'lifi-near-unchecked']]])
  })
})

describe('the simulation against the quote', () => {
  const usdcQ = () => parseQuote(raw('sol-base-usdc')) // 20 USDC
  const solQ = () => parseQuote(raw('sol-arb-eth-near')) // 0.5 SOL
  const an = (solDelta: bigint, tokens: { mint: string; delta: bigint }[] = [], flags: any[] = []) => ({ solDelta, tokens: tokens.map((t) => ({ ...t, decimals: 6, program: TOKEN_PROGRAM })), flags })
  it('only the token given leaves, no more than quoted; SOL only for the rent of a new account', () => {
    expect(checkSolSwapSimulation(usdcQ(), an(-2_039_280n, [{ mint: USDC, delta: -20_000_000n }]))).toEqual([])
    expect(checkSolSwapSimulation(solQ(), an(-500_000_000n - 2_039_280n))).toEqual([])
    expect(checkSolSwapSimulation(solQ(), an(-500_000_000n - SOL_RENT_CAP - 1n)).map((f) => f.code)).toEqual(['lifi-sim-more'])
    expect(checkSolSwapSimulation(usdcQ(), an(-SOL_RENT_CAP - 1n, [{ mint: USDC, delta: -20_000_000n }])).map((f) => f.code)).toEqual(['lifi-sim-more'])
  })
  it('more of the token, another token, nothing at all, a spending right: blocked', () => {
    expect(checkSolSwapSimulation(usdcQ(), an(0n, [{ mint: USDC, delta: -20_000_001n }])).map((f) => f.code)).toEqual(['lifi-sim-more'])
    expect(checkSolSwapSimulation(usdcQ(), an(0n, [{ mint: USDC, delta: -20_000_000n }, { mint: 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', delta: -1n }])).map((f) => f.code)).toEqual(['lifi-sim-extra'])
    expect(checkSolSwapSimulation(usdcQ(), an(0n)).map((f) => f.code)).toEqual(['lifi-sim-none'])
    expect(checkSolSwapSimulation(usdcQ(), an(0n, [{ mint: USDC, delta: -20_000_000n }], [{ level: 'warn', code: 'delegate', message: '' }])).map((f) => f.code)).toEqual(['lifi-sim-approve'])
  })
})

describe('planSolSwap: quote, checks, receiver, simulation', () => {
  const chain = (effect: Chain['effect'] = {}): Chain => ({ sol: 1_000_000_000n, usdc: 50_000_000n, effect, calls: [], tables: new Map() })
  const input = { from: tok('solana', 'USDC'), to: tok(8453, 'USDC'), amount: 20_000_000n, evm: ME as `0x${string}`, sol: MY_SOL, slippage: 0.005 }

  it('NEAR Intents, USDC to Base: receiver confirmed by the bridge, the simulation matches, ready to sign', async () => {
    quote = raw('sol-base-usdc')
    const c = chain({ usdc: 20_000_000n, sol: 2_039_280n })
    const p = await planSolSwap(input, fakeSol(c))
    expect(p.flags.filter((f) => f.level !== 'info')).toEqual([])
    expect(p.flags.map((f) => f.code)).toEqual(['lifi-near-ok', 'lifi-bridge'])
    expect(p.message).toBeDefined()
    expect(p.analysis).toMatchObject({ solDelta: -2_039_280n, fee: FEE, tokens: [{ mint: USDC, delta: -20_000_000n, decimals: 6 }] })
    expect(p.receiver).toBe('bridge')
    expect(p.bridge).toEqual({ tool: 'near', fromChain: LIFI_SOLANA, toChain: 8453, toNetwork: 'Base' })
    expect(p.title).toBe('Transfer to Base')
    expect(p.network).toBe('Solana')
    expect(p.journal.title).toBe('20 USDC to ≈19.941774 USDC (Base)')
    expect(p.details).toEqual([
      { label: 'You get on Base', value: '≈ 19.941774 USDC, as promised by the bridge' },
      { label: 'Minimum', value: '19.842065 USDC' },
      { label: 'Slippage', value: '0.5%' },
      { label: 'Bridge', value: 'NEAR Intents, ≈ 22 s' },
      { label: 'Recipient', value: 'this wallet 0xf153…7CC1, confirmed by the bridge' },
      { label: 'Route fee', value: expect.stringMatching(/^\$/) },
      { label: 'Programs', value: 'LI.FI, Token, Associated Token' }
    ])
    expect(p.programs).toEqual(['LI.FI', 'Token', 'Associated Token'])
    // the token it brings becomes a known token of this wallet's EVM address
    expect(p.receive).toEqual({ owner: ME, token: expect.objectContaining({ chainId: 8453, address: input.to.id, symbol: 'USDC', decimals: 6 }) })
    // the request: from this Solana address to this wallet's own EVM address
    const u = new URL(fake.hits('li.quest/v1/quote').at(-1)!.url)
    expect([u.searchParams.get('fromChain'), u.searchParams.get('fromAddress'), u.searchParams.get('toAddress'), u.searchParams.get('allowDestinationCall')]).toEqual([String(LIFI_SOLANA), MY_SOL, ME, 'false'])
  })

  it('SOL to Arbitrum ETH through NEAR Intents', async () => {
    quote = raw('sol-arb-eth-near')
    const p = await planSolSwap({ ...input, from: tok('solana', 'SOL'), to: tok(42161, 'ETH'), amount: 500_000_000n }, fakeSol(chain({ sol: 500_000_000n })))
    expect(p.flags.filter((f) => f.level === 'block')).toEqual([])
    expect(p.journal.title).toBe('0.5 SOL to ≈0.020257 ETH (Arbitrum)')
    expect(p.journal.assets.map((a) => [a.symbol, a.chain])).toEqual([['SOL', 'solana'], ['ETH', 'evm']])
  })

  it('Relay and Layerswap: the receiver is only the bridge’s promise, said as a warning', async () => {
    for (const name of ['sol-base-usdc-relay', 'sol-base-usdc-layerswap']) {
      quote = raw(name) // 100 USDC
      const c = { ...chain({ usdc: 100_000_000n }), usdc: 100_000_000n }
      const t = readSvmTx(quote.transactionRequest.data)!
      // Relay's route loads accounts from a lookup table: any addresses will do for the fake node
      for (const l of t.m.lookups) c.tables.set(l.account, Array.from({ length: 32 }, (_, i) => b58.encode(new Uint8Array(32).fill(i + 1))))
      const p = await planSolSwap({ ...input, amount: 100_000_000n }, fakeSol(c))
      expect(p.flags.filter((f) => f.level !== 'info').map((f) => [f.level, f.code]), name).toEqual([['warn', 'lifi-promise']])
      expect(p.receiver).toBe('promise')
      expect(p.details.find((d) => d.label === 'Recipient')!.value).toMatch(/as stated by the bridge$/)
      expect(p.message).toBeDefined()
    }
  })

  it('LI.FI Intents: the receiver read from the order', async () => {
    quote = raw('sol-base-usdc-intents')
    const p = await planSolSwap({ ...input, amount: 100_000_000n }, fakeSol({ ...chain({ usdc: 100_000_000n }), usdc: 100_000_000n }))
    expect(p.flags.map((f) => f.code)).toEqual(['lifi-order-ok', 'lifi-bridge'])
    expect(p.receiver).toBe('order')
  })

  it('a node simulating more leaving than quoted: blocked, nothing to sign', async () => {
    quote = raw('sol-base-usdc')
    const p = await planSolSwap(input, fakeSol(chain({ usdc: 25_000_000n })))
    expect(p.flags.filter((f) => f.level === 'block').map((f) => f.code)).toEqual(['lifi-sim-more'])
  })

  it('NEAR naming another receiver: blocked before the node is even asked', async () => {
    quote = raw('sol-base-usdc')
    near[NEAR_USDC_DEPOSIT] = nearStatus('base-usdc', (r) => (r.quoteResponse.quoteRequest.recipient = THIEF))
    const c = chain({ usdc: 20_000_000n })
    const p = await planSolSwap(input, fakeSol(c))
    expect(p.flags.map((f) => f.code)).toEqual(['lifi-receiver'])
    expect(p.message).toBeUndefined()
    expect(c.calls).toEqual([])
  })

  it('a wallet without an EVM address, or Solana to Solana: refused before any request', async () => {
    const n = fake.log.length
    await expect(planSolSwap({ ...input, evm: '' }, fakeSol(chain()))).rejects.toThrow(/no EVM address/)
    expect(() => swapRequest({ ...input, to: tok('solana', 'SOL') })).toThrow(/Jupiter/)
    expect(fake.log.length).toBe(n)
  })

  it('the form quote from Solana', async () => {
    quote = raw('sol-base-usdc-relay')
    const v = await quoteView({ ...input, amount: 100_000_000n })
    expect(v).toMatchObject({ out: '99.706454', crossChain: true, toNetwork: 'Base', toolName: 'Relay' })
    expect(v.blocked).toBeUndefined()
  })
})

describe('signing and sending', () => {
  it('a fresh blockhash in place of LI.FI’s, signed by this wallet only, nothing else in the message changed', async () => {
    const t = readSvmTx(raw('sol-base-usdc').transactionRequest.data)!
    const key = ed25519.utils.randomSecretKey()
    const sent: string[] = []
    const r = await sendSolSwap(fakeSol({ sol: 0n, usdc: 0n, effect: {}, calls: [], tables: new Map() }), t.message, (m) => ed25519.sign(m, key), async (_rpc, wire) => void sent.push(wire))
    expect(sent).toEqual([r.wire])
    expect(r.lastValidBlockHeight).toBe(4242)
    const { signatures, message } = parseTransaction(fromB64(r.wire))
    expect(signatures).toHaveLength(1)
    expect(b58.encode(signatures[0])).toBe(r.signature)
    expect(ed25519.verify(signatures[0], message, ed25519.getPublicKey(key))).toBe(true)
    const m = decodeMessage(message)
    expect(m.recentBlockhash).toBe(b58.encode(new Uint8Array(32).fill(7)))
    expect({ ...m, recentBlockhash: '', isSigner: 0, isWritable: 0 }).toEqual({ ...t.m, recentBlockhash: '', isSigner: 0, isWritable: 0 })
    expect(message.length).toBe(t.message.length)
  })
})

describe('the arrival on the EVM side', () => {
  it('watchBridges asks LI.FI about the Solana signature until the transfer lands', async () => {
    const sig = b58.encode(new Uint8Array(64).fill(3))
    const recv = '0x' + '44'.repeat(32)
    const entries: (BridgeEntry & { patches: JournalPatch[] })[] = [{ id: 's', t: Date.now(), status: 'sent', hash: sig, bridge: { tool: 'near', fromChain: LIFI_SOLANA, toChain: 8453, toNetwork: 'Base' }, patches: [] }]
    statuses = [{ status: 'PENDING' }, { status: 'DONE', substatus: 'COMPLETED', receiving: { txHash: recv, chainId: 8453 } }]
    await watchBridges({
      open: async () => entries,
      patch: async (id, p) => {
        entries[0].patches.push(p)
        if (p.status) entries[0].status = p.status
      },
      sleep: async () => undefined
    })
    const u = new URL(fake.hits('li.quest/v1/status').at(-1)!.url)
    expect([u.searchParams.get('txHash'), u.searchParams.get('fromChain'), u.searchParams.get('toChain'), u.searchParams.get('bridge')]).toEqual([sig, String(LIFI_SOLANA), '8453', 'near'])
    expect(entries[0].patches).toEqual([{ status: 'confirmed', dest: { hash: recv, explorer: `https://basescan.org/tx/${recv}` } }])
    expect(fake.unexpected).toEqual([])
  })
})

it('SOL is LI.FI’s 1111…1111 on Solana', () => expect(LIFI_SOL).toBe('11111111111111111111111111111111'))
