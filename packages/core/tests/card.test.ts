// Card top-ups: deposit address formats per network, the saved card's checks, the one receiver LI.FI may pay besides
// the wallet (a CardRecipient made from a saved card), the route choice and the history words. No network: the
// addresses are made up from fixed bytes, the token contracts are the public ones.
import { Address } from '@ton/core'
import { describe, expect, it } from 'vitest'
import { activityText } from '../src/activity'
import { b58 } from '../src/bytes'
import { cardProblem, cardRecipient, cardRoutes, cardStatus, cardToken, cardTotals, depositChanges, depositProblem, isCardRecipient, KAST, routeFor, type Card, type Holding } from '../src/card'
import { checkSwapQuote, checkSwapSimulation, LIFI_SOLANA, parseQuote } from '../src/evm/lifi'
import { swapRequest } from '../src/evm/swapflow'
import { swapTokens } from '../src/evm/swapList'
import { tonFriendly } from '../src/ton/wallet'
import { tronAddressFromBytes } from '../src/tron/address'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const EVM_CARD = '0x' + '12'.repeat(20)
const EVM_OTHER = '0x' + '34'.repeat(20)
const ME = '0x' + '56'.repeat(20)
const SOL_CARD = b58.encode(new Uint8Array(32).fill(9))
const MY_SOL = b58.encode(new Uint8Array(32).fill(5))
const TRON_CARD = tronAddressFromBytes(Uint8Array.from([0x41, ...new Array(20).fill(0x33)]))
const TON_RAW = '0:' + 'ab'.repeat(32)
const TON_CARD = tonFriendly(Address.parseRaw(TON_RAW), false)

const card = (deposits: Card['deposits']): Card => ({ id: 'c1', provider: 'kast', name: 'My KAST', last4: '1234', deposits, added: 0 })
const tok = (chain: number | 'solana', symbol: string) => swapTokens(chain).find((t) => t.symbol === symbol)!

describe('deposit address format per network', () => {
  it('EVM: 0x and 40 hex, checksum when mixed case, never the zero address', () => {
    expect(depositProblem('base', EVM_CARD)).toBeNull()
    expect(depositProblem('ethereum', '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48')).toBeNull() // checksummed public USDC contract: the format is right
    expect(depositProblem('ethereum', '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eb48')).toMatch(/checksum does not match/)
    expect(depositProblem('arbitrum', '0x' + '0'.repeat(40))).toMatch(/zero address/)
    expect(depositProblem('polygon', '0x1234')).toMatch(/40 characters/)
    expect(depositProblem('bsc', SOL_CARD)).not.toBeNull()
  })
  it('Solana: base58 of 32 bytes', () => {
    expect(depositProblem('solana', SOL_CARD)).toBeNull()
    expect(depositProblem('solana', EVM_CARD)).not.toBeNull()
    expect(depositProblem('solana', b58.encode(new Uint8Array(31).fill(9)))).not.toBeNull()
    expect(depositProblem('solana', SOL_CARD + 'O')).not.toBeNull() // O is not base58
  })
  it('Tron: T…, checksum must hold', () => {
    expect(depositProblem('tron', TRON_CARD)).toBeNull()
    expect(depositProblem('tron', TRON_CARD.slice(0, -1) + (TRON_CARD.endsWith('a') ? 'b' : 'a'))).not.toBeNull()
    expect(depositProblem('tron', SOL_CARD)).not.toBeNull()
  })
  it('TON: friendly or raw form', () => {
    expect(depositProblem('ton', TON_CARD)).toBeNull()
    expect(depositProblem('ton', TON_RAW)).toBeNull()
    expect(depositProblem('ton', TRON_CARD)).not.toBeNull()
  })
  it('spaces and empty input are refused', () => {
    expect(depositProblem('solana', '')).toMatch(/Paste/)
    expect(depositProblem('base', EVM_CARD.slice(0, 20) + ' ' + EVM_CARD.slice(20))).toMatch(/space/)
  })
})

