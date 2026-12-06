// "Check address" of a card's deposit address (cardcheck.ts): the verdict words from constructed facts, the parsers
// from answers shaped like the ones Blockscout, Routescan, the nodes' eth_getLogs, TronGrid, toncenter and Solana
// gave in November 2026 (values and addresses made up from fixed bytes), and the reads themselves on a fake network:
// an explorer behind a browser check falls back to the node's logs, a node's range limit to a shorter window.
import { Address } from '@ton/core'
import { afterEach, describe, expect, it } from 'vitest'
import { b58 } from '../src/bytes'
import { cardToken, staleDeposits, staleText, type Card, type CardDeposit } from '../src/card'
import { checkDeposit, depositFacts, depositVerdict, logMoves, parseBlockscoutTransfers, parseJettonTransfers, parseTokenTx, parseTransferLogs, parseTrc20, solMoveOf, sweepsOf, type DepositFacts, type Move } from '../src/cardcheck'
import { tonFriendly } from '../src/ton/wallet'
import { tronAddressFromBytes } from '../src/tron/address'
import { installFakeNet, json, rpcRoute, RpcFail, text, type FakeNet } from './reliability/helpers/fakeNet'

const DAY = 86_400_000
const NOW = Date.UTC(2026, 10, 22, 12)
const EVM_DEP = '0x' + '12'.repeat(20)
const SWEEPER = '0x' + '34'.repeat(20)
const PAYER = '0x' + '56'.repeat(20)
const SOL_DEP = b58.encode(new Uint8Array(32).fill(9))
const TRON_DEP = tronAddressFromBytes(Uint8Array.from([0x41, ...new Array(20).fill(0x33)]))
const TRON_OTHER = tronAddressFromBytes(Uint8Array.from([0x41, ...new Array(20).fill(0x44)]))
const TON_DEP = tonFriendly(Address.parseRaw('0:' + 'ab'.repeat(32)), false)
const BASE_USDC = cardToken('base', 'USDC')!.id
const dep = (x: Partial<CardDeposit> = {}): CardDeposit => ({ net: 'base', coin: 'USDC', address: EVM_DEP, ...x })
const facts = (moves: Move[], x: Partial<DepositFacts> = {}): DepositFacts => ({ span: 'all', moves, seen: true, ...x })
const m = (daysAgo: number, dir: 'in' | 'out', amount = 10_000_000n): Move => ({ t: NOW - daysAgo * DAY, dir, amount })
const kast = { provider: 'KAST', now: NOW }

