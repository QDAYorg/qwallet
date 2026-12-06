// The swap's "You get" search on an EVM network: "Octra" and "OCT" find wOCT (LI.FI lists it as "Wrapped OCT",
// the explorer as "Octra") and not the unpriced fakes next to it; a pasted contract address loads the token from
// LI.FI, or from the chain with "No route"; a token LI.FI flags is a likely fake and cannot be picked; LI.FI's
// refusal of an unknown token reads "No route for this token". Recorded answers, fake network.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { client } from '../src/index'
import { lifiQuote, NO_ROUTE_TOKEN } from '../src/evm/lifi'
import { FLAGGED_TOKEN, parseExplorerSearch, searchSwapTokens } from '../src/evm/swapSearch'
import { isEvmAddress, matchesToken } from '../src/evm/swapTokens'
import { installFakeNet, json, rpcRoute, RpcFail, type FakeNet } from './reliability/helpers/fakeNet'

const WOCT = '0x4647e1fE715c9e23959022C2416C71867F5a6E80'
/** fake "OCT · Octra" contracts from the same search (LI.FI flags the first; neither has a market price) */
const FAKE_OCT = '0xfEdD077a3DA58EE3FEcbec1FCFd5b170A66A3614'
const FAKE_OCT2 = '0x75C9BA37c7C953705beabfa49666144B9E31ff2e'
/** made-up tokens of the fake node: one LI.FI does not know, one that is not a token */
const UNLISTED = '0x2222222222222222222222222222222222222222'
const NOT_TOKEN = '0x3333333333333333333333333333333333333333'
const RPC = 'http://evm.swap-search.fake/'

/** eth.blockscout.com/api/v2/search?q=octra, November 2026: its first token items (the ENS row's address is made up) */
const SEARCH_OCTRA = {
  items: [
    { address_hash: '0x4444444444444444444444444444444444444444', type: 'ens_domain', name: null, certified: false, reputation: 'ok' },
    { address_hash: WOCT, certified: false, circulating_market_cap: '7766054', exchange_rate: '0.01242166', icon_url: 'https://assets.coingecko.com/coins/images/71026/small/octra.png?1765330700', is_smart_contract_address: true, is_smart_contract_verified: true, is_verified_via_admin_panel: true, name: 'Octra', priority: 2, reputation: 'ok', symbol: 'OCT', token_type: 'ERC-20', total_supply: '210621514388318', type: 'token' },
    { address_hash: FAKE_OCT2, certified: false, circulating_market_cap: null, exchange_rate: null, icon_url: null, is_smart_contract_address: true, is_smart_contract_verified: true, name: 'Octra', priority: 0, reputation: 'ok', symbol: 'OCT', token_type: 'ERC-20', type: 'token' },
    { address_hash: FAKE_OCT, certified: false, circulating_market_cap: null, exchange_rate: null, icon_url: null, is_smart_contract_address: true, is_smart_contract_verified: true, name: 'Octra', priority: 0, reputation: 'ok', symbol: 'OCT', token_type: 'ERC-20', type: 'token' }
  ],
  next_page_params: null
}
/** li.quest/v1/token answers, November 2026 */
const LIFI: Record<string, unknown> = {
  [WOCT.toLowerCase()]: { address: WOCT, chainId: 1, symbol: 'wOCT', decimals: 6, name: 'Wrapped OCT', priceUSD: '0.01254804454', marketCapUSD: 7845071.7, tags: [], verificationStatus: 'verified', verificationStatusBreakdown: [{ provider: 'hypernative', result: 'verified', providerResult: 'accept' }] },
  woct: { address: WOCT, chainId: 1, symbol: 'wOCT', decimals: 6, name: 'Wrapped OCT', priceUSD: '0.01254804454', verificationStatus: 'verified' },
  [FAKE_OCT.toLowerCase()]: { address: FAKE_OCT, chainId: 1, symbol: 'OCT', decimals: 18, name: 'Octra', priceUSD: '0.0734288654', coinKey: 'OCT', verificationStatus: 'flagged', verificationStatusBreakdown: [{ provider: 'hypernative', result: 'flagged', providerResult: 'deny' }] }
}
const word = (n: bigint) => n.toString(16).padStart(64, '0')
const abiString = (s: string) => '0x' + word(32n) + word(BigInt(s.length)) + Buffer.from(s).toString('hex').padEnd(64, '0')