describe('the saved card', () => {
  it('KAST takes only what its help center lists: USDC on Base, no USDC on Tron or BNB Chain', () => {
    expect(cardProblem(card([{ net: 'base', coin: 'USDC', address: EVM_CARD }]))).toBeNull()
    expect(cardProblem(card([{ net: 'base', coin: 'USDT', address: EVM_CARD }]))).toMatch(/does not accept USDT/)
    expect(cardProblem(card([{ net: 'tron', coin: 'USDC', address: TRON_CARD }]))).toMatch(/does not accept USDC/)
    expect(cardProblem(card([{ net: 'bsc', coin: 'USDC', address: EVM_CARD }]))).toMatch(/does not accept USDC/)
    expect(KAST.minUsd).toBe(1)
  })
  it('name, last 4 digits, at least one address, one per coin and network', () => {
    expect(cardProblem({ ...card([{ net: 'solana', coin: 'USDC', address: SOL_CARD }]), name: ' ' })).toMatch(/name/)
    expect(cardProblem({ ...card([{ net: 'solana', coin: 'USDC', address: SOL_CARD }]), last4: '12a4' })).toMatch(/4 digits/)
    expect(cardProblem(card([]))).toMatch(/at least one/)
    expect(cardProblem(card([{ net: 'solana', coin: 'USDC', address: SOL_CARD }, { net: 'solana', coin: 'USDC', address: MY_SOL }]))).toMatch(/Two addresses/)
    expect(cardProblem(card([{ net: 'solana', coin: 'USDC', address: EVM_CARD }]))).toMatch(/USDC on Solana/)
  })
  it('a changed address shows as old → new; an unchanged one (EVM case aside) is no change', () => {
    const before = [{ net: 'base' as const, coin: 'USDC' as const, address: EVM_CARD }, { net: 'solana' as const, coin: 'USDC' as const, address: SOL_CARD }]
    expect(depositChanges(before, [{ ...before[0], address: EVM_CARD.toUpperCase().replace('0X', '0x') }, before[1]])).toEqual([])
    expect(depositChanges(before, [{ ...before[0], address: EVM_OTHER }])).toEqual([
      { net: 'base', coin: 'USDC', old: EVM_CARD, new: EVM_OTHER },
      { net: 'solana', coin: 'USDC', old: SOL_CARD, new: undefined }
    ])
  })
})

describe('the narrow recipient: only a saved card address replaces the wallet', () => {
  const c = card([{ net: 'base', coin: 'USDC', address: EVM_CARD }, { net: 'solana', coin: 'USDC', address: SOL_CARD }])
  const base = { from: tok(42161, 'USDC'), to: tok(8453, 'USDC'), amount: 10_000_000n, evm: ME as `0x${string}`, sol: MY_SOL, slippage: 0.005 }

  it('without a card the receiver is the wallet itself', () => {
    expect(swapRequest(base).toAddress).toBe(ME)
    expect(swapRequest({ ...base, to: tok('solana', 'USDC') }).toAddress).toBe(MY_SOL)
  })
  it("a card's saved deposit address is taken, for its own coin and network", () => {
    const r = cardRecipient(c, { net: 'base', coin: 'USDC' })
    expect(isCardRecipient(r)).toBe(true)
    expect(r.label).toBe('KAST card')
    const want = swapRequest({ ...base, card: r })
    expect(want).toMatchObject({ fromAddress: ME, toAddress: EVM_CARD, toChain: 8453 })
    // into Solana: the Solana deposit address, from the wallet's EVM address
    expect(swapRequest({ ...base, to: tok('solana', 'USDC'), card: cardRecipient(c, { net: 'solana', coin: 'USDC' }) })).toMatchObject({ fromAddress: ME, toAddress: SOL_CARD, toChain: LIFI_SOLANA })
    // from Solana into Base: the wallet's Solana address sends, the card's EVM address receives
    expect(swapRequest({ ...base, from: tok('solana', 'USDC'), card: r })).toMatchObject({ fromAddress: MY_SOL, toAddress: EVM_CARD, fromChain: LIFI_SOLANA })
  })
  it('any other address is refused, even shaped like a card receiver', () => {
    const forged = { cardId: 'c1', cardName: 'x', provider: 'KAST', net: 'base', coin: 'USDC', address: EVM_OTHER, label: 'KAST card' } as any
    expect(() => swapRequest({ ...base, card: forged })).toThrow(/Unknown recipient/)
    expect(() => swapRequest({ ...base, card: { ...cardRecipient(c, { net: 'base', coin: 'USDC' }), address: EVM_OTHER } as any })).toThrow(/Unknown recipient/)
    expect(() => swapRequest({ ...base, card: null as any })).toThrow(/Unknown recipient/)
  })
  it('a card address only for the coin and network it was saved for', () => {
    const r = cardRecipient(c, { net: 'base', coin: 'USDC' })
    expect(() => swapRequest({ ...base, to: tok(42161, 'USDC'), card: r })).toThrow(/another coin or network/)
    expect(() => swapRequest({ ...base, to: tok(8453, 'ETH'), card: r })).toThrow(/another coin or network/)
  })
  it('no receiver for a deposit the card does not have, or one it does not take', () => {
    expect(() => cardRecipient(c, { net: 'arbitrum', coin: 'USDC' })).toThrow(/has no address/)
    expect(() => cardRecipient(card([{ net: 'base', coin: 'USDT', address: EVM_CARD }]), { net: 'base', coin: 'USDT' })).toThrow(/does not accept/)
    expect(() => cardRecipient(card([{ net: 'base', coin: 'USDC', address: SOL_CARD }]), { net: 'base', coin: 'USDC' })).toThrow(/is not valid/)
  })
  it("LI.FI's answer must pay the card: a quote to the wallet (or anyone else) is blocked", () => {
    const dir = resolve(dirname(fileURLToPath(import.meta.url)), 'vectors/lifi')
    const q = parseQuote(JSON.parse(readFileSync(resolve(dir, 'quote-arb-usdc-eth.json'), 'utf8')))
    const want = { fromChain: q.fromChainId, toChain: q.toChainId, fromToken: q.fromToken.address, toToken: q.toToken.address, fromAmount: q.fromAmount, fromAddress: q.fromAddress, toAddress: q.toAddress, slippage: 0.005 }
    expect(checkSwapQuote(q, want).filter((f) => f.level === 'block')).toEqual([])
    const codes = checkSwapQuote(q, { ...want, toAddress: EVM_CARD }).map((f) => f.code)
    expect(codes).toContain('lifi-to')
    expect(codes).toContain('lifi-receiver')
  })
  it('a same-network swap to the card is not expected to land in the wallet; what leaves is still checked', () => {
    const dir = resolve(dirname(fileURLToPath(import.meta.url)), 'vectors/lifi')
    const q = parseQuote(JSON.parse(readFileSync(resolve(dir, 'quote-arb-usdc-eth.json'), 'utf8')))
    const give = { token: q.fromToken.address, delta: -q.fromAmount, decimals: q.fromToken.decimals, symbol: q.fromToken.symbol }
    expect(checkSwapSimulation(q, { changes: [give] as any }).map((f) => f.code)).toContain('lifi-sim-less')
    expect(checkSwapSimulation(q, { changes: [give] as any }, { elsewhere: true })).toEqual([])
    expect(checkSwapSimulation(q, { changes: [{ ...give, delta: -q.fromAmount * 2n }] as any }, { elsewhere: true }).map((f) => f.code)).toContain('lifi-sim-more')
  })
})