describe('the verdict', () => {
  it('a recent deposit swept onward: "The address is active…, the funds reached KAST", and always the KAST app line', () => {
    const v = depositVerdict(dep(), facts([m(3, 'out'), m(3.01, 'in'), m(20, 'out'), m(20.1, 'in')]), kast)
    expect(v.tone).toBe('pos')
    expect(v.title).toBe('The address is active: last top-up 3 days ago, the funds reached KAST')
    expect(v.lines[v.lines.length - 1]).toBe('Only the KAST app can do a full check')
    expect(v.lines.join(' ')).toMatch(/Top-ups seen: 2/)
  })
  it('no outgoing transfer seen, but less is there than the last deposit brought: swept too', () => {
    expect(depositVerdict(dep(), facts([m(5, 'in')], { balance: 0n }), kast).tone).toBe('pos')
    expect(depositVerdict(dep(), facts([m(5, 'in')], { balance: 10_000_000n }), kast).tone).toBe('warn')
  })
  it('never got a deposit: "No top-ups to this address yet"', () => {
    const v = depositVerdict(dep(), facts([], { seen: false }), kast)
    expect(v).toMatchObject({ tone: 'wait', title: 'No top-ups to this address yet' })
    expect(v.lines).toEqual(['Only the KAST app can do a full check'])
  })
  it('a short window from the node says only what it saw', () => {
    const v = depositVerdict(dep(), facts([], { span: 25 * 3_600_000 }), kast)
    expect(v.title).toBe('No top-ups seen in the last 25 h')
    expect(v.lines.join(' ')).toMatch(/Without an explorer key the wallet cannot see older/)
  })
  it('deposits that sit: "There are top-ups, but none have been collected for a while: check the address in the KAST app"', () => {
    const v = depositVerdict(dep(), facts([m(9, 'in'), m(40, 'out'), m(40.2, 'in')]), kast)
    expect(v).toMatchObject({ tone: 'warn', title: 'There are top-ups, but none have been collected for a while: check the address in the KAST app' })
  })
  it('a deposit of a few hours ago not swept yet: wait, and an earlier sweep is mentioned', () => {
    const v = depositVerdict(dep(), facts([m(0.25, 'in'), m(10, 'out'), m(10.1, 'in')]), kast)
    expect(v.tone).toBe('wait')
    expect(v.title).toBe('The top-up from 6 h ago has not been collected yet: check later')
    expect(v.lines).toContain('KAST has collected top-ups from this address before')
  })
  it('suspicious: the wallet itself, a token contract, a mint; a bad format never reaches the network', () => {
    expect(depositVerdict(dep(), facts([]), { ...kast, own: [EVM_DEP.toUpperCase().replace('0X', '0x')] })).toMatchObject({ tone: 'neg', title: 'This is your wallet address, not the card\'s' })
    expect(depositVerdict(dep({ address: BASE_USDC }), null, kast).title).toMatch(/This is a contract address/)
    expect(depositVerdict(dep({ net: 'solana', address: cardToken('solana', 'USDC')!.id }), null, kast).tone).toBe('neg')
    expect(depositVerdict(dep(), facts([], { kind: 'token' }), kast).tone).toBe('neg')
    expect(depositVerdict(dep({ address: '0x1234' }), null, kast).title).toMatch(/^The address is not valid/)
    expect(depositVerdict(dep(), null, { ...kast, error: 'no network' })).toMatchObject({ tone: 'warn', title: 'Could not check: no network. Try again later' })
  })
  it('another card names its own app', () => {
    expect(depositVerdict(dep(), facts([]), { provider: 'Bybit Card', now: NOW }).lines).toEqual(['Only the Bybit Card app can do a full check'])
  })
  it("a Gnosis Pay Safe: a contract must be there; nothing sweeps it, so what left is the card's spending", () => {
    const g = { provider: 'Gnosis Pay', now: NOW, safe: true }
    const safe = dep({ net: 'gnosis', coin: 'EURe' })
    expect(depositVerdict(safe, facts([m(1, 'out'), m(2, 'in')], { kind: 'contract', span: 35 * DAY }), g)).toMatchObject({ tone: 'pos', title: 'The Safe is in place: last top-up 2 days ago' })
    expect(depositVerdict(safe, facts([], { kind: 'contract', span: 35 * DAY }), g).title).toBe('The Safe is in place, no top-ups seen in the last 35 days')
    expect(depositVerdict(safe, facts([]), g)).toMatchObject({ tone: 'warn', title: 'There is no Safe at this address: check the address in Gnosis Pay' })
  })
  it('sweeps: the last deposit, the last sweep, and whether an earlier deposit was swept', () => {
    const s = sweepsOf({ moves: [m(1, 'in'), m(5, 'out'), m(6, 'in')] })
    expect(s).toMatchObject({ swept: false, before: true })
    expect(s.lastIn!.t).toBe(NOW - DAY)
  })
})