let fake: FakeNet
let explorer: 'up' | 'down' = 'up'
beforeAll(() => {
  fake = installFakeNet((r) => {
    const u = new URL(r.url)
    if (r.url.startsWith('https://eth.blockscout.com/api/v2/search')) {
      if (explorer === 'down') return json({ message: 'down' }, 503)
      return json(/octra|^oct$/i.test(u.searchParams.get('q') || '') ? SEARCH_OCTRA : { items: [], next_page_params: null })
    }
    if (r.url.startsWith('https://li.quest/v1/token?')) {
      const t = LIFI[String(u.searchParams.get('token')).toLowerCase()]
      return t ? json(t) : json({ message: `Could not find token '${u.searchParams.get('token')}' on chain '1'`, code: 1003 }, 404)
    }
    if (r.url.startsWith('https://li.quest/v1/quote?')) return json({ message: `Token 1-${u.searchParams.get('toToken')!.toLowerCase()} is invalid or in deny list.`, code: 1011 }, 400)
    if (r.url !== RPC) return undefined
    return rpcRoute({
      eth_chainId: () => '0x1',
      eth_getCode: ([a]) => (String(a).toLowerCase() === UNLISTED || String(a).toLowerCase() === NOT_TOKEN ? '0x6080' : '0x'),
      eth_call: ([c]) => {
        const to = String(c?.to).toLowerCase()
        const sel = String(c?.data || c?.input || '').slice(0, 10)
        if (to === UNLISTED && sel === '0x313ce567') return '0x' + word(9n)
        if (to === UNLISTED && sel === '0x95d89b41') return abiString('NEWT')
        if (to === UNLISTED && sel === '0x06fdde03') return abiString('New Token')
        return new RpcFail(3, 'execution reverted')
      }
    })(r)
  })
  client(1, [RPC])
})
afterAll(() => fake.restore())

describe('swap search on an EVM network', () => {
  it('the explorer answer: priced ERC-20 tokens only, most valuable first', () => {
    const hits = parseExplorerSearch(SEARCH_OCTRA)
    expect(hits.map((h) => h.address)).toEqual([WOCT])
    expect(hits[0]).toMatchObject({ symbol: 'OCT', name: 'Octra', cap: 7766054 })
    expect(parseExplorerSearch({ items: [{ ...SEARCH_OCTRA.items[1], reputation: 'scam' }] })).toEqual([])
    expect(parseExplorerSearch(null)).toEqual([])
  })

  it('"Octra" and "OCT" find wOCT, named both ways, and none of the fakes', async () => {
    for (const q of ['Octra', 'OCT', 'octra ']) {
      const r = await searchSwapTokens(1, q)
      expect(r, q).toEqual([{ chain: 'evm', chainId: 1, id: WOCT, symbol: 'wOCT', decimals: 6, name: 'Wrapped OCT (Octra)', icon: 'https://assets.coingecko.com/coins/images/71026/small/octra.png?1765330700', blocked: undefined }])
    }
    // the fakes were never even looked up
    expect(fake.hits(FAKE_OCT2)).toEqual([])
  })

  it('"wOCT" by LI.FI\'s ticker; with the explorer down, LI.FI alone', async () => {
    expect((await searchSwapTokens(1, 'wOCT')).map((h) => h.id)).toEqual([WOCT])
    explorer = 'down'
    expect((await searchSwapTokens(1, 'wOCT')).map((h) => h.id)).toEqual([WOCT])
    expect(await searchSwapTokens(1, 'Octra')).toEqual([])
    explorer = 'up'
  })

  it('a pasted address: LI.FI\'s token; else read from the chain with "No route"; not a token: nothing', async () => {
    expect(await searchSwapTokens(1, ` ${WOCT} `)).toMatchObject([{ id: WOCT, symbol: 'wOCT', decimals: 6, blocked: undefined }])
    expect(await searchSwapTokens(1, UNLISTED)).toEqual([{ chain: 'evm', chainId: 1, id: UNLISTED, symbol: 'NEWT', decimals: 9, name: 'New Token', icon: undefined, blocked: NO_ROUTE_TOKEN }])
    expect(await searchSwapTokens(1, NOT_TOKEN)).toEqual([])
    expect(await searchSwapTokens(1, '0x1234')).toEqual([])
  })

  it('a token LI.FI flags is a likely fake: listed with the reason, never pickable', async () => {
    const r = await searchSwapTokens(1, FAKE_OCT)
    expect(r).toMatchObject([{ id: FAKE_OCT, symbol: 'OCT', blocked: FLAGGED_TOKEN }])
  })

  it('a quote for a token LI.FI does not know says "No route for this token"', async () => {
    const w = { fromChain: 1, toChain: 1, fromToken: '0x0000000000000000000000000000000000000000', toToken: UNLISTED, fromAmount: 10n ** 16n, fromAddress: '0x9999999999999999999999999999999999999999', toAddress: '0x9999999999999999999999999999999999999999', slippage: 0.005 }
    await expect(lifiQuote(w)).rejects.toThrow(/^No route for this token/)
  })

  it('the local match: ticker from its start, name anywhere (3+ letters), exact address', () => {
    const t = { symbol: 'OCT', name: 'Octra', id: WOCT }
    expect(matchesToken(t, 'oc')).toBe(true)
    expect(matchesToken(t, 'ctra')).toBe(true)
    expect(matchesToken(t, 'ct')).toBe(false)
    expect(matchesToken(t, WOCT.toLowerCase())).toBe(true)
    expect(matchesToken(t, ' ')).toBe(false)
    expect(isEvmAddress(` ${WOCT} `)).toBe(true)
    expect(isEvmAddress('0x1234')).toBe(false)
  })
})