describe('route choice', () => {
  const t = (net: Parameters<typeof cardToken>[0], coin: 'USDC' | 'USDT') => cardToken(net, coin)!
  const h = (x: Partial<Holding> & Pick<Holding, 'chain' | 'id' | 'symbol' | 'decimals' | 'ui'>): Holding => ({ amount: String(BigInt(Math.round(Number(x.ui) * 10 ** Math.min(x.decimals, 8))) * 10n ** BigInt(Math.max(0, x.decimals - 8))), ...x })
  const solUsdc = h({ chain: 'solana', id: t('solana', 'USDC').id, symbol: 'USDC', decimals: 6, ui: '100', usd: 100 })
  const sol = h({ chain: 'solana', id: 'SOL', symbol: 'SOL', decimals: 9, ui: '2', usd: 300 })
  const arbUsdc = h({ chain: 'evm', chainId: 42161, id: t('arbitrum', 'USDC').id, symbol: 'USDC', decimals: 6, ui: '500', usd: 500 })
  const arbEth = h({ chain: 'evm', chainId: 42161, id: 'native', symbol: 'ETH', decimals: 18, ui: '1', usd: 3000 })
  const baseEth = h({ chain: 'evm', chainId: 8453, id: 'native', symbol: 'ETH', decimals: 18, ui: '0.5', usd: 1500 })
  const tronUsdt = h({ chain: 'tron', id: t('tron', 'USDT').id, symbol: 'USDT', decimals: 6, ui: '50', usd: 50 })
  const trx = h({ chain: 'tron', id: 'TRX', symbol: 'TRX', decimals: 6, ui: '100', usd: 30 })
  const c = card([{ net: 'solana', coin: 'USDC', address: SOL_CARD }, { net: 'base', coin: 'USDC', address: EVM_CARD }, { net: 'tron', coin: 'USDT', address: TRON_CARD }])

  it('the card coin on its network goes as a plain send of the exact amount', () => {
    const r = routeFor(c, solUsdc, 25, [solUsdc, sol])
    expect(r).toMatchObject({ kind: 'send', amount: '25', deposit: { net: 'solana' }, gas: true })
  })
  it('another coin on a deposit network: a LI.FI swap there, straight to the card', () => {
    expect(routeFor(c, baseEth, 50, [baseEth])).toMatchObject({ kind: 'swap', deposit: { net: 'base', coin: 'USDC' } })
  })
  it('a coin on another network: a bridge to the cheapest deposit network', () => {
    expect(routeFor(c, arbUsdc, 50, [arbUsdc, arbEth])).toMatchObject({ kind: 'bridge', deposit: { net: 'solana' } })
    // from Solana a bridge can only go into an EVM network
    expect(routeFor(c, sol, 50, [sol])).toMatchObject({ kind: 'bridge', deposit: { net: 'base' } })
  })
  it('SOL to a card with only a Solana address: no one-step route, and the words say why', () => {
    const r = routeFor(card([{ net: 'solana', coin: 'USDC', address: SOL_CARD }]), sol, 20, [sol])
    expect(r).toEqual({ none: expect.stringMatching(/first swap it to USDC/) })
  })
  it('Tron goes only by a plain send; TRX itself has no route', () => {
    expect(routeFor(c, tronUsdt, 20, [tronUsdt, trx])).toMatchObject({ kind: 'send', deposit: { net: 'tron' } })
    expect(routeFor(c, trx, 20, [tronUsdt, trx])).toHaveProperty('none')
  })
  it('not enough, under KAST minimum, no price', () => {
    expect(routeFor(c, solUsdc, 150, [solUsdc])).toEqual({ none: 'Not enough USDC' })
    expect(routeFor(c, solUsdc, 0.5, [solUsdc])).toEqual({ none: 'KAST credits from $1' })
    expect(routeFor(c, h({ chain: 'evm', chainId: 8453, id: '0x' + '78'.repeat(20), symbol: 'ABC', decimals: 18, ui: '5' }), 5)).toHaveProperty('none')
  })
  it('cheapest first: the plain send on Solana beats a swap and a bridge; a coin without fee money goes last', () => {
    const order = cardRoutes(c, [arbUsdc, arbEth, baseEth, sol, solUsdc], 40).map((r) => `${r.kind}:${r.from.symbol}:${r.from.chain}${r.from.chainId || ''}`)
    expect(order[0]).toBe('send:USDC:solana')
    expect(order.indexOf('swap:ETH:evm8453')).toBeLessThan(order.indexOf('bridge:USDC:evm42161'))
    const noGas = cardRoutes(c, [tronUsdt, solUsdc], 20)
    expect(noGas.map((r) => r.from.chain)).toEqual(['solana', 'tron'])
    expect(noGas[1].gas).toBe(false)
  })
})