describe('parsing the sources', () => {
  it('Blockscout token-transfers: in and out of this address and token only', () => {
    const item = (from: string, to: string, value: string, token = BASE_USDC) => ({ timestamp: '2026-11-20T10:00:00.000000Z', from: { hash: from }, to: { hash: to }, total: { decimals: '6', value }, token: { address_hash: token }, transaction_hash: '0x' + 'ab'.repeat(32) })
    const l = parseBlockscoutTransfers({ items: [item(PAYER, EVM_DEP, '5000000'), item(EVM_DEP.toLowerCase(), SWEEPER, '5000000'), item(PAYER, EVM_DEP, '1', '0x' + '78'.repeat(20))], next_page_params: null }, EVM_DEP, BASE_USDC)
    expect(l.map((x) => [x.dir, x.amount])).toEqual([['in', 5_000_000n], ['out', 5_000_000n]])
    expect(l[0].t).toBe(Date.UTC(2026, 10, 20, 10))
    expect(() => parseBlockscoutTransfers('<html>Just a moment...</html>', EVM_DEP, BASE_USDC)).toThrow()
  })
  it('Routescan tokentx (seconds), and «no transactions» as an empty list', () => {
    const r = { status: '1', message: 'OK', result: [{ timeStamp: '1795343243', from: PAYER, to: EVM_DEP.toLowerCase(), value: '7000000', contractAddress: BASE_USDC.toLowerCase(), hash: '0x01' }] }
    expect(parseTokenTx(r, EVM_DEP, BASE_USDC)).toEqual([{ t: 1795343243000, dir: 'in', amount: 7_000_000n, hash: '0x01' }])
    expect(parseTokenTx({ status: '0', message: 'No transactions found', result: [] }, EVM_DEP, BASE_USDC)).toEqual([])
  })
  it('eth_getLogs: Transfer topics of this address and token, each with its time', () => {
    const topic = (a: string) => '0x' + '0'.repeat(24) + a.slice(2).toLowerCase()
    const log = (from: string, to: string, ts?: number) => ({ address: BASE_USDC.toLowerCase(), topics: ['0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef', topic(from), topic(to)], data: '0x' + (3_000_000).toString(16).padStart(64, '0'), blockNumber: '0x64', transactionHash: '0x02', ...(ts ? { blockTimestamp: '0x' + ts.toString(16) } : {}) })
    const l = parseTransferLogs([log(PAYER, EVM_DEP, 1_795_000_000), log(EVM_DEP, SWEEPER)], EVM_DEP, BASE_USDC, (n, x) => (x.blockTimestamp ? parseInt(x.blockTimestamp, 16) * 1000 : n * 1000))
    expect(l).toEqual([{ t: 1_795_000_000_000, dir: 'in', amount: 3_000_000n, hash: '0x02' }, { t: 100_000, dir: 'out', amount: 3_000_000n, hash: '0x02' }])
  })
  it('TronGrid trc20 history', () => {
    const usdt = cardToken('tron', 'USDT')!.id
    const j = { data: [{ transaction_id: 'aa', token_info: { address: usdt, decimals: 6 }, block_timestamp: 1795337190000, from: TRON_OTHER, to: TRON_DEP, type: 'Transfer', value: '34000000' }, { transaction_id: 'bb', token_info: { address: usdt }, block_timestamp: 1795337290000, from: TRON_DEP, to: TRON_OTHER, type: 'Transfer', value: '34000000' }], meta: {} }
    expect(parseTrc20(j, TRON_DEP, usdt).map((x) => x.dir)).toEqual(['out', 'in'])
  })
  it('toncenter jetton transfers: owners in raw form, aborted ones skipped', () => {
    const master = cardToken('ton', 'USDT')!.id
    const raw = (a: string) => Address.parse(a).toRawString().toUpperCase()
    const other = '0:' + 'CD'.repeat(32)
    const j = { jetton_transfers: [{ source: other, destination: raw(TON_DEP), amount: '1500000', jetton_master: raw(master), transaction_now: 1795343323, transaction_aborted: false, transaction_hash: 'h1' }, { source: raw(TON_DEP), destination: other, amount: '1500000', jetton_master: raw(master), transaction_now: 1795343400, transaction_aborted: true }] }
    expect(parseJettonTransfers(j, TON_DEP, master)).toEqual([{ t: 1795343323000, dir: 'in', amount: 1_500_000n, hash: 'h1' }])
  })
  it("Solana: the change of the owner's balance of the mint in a transaction", () => {
    const mint = cardToken('solana', 'USDC')!.id
    const bal = (owner: string, amount: string) => ({ accountIndex: 1, mint, owner, uiTokenAmount: { amount, decimals: 6 } })
    const tx = { blockTime: 1795343000, meta: { err: null, preTokenBalances: [bal(SOL_DEP, '0')], postTokenBalances: [bal(SOL_DEP, '20000000')] } }
    expect(solMoveOf(tx, SOL_DEP, mint, 'sig')).toEqual({ t: 1795343000000, dir: 'in', amount: 20_000_000n, hash: 'sig' })
    expect(solMoveOf({ ...tx, meta: { ...tx.meta, err: { x: 1 } } }, SOL_DEP, mint)).toBeNull()
  })
})