describe('history of top-ups', () => {
  const ref = { id: 'c1', name: 'Mine', provider: 'KAST', net: 'solana' as const, coin: 'USDC' as const, usd: 10 }
  it('"in transit" until the chain confirms, then "on card"; a bridge only once LI.FI reports the receiving tx', () => {
    expect(cardStatus({ kind: 'card', t: 0, status: 'sent' }).text).toBe('in transit')
    expect(cardStatus({ kind: 'card', t: 0, status: 'confirmed' }).text).toBe('on card')
    expect(cardStatus({ kind: 'card', t: 0, status: 'confirmed', bridge: {}, dest: { hash: '0xab' } }).text).toBe('on card')
    expect(cardStatus({ kind: 'card', t: 0, status: 'sent', bridge: {} }).text).toBe('in transit')
    expect(cardStatus({ kind: 'card', t: 0, status: 'confirmed', error: 'The bridge delivered a different token', bridge: {}, dest: { hash: '0xab' } })).toEqual({ text: 'check the card', tone: 'neg' })
    expect(cardStatus({ kind: 'card', t: 0, status: 'failed' }).text).toBe('not delivered')
    expect(cardStatus({ kind: 'card', t: 0, status: 'expired' }).text).toBe('expired')
  })
  it('30-day sums: what arrived and what is on the way, this card only', () => {
    const now = 100 * 86_400_000
    const j = [
      { kind: 'card', t: now - 1000, status: 'confirmed' as const, card: ref },
      { kind: 'card', t: now - 2000, status: 'sent' as const, card: { ...ref, usd: 5 } },
      { kind: 'card', t: now - 3000, status: 'failed' as const, card: { ...ref, usd: 50 } },
      { kind: 'card', t: now - 31 * 86_400_000, status: 'confirmed' as const, card: { ...ref, usd: 70 } },
      { kind: 'card', t: now - 4000, status: 'confirmed' as const, card: { ...ref, id: 'c2', usd: 40 } },
      { kind: 'send', t: now - 5000, status: 'confirmed' as const }
    ]
    expect(cardTotals(j, 'c1', now)).toEqual({ arrived: 10, onWay: 5 })
  })
  it('the history row says "KAST card top-up" with what went to it', () => {
    expect(activityText({ kind: 'card', title: 'KAST card top-up', flow: '10 USDC to Solana', t: 0, protocol: 'Jupiter', label: 'x' })).toEqual({ title: 'KAST card top-up', flow: '10 USDC to Solana' })
  })
})