describe('reading the network (fake)', () => {
  let fake: FakeNet | undefined
  afterEach(() => fake?.restore())
  const head = 1_000_000
  const block = (n: number) => ({ number: '0x' + n.toString(16), timestamp: '0x' + Math.floor((NOW - (head - n) * 2000) / 1000).toString(16) })
  const evm = (o: { maxRange?: number; logs?: (p: any) => any[] } = {}) =>
    rpcRoute({
      eth_chainId: () => '0x2105',
      eth_blockNumber: () => '0x' + head.toString(16),
      eth_getBlockByNumber: ([n]) => block(parseInt(n, 16)),
      eth_getCode: () => '0x',
      eth_getTransactionCount: () => '0x0',
      eth_call: () => '0x' + '0'.repeat(64),
      eth_getLogs: ([p]) => {
        if (o.maxRange && parseInt(p.toBlock, 16) - parseInt(p.fromBlock, 16) > o.maxRange) return new RpcFail(-32701, `exceed maximum block range: ${o.maxRange}`)
        return o.logs ? o.logs(p) : []
      }
    })

  it('Base: Blockscout behind a browser check, so the node logs of the last 45k blocks; a sweep found there', async () => {
    const topic = (a: string) => '0x' + '0'.repeat(24) + a.slice(2).toLowerCase()
    const log = (from: string, to: string, n: number) => ({ address: BASE_USDC.toLowerCase(), topics: ['0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef', topic(from), topic(to)], data: '0x' + (5_000_000).toString(16).padStart(64, '0'), blockNumber: '0x' + n.toString(16), transactionHash: '0x' + n.toString(16) })
    fake = installFakeNet((r) => {
      if (r.url.includes('blockscout.com')) return text('<html>Just a moment...</html>', 403, 'text/html')
      if (r.url.includes('base')) return evm({ logs: (p) => (p.topics[2] ? [log(PAYER, EVM_DEP, head - 3000)] : [log(EVM_DEP, SWEEPER, head - 2900)]) })(r)
      return undefined
    })
    const v = await checkDeposit(dep(), { sol: (async () => null) as any, tron: { testnet: false }, ton: { testnet: false } }, kast)
    expect(v.facts).toMatchObject({ span: 45_000 * 2000, kind: undefined })
    expect(v.tone).toBe('pos')
    expect(v.lines).toContain('Checked the history for the last 25 h')
    expect(fake.unexpected).toEqual([])
  })
  it("a node's range limit: the next, shorter window", async () => {
    fake = installFakeNet((r) => (r.url.includes('polygon') ? evm({ maxRange: 10_000 })(r) : undefined))
    const r = await logMoves(137, cardToken('polygon', 'USDC')!.id, EVM_DEP)
    expect(r.span).toBe(9000 * 2000)
    expect(fake.hits('polygon', 'eth_getLogs').length).toBe(4) // two refused at 45k, two at 9k
  })
  it('Tron: balance, then the paced TronGrid history', async () => {
    const usdt = cardToken('tron', 'USDT')!.id
    fake = installFakeNet((r) => {
      if (r.url.endsWith('/wallet/getaccount')) return json({ address: TRON_DEP, balance: 1_000_000 })
      if (r.url.endsWith('/wallet/triggerconstantcontract')) return json({ result: { result: true }, constant_result: ['0'.repeat(64)] })
      if (r.url.includes('/v1/accounts/')) return json({ data: [{ transaction_id: 'b', token_info: { address: usdt }, block_timestamp: NOW - 2 * DAY + 60_000, from: TRON_DEP, to: TRON_OTHER, type: 'Transfer', value: '9000000' }, { transaction_id: 'a', token_info: { address: usdt }, block_timestamp: NOW - 2 * DAY, from: TRON_OTHER, to: TRON_DEP, type: 'Transfer', value: '9000000' }], meta: {} })
      return undefined
    })
    const f = await depositFacts(dep({ net: 'tron', coin: 'USDT', address: TRON_DEP }), { sol: (async () => null) as any, tron: { testnet: false }, ton: { testnet: false } })
    expect(f).toMatchObject({ span: 'all', balance: 0n })
    expect(depositVerdict(dep({ net: 'tron', coin: 'USDT', address: TRON_DEP }), f, kast).title).toBe('The address is active: last top-up 2 days ago, the funds reached KAST')
    expect(fake.hits('/v1/accounts/')[0].url).toContain(`contract_address=${usdt}`)
  })
  it('Solana: the token account of the deposit address, its last transactions', async () => {
    const mint = cardToken('solana', 'USDC')!.id
    const bal = (amount: string) => ({ accountIndex: 1, mint, owner: SOL_DEP, uiTokenAmount: { amount, decimals: 6 } })
    const txs: Record<string, any> = {
      s2: { blockTime: (NOW - DAY) / 1000, meta: { err: null, preTokenBalances: [bal('20000000')], postTokenBalances: [bal('0')] } },
      s1: { blockTime: (NOW - DAY - 600_000) / 1000, meta: { err: null, preTokenBalances: [], postTokenBalances: [bal('20000000')] } }
    }
    const calls: string[] = []
    const sol = (async (method: string, params: any[]) => {
      calls.push(method)
      if (method === 'getAccountInfo') return { value: { executable: false, owner: '11111111111111111111111111111111', data: ['', 'base64'] } }
      if (method === 'getTokenAccountBalance') return { value: { amount: '0' } }
      if (method === 'getSignaturesForAddress') return [{ signature: 's2', blockTime: txs.s2.blockTime }, { signature: 's1', blockTime: txs.s1.blockTime }]
      if (method === 'getTransaction') return txs[params[0]]
      throw new Error(method)
    }) as any
    const v = await checkDeposit(dep({ net: 'solana', address: SOL_DEP }), { sol, tron: { testnet: false }, ton: { testnet: false } }, kast)
    expect(v.title).toBe('The address is active: last top-up 1 day ago, the funds reached KAST')
    expect(calls.filter((c) => c === 'getTransaction')).toHaveLength(2)
  })
})

describe('the 30-day reminder', () => {
  const card = (deposits: CardDeposit[], added = NOW - 60 * DAY): Card => ({ id: 'c', provider: 'kast', name: 'K', deposits, added })
  it('an address saved 41 days ago, never checked: "Address saved 41 days ago: check it"', () => {
    const s = staleDeposits(card([dep({ saved: NOW - 41 * DAY })]), NOW)
    expect(s.map(staleText)).toEqual(['Address saved 41 days ago: check it'])
  })
  it('a good check resets it; a bad one does not; an old card without dates counts from when it was added', () => {
    expect(staleDeposits(card([dep({ saved: NOW - 41 * DAY, check: { at: NOW - 2 * DAY, tone: 'pos', title: '' } })]), NOW)).toEqual([])
    expect(staleDeposits(card([dep({ saved: NOW - 41 * DAY, check: { at: NOW - 2 * DAY, tone: 'warn', title: '' } })]), NOW)).toHaveLength(1)
    expect(staleDeposits(card([dep({ saved: NOW - 90 * DAY, check: { at: NOW - 35 * DAY, tone: 'pos', title: '' } })]), NOW).map(staleText)).toEqual(['Address checked 35 days ago: check it'])
    expect(staleDeposits(card([dep()]), NOW)[0].days).toBe(60)
    expect(staleDeposits(card([dep()], NOW - 5 * DAY), NOW)).toEqual([])
  })
})
