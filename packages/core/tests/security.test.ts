// Security and tokens: the phishing list (hashing, parent domains, listed paths, allowlist, MetaMask's fuzzy rule,
// storage in parts), name resolution parsers (.eth, .sol, .ton), the spam heuristic, explorer token lists and the
// approvals manager (log decoding, live values through a fake node, revoke transactions). No real network.
import '../src/ton/buffer'
import { Address } from '@ton/core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  allowanceText,
  buildPhishList,
  checkPhishing,
  cleanEntry,
  client,
  deserializePhishList,
  ensNormalize,
  evmHoldings,
  hash53,
  isSpamToken,
  knownTokens,
  levenshtein,
  nameKind,
  nameMismatch,
  parseApprovalLogs,
  parseBlockscoutBalances,
  parseMetaMask,
  parsePhantomYaml,
  parseRoutescanHoldings,
  parseSnsProxy,
  parseTonDns,
  phishingMessage,
  PhishingGuard,
  readApprovals,
  readPhishList,
  revokeTx,
  savePhishList,
  scamText,
  scanApprovals,
  serializePhishList,
  snsNameAccount,
  snsOwner,
  spenderLabel,
  TOPIC_APPROVAL,
  TOPIC_APPROVAL_FOR_ALL,
  ownerTopic,
  b58,
  setCustomTokens,
  type TextStore
} from '../src/index'
import { installFakeNet, json, rpcRoute, RpcFail, type FakeNet } from './reliability/helpers/fakeNet'
import { ABANDON, keysOf } from './reliability/helpers/phrases'

/* ---------------- phishing ---------------- */
const CONFIG = {
  version: 2,
  tolerance: 1,
  fuzzylist: ['metamask.io', 'opensea.io', 'etherscan.io'],
  whitelist: ['metamask.io', 'opensea.io', 'etherscan.io', 'opensea.com', 'metamask.com'],
  blacklist: ['evil-uniswap.app', 'airdrop.claims.xyz', 'sites.google.com/view/moonpay-secure', 'Mixed.CASE.io', '', 42]
}
const list = buildPhishList({ ...parseMetaMask(CONFIG), blocklist: [...parseMetaMask(CONFIG).blocklist, ...parsePhantomYaml('---\n  - url: phantom-app.online\n  - url: "*.drainer.top"\n    versionTag: "0.13.0"\n')] })

describe('phishing list: hashed hosts, parent domains, paths, allowlist and the fuzzy rule', () => {
  it('parses MetaMask config v2 and Phantom yaml; junk entries are dropped, entries lowercased', () => {
    const p = parseMetaMask(CONFIG)
    expect(p.blocklist).toEqual(['evil-uniswap.app', 'airdrop.claims.xyz', 'sites.google.com/view/moonpay-secure', 'mixed.case.io'])
    expect(p.tolerance).toBe(1)
    expect(parsePhantomYaml('---\n  - url: a.com\n  - url: "*.b.top"\n    versionTag: "1"\nnot: x\n')).toEqual(['a.com', 'b.top'])
    expect(cleanEntry('https://www.Site.com/')).toBe('site.com')
    expect(cleanEntry('bad host!')).toBeNull()
    expect(list.count).toBe(6)
  })

  it('a listed host and any of its subdomains are blocked, in any form (origin, URL, host, port, case)', () => {
    for (const u of ['https://evil-uniswap.app', 'https://app.evil-uniswap.app/swap?x=1', 'EVIL-UNISWAP.APP', 'https://evil-uniswap.app:8443', 'https://www.evil-uniswap.app', 'https://x.drainer.top', 'https://mixed.case.io'])
      expect(checkPhishing(list, u), u).toMatchObject({ listed: true, kind: 'blocklist' })
    // a parent of a listed host, or a host that only ends with the same letters, is not
    for (const u of ['https://claims.xyz', 'https://notevil-uniswap.app', 'https://uniswap.app', 'https://app.uniswap.org']) expect(checkPhishing(list, u).listed, u).toBe(false)
  })

  it('a listed page on a shared host is blocked by its path; the host itself and other pages are not', () => {
    expect(checkPhishing(list, 'https://sites.google.com/view/moonpay-secure').listed).toBe(true)
    expect(checkPhishing(list, 'https://sites.google.com/view/moonpay-secure/home').listed).toBe(true)
    expect(checkPhishing(list, 'https://sites.google.com/view/moonpay-secured').listed).toBe(false)
    expect(checkPhishing(list, 'https://sites.google.com/').listed).toBe(false)
    // origin only (an extension request): no path, not blocked by a path entry
    expect(checkPhishing(list, 'https://sites.google.com').listed).toBe(false)
  })

  it('fuzzy: one edit away from a protected name is phishing (MetaMask compares without the TLD, www stripped)', () => {
    expect(levenshtein('metamask', 'metamusk')).toBe(1)
    expect(levenshtein('kitten', 'sitting')).toBe(3)
    for (const u of ['https://metamasks.io', 'https://metamusk.io', 'https://www.opemsea.io', 'https://metamask.co', 'https://etherscan.com.ru'.replace('.com.ru', '.net')])
      expect(checkPhishing(list, u), u).toMatchObject({ listed: true, kind: 'fuzzy' })
    expect(checkPhishing(list, 'https://metamusk.io').like).toBe('metamask.io')
    // allowlisted names and their subdomains pass, and so do names further away or with more labels
    for (const u of ['https://metamask.io', 'https://portfolio.metamask.io', 'https://opensea.com', 'https://metamask.com', 'https://docs.metamusk.io', 'https://app.uniswap.org']) expect(checkPhishing(list, u).listed, u).toBe(false)
  })

  it('local hosts, bare words and no list at all are never blocked', () => {
    for (const u of ['http://localhost:3000', 'http://127.0.0.1:5173', 'intranet']) expect(checkPhishing(list, u).listed).toBe(false)
    expect(checkPhishing(null, 'https://evil-uniswap.app').listed).toBe(false)
  })

  it('the warning is in words and names the host and, for a look-alike, the real site', () => {
    expect(phishingMessage(checkPhishing(list, 'https://evil-uniswap.app'))).toMatch(/evil-uniswap\.app is on the phishing lists/)
    expect(phishingMessage(checkPhishing(list, 'https://metamusk.io'))).toMatch(/imitates metamask\.io/)
  })

  it('hashes are 53-bit integers, sorted without duplicates; 120k hosts take under 1 MB', () => {
    expect(hash53('a')).not.toBe(hash53('b'))
    expect(hash53('evil.com')).toBe(hash53('evil.com'))
    expect(Number.isSafeInteger(hash53('evil.com'))).toBe(true)
    const big = buildPhishList({ blocklist: Array.from({ length: 120_000 }, (_, i) => `site${i}.top`).concat(['site1.top']) })
    expect(big.hashes.length).toBe(120_000)
    expect(big.hashes.byteLength).toBeLessThan(1_000_000)
    for (let i = 1; i < big.hashes.length; i++) if (!(big.hashes[i - 1] < big.hashes[i])) throw new Error('not sorted at ' + i)
    expect(checkPhishing(big, 'https://www.site119999.top/x').listed).toBe(true)
    expect(checkPhishing(big, 'https://site120000.top').listed).toBe(false)
  })

  it('storage: written in parts (Android reads at most ~2 MB per value), read back identical; a missing part reads as nothing', async () => {
    const big = buildPhishList({ blocklist: Array.from({ length: 60_000 }, (_, i) => `d${i}.xyz`), allowlist: ['ok.io'], fuzzylist: ['opensea.io'], tolerance: 1 }, 1234)
    const mem = new Map<string, string>()
    const store: TextStore = { get: async (k) => mem.get(k) ?? null, set: async (k, v) => void mem.set(k, v) }
    await savePhishList(store, big)
    expect([...mem.values()].every((v) => v.length <= 400_000)).toBe(true)
    expect(mem.size).toBeGreaterThan(2)
    const back = await readPhishList(store)
    expect(back?.at).toBe(1234)
    expect(Array.from(back!.hashes)).toEqual(Array.from(big.hashes))
    expect(checkPhishing(back, 'https://d59999.xyz').listed).toBe(true)
    mem.delete('qwallet.phishing.1')
    expect(await readPhishList(store)).toBeNull()
    const { meta, parts } = serializePhishList(big)
    expect(deserializePhishList(meta, parts.slice(1))).toBeNull()
    expect(deserializePhishList('{bad', parts)).toBeNull()
  })

  it('PhishingGuard: loads the stored list at once, fetches a fresh one when it is a day old, checks synchronously', async () => {
    const mem = new Map<string, string>()
    const store: TextStore = { get: async (k) => mem.get(k) ?? null, set: async (k, v) => void mem.set(k, v) }
    const many = Array.from({ length: 1500 }, (_, i) => `p${i}.top`)
    let fetched = 0
    const fetcher = (async (url: string) => {
      fetched++
      if (url.includes('MetaMask')) return new Response(JSON.stringify({ ...CONFIG, blacklist: [...many, 'fresh-drainer.top'] }))
      return new Response('---\n  - url: phantom-only.app\n')
    }) as unknown as typeof fetch
    await savePhishList(store, buildPhishList({ blocklist: ['old-drainer.top'] }, Date.now() - 2 * 86_400_000))
    const g = new PhishingGuard(store, fetcher)
    expect(g.check('https://old-drainer.top').listed).toBe(false) // not loaded yet
    await g.ready()
    expect(g.check('https://old-drainer.top').listed).toBe(true)
    await g.refresh()
    expect(fetched).toBe(2)
    expect(g.check('https://fresh-drainer.top').listed).toBe(true)
    expect(g.check('https://phantom-only.app').listed).toBe(true)
    expect(g.check('https://old-drainer.top').listed).toBe(false)
    expect((await readPhishList(store))!.count).toBe(1502)
  })

  it('a source that answers with an almost empty list is refused (the old list stays)', async () => {
    const store: TextStore = { get: async () => null, set: async () => undefined }
    const g = new PhishingGuard(store, (async () => new Response(JSON.stringify({ blacklist: ['a.com'] }))) as unknown as typeof fetch)
    g.list = buildPhishList({ blocklist: ['kept.top'] })
    await g.refresh()
    expect(g.check('https://kept.top').listed).toBe(true)
  })
})

/* ---------------- names ---------------- */
describe('send by name: which service, and the parsers', () => {
  it('nameKind: .eth (with subdomains, unicode), .sol (one subdomain), .ton; addresses and junk are not names', () => {
    expect(nameKind('vitalik.eth')).toBe('eth')
    expect(nameKind(' Nick.ETH ')).toBe('eth')
    expect(nameKind('pay.vitalik.eth')).toBe('eth')
    expect(nameKind('toly.sol')).toBe('sol')
    expect(nameKind('dex.bonfida.sol')).toBe('sol')
    expect(nameKind('a.b.c.sol')).toBeNull()
    expect(nameKind('foundation.ton')).toBe('ton')
    for (const x of ['0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045', 'https://x.eth', 'my name.eth', '.eth', 'x.com', 'EQB43-VCmf17O7YMd51fAv', '']) expect(nameKind(x), x).toBeNull()
  })

  it('ENS names are normalised (ENSIP-15); confusable mixtures are refused instead of resolved', () => {
    expect(ensNormalize('Vitalik.ETH')).toBe('vitalik.eth')
    expect(() => ensNormalize('аpple.eth')).toThrow(/Invalid ENS name/) // Cyrillic а + Latin
    expect(() => ensNormalize('vita‍lik.eth')).toThrow(/Invalid ENS name/)
  })

  it('a name of another network says which coins it is for', () => {
    expect(nameMismatch('toly.sol', 'evm')).toMatch(/Solana/)
    expect(nameMismatch('vitalik.eth', 'evm')).toBeNull()
    expect(nameMismatch('foundation.ton', 'solana')).toMatch(/TON/)
    expect(nameMismatch('0xabc', 'solana')).toBeNull()
  })

  it('SNS: the name account of toly.sol and bonfida.sol (checked against mainnet), subdomains under the parent', () => {
    expect(snsNameAccount('toly.sol')).toBe('FX1APjKbFu6M8GKb3dGXcZLXjxX4fGaYwvHqb5Vaee8q')
    expect(snsNameAccount('TOLY.sol')).toBe('FX1APjKbFu6M8GKb3dGXcZLXjxX4fGaYwvHqb5Vaee8q')
    expect(snsNameAccount('bonfida.sol')).toBe('Crf8hzfthWGbGbLTVCiqRqV5MVnbpHB1L9KQMd6gsinb')
    expect(snsNameAccount('dex.bonfida.sol')).not.toBe(snsNameAccount('bonfida.sol'))
    expect(() => snsNameAccount('a.b.c.sol')).toThrow()
  })

  it('SNS: the owner is bytes 32..64 of the header; the proxy answer is checked to be a 32-byte address', () => {
    const owner = b58.decode('86xCnPeV69n6t3DnyGvkKobf9FdN2H9oiVDdaMpo2MMY')
    const data = new Uint8Array(96 + 10)
    data.set(owner, 32)
    expect(snsOwner(data)).toBe('86xCnPeV69n6t3DnyGvkKobf9FdN2H9oiVDdaMpo2MMY')
    expect(() => snsOwner(new Uint8Array(40))).toThrow()
    expect(parseSnsProxy({ s: 'ok', result: '86xCnPeV69n6t3DnyGvkKobf9FdN2H9oiVDdaMpo2MMY' })).toBe('86xCnPeV69n6t3DnyGvkKobf9FdN2H9oiVDdaMpo2MMY')
    for (const bad of [{ s: 'error', result: 'Domain not found' }, { s: 'ok', result: 'not an address' }, { s: 'ok', result: '1111' }, null, 'x']) expect(parseSnsProxy(bad)).toBeNull()
  })

  it('TON DNS: the wallet record of exactly this domain, as a non-bounceable UQ… address', () => {
    const raw = '0:83DFD552E63729B472FCBCC8C45EBCC6691702558B68EC7527E1BA403A0F31A8'
    const j = { records: [{ domain: 'other.ton', dns_wallet: '0:' + '1'.repeat(64) }, { domain: 'foundation.ton', dns_wallet: raw, nft_item_owner: '0:' + '9'.repeat(64) }] }
    const a = parseTonDns(j, 'foundation.ton', false)!
    expect(a).toBe(Address.parseRaw(raw).toString({ urlSafe: true, bounceable: false }))
    expect(a.startsWith('UQ')).toBe(true)
    expect(parseTonDns(j, 'foundation.ton', true)!.startsWith('0Q')).toBe(true)
    expect(parseTonDns({ records: [{ domain: 'foundation.ton', dns_wallet: null }] }, 'foundation.ton', false)).toBeNull()
    expect(parseTonDns({ records: [] }, 'foundation.ton', false)).toBeNull()
    expect(parseTonDns({ records: [{ domain: 'foundation.ton', dns_wallet: 'garbage' }] }, 'foundation.ton', false)).toBeNull()
  })
})

/* ---------------- spam ---------------- */
describe('spam tokens: no price and an advertising name, or a fake major ticker', () => {
  const real = [
    ['Claim on https://t.ly/OPT', 'Optimism (OP)'],
    ['optibase.website 🟢', 'optibase.website 🧲 claim airdrop'],
    ['$', '+ $50 000 FOR FREE (E T H - B O N U S . C O M)'],
    ['3000OP voucher at opchain.lol', 'wOP'],
    ['www.basex.cfd', 'www.basex.cfd - claim Base airdrop'],
    ['OP [www.optimism.supply]', null],
    ['Visit T.ly/optimism to Claim', '!OP Token'],
    ['claim $foxy at me-qr.com/dHY9RTeC', 'foxytoken'],
    ['tablehockey.xyz', 'HOKEY'],
    ['opti-line.top ✅', 'www.opti-line.top ✅']
  ] as const
  it('real scam names from an airdropped wallet are caught', () => {
    for (const [symbol, name] of real) expect(isSpamToken({ symbol, name: name ?? undefined, priced: false }), symbol).toBe(true)
  })
  it('ordinary token names are not', () => {
    for (const s of ['WETH', 'Wrapped Ether', 'USD Coin', 'Optimism', 'Kermit', 'OSAKA PROTOCOL', 'Glo Dollar', 'Lido DAO', 'Magic Internet Money (Optimism)', 'Bridged USDT', 'JitoSOL', 'BONK']) expect(scamText(s), s).toBe(false)
  })
  it('a fake major ticker without a price is hidden; with a price, verified, or on the wallet list it is kept', () => {
    expect(isSpamToken({ symbol: 'USDC', name: 'USD Coin', priced: false })).toBe(true)
    expect(isSpamToken({ symbol: 'SOL', name: 'SMS SOL', priced: false })).toBe(true)
    expect(isSpamToken({ symbol: 'USDC', name: 'USD Coin', priced: true })).toBe(false)
    expect(isSpamToken({ symbol: 'Claim on t.ly/x', priced: false, listed: true })).toBe(false)
    expect(isSpamToken({ symbol: 'reward.site', priced: false, verified: true })).toBe(false)
    expect(isSpamToken({ symbol: 'KERM', name: 'Kermit', priced: false })).toBe(false)
  })
  it('a scam name with a price is kept (a price means a market), but the explorer verdict "scam" hides anything unlisted', () => {
    expect(isSpamToken({ symbol: 'www.x.cfd', priced: true })).toBe(false)
    expect(isSpamToken({ symbol: 'NICE', priced: true, reputation: 'scam' })).toBe(true)
    expect(isSpamToken({ symbol: 'NICE', priced: false, reputation: 'ok' })).toBe(false)
  })
})

/* ---------------- explorer token lists ---------------- */
describe('token discovery parsers', () => {
  it('Blockscout token-balances: ERC-20 only, sanitized text, price from exchange_rate, live-balance hint', () => {
    const j = [
      { token: { address_hash: '0x4200000000000000000000000000000000000006', decimals: '18', exchange_rate: '3500.12', name: 'Wrapped Ether', symbol: 'WETH', type: 'ERC-20', reputation: 'ok', icon_url: 'https://x/weth.png' }, value: '1000000000000000000' },
      { token: { address_hash: '0x1111111111111111111111111111111111111111', decimals: '6', exchange_rate: null, name: 'Claim on t.ly/x‮', symbol: 'Visit\u0000 site', type: 'ERC-20', icon_url: 'http://insecure/x.png' }, value: '5' },
      { token: { address_hash: '0x2222222222222222222222222222222222222222', decimals: null, type: 'ERC-721', symbol: 'NFT' }, value: '1' },
      { token: { address_hash: 'not-an-address', decimals: '18', type: 'ERC-20' } },
      { token: { address_hash: '0x3333333333333333333333333333333333333333', decimals: '99', type: 'ERC-20' } }
    ]
    const out = parseBlockscoutBalances(j)
    expect(out).toHaveLength(2)
    expect(out[0]).toMatchObject({ symbol: 'WETH', decimals: 18, price: 3500.12, icon: 'https://x/weth.png', balance: 10n ** 18n, reputation: 'ok' })
    expect(out[1]).toMatchObject({ symbol: 'Visit site', name: 'Claim on t.ly/x', decimals: 6, price: undefined, icon: undefined })
    expect(() => parseBlockscoutBalances({ message: 'rate limited' })).toThrow()
  })
  it('Routescan erc20-holdings: which tokens and their decimals; its prices are ignored', () => {
    const out = parseRoutescanHoldings({ items: [{ tokenAddress: '0x9702230A8Ea53601f5cD2dc00fDBc13d4dF4A8c7', tokenName: 'TetherToken', tokenSymbol: 'USDt', tokenDecimals: 6, tokenQuantity: '1500000', tokenPrice: '1' }, { tokenAddress: 'x' }] })
    expect(out).toEqual([{ address: '0x9702230A8Ea53601f5cD2dc00fDBc13d4dF4A8c7', symbol: 'USDt', name: 'TetherToken', decimals: 6, balance: 1_500_000n }])
    expect(() => parseRoutescanHoldings({})).toThrow()
  })
})

/* ---------------- holdings and approvals through a fake node ---------------- */
const RPC = 'http://evm.security.fake/'
const ME = keysOf(ABANDON, 0).evm.address
const SPENDER = keysOf(ABANDON, 1).evm.address.toLowerCase() as `0x${string}`
const OTHER = keysOf(ABANDON, 2).evm.address.toLowerCase() as `0x${string}`
const TOKEN = '0x1111111111111111111111111111111111111111' as const
const SPAM = '0x5555555555555555555555555555555555555555' as const
const NFT = '0x2222222222222222222222222222222222222222' as const
const USDC_ETH = '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'
const word = (n: bigint) => n.toString(16).padStart(64, '0')
const abiString = (s: string) => '0x' + word(32n) + word(BigInt(s.length)) + Buffer.from(s).toString('hex').padEnd(64, '0')
const argAddr = (data: string, i: number) => '0x' + data.slice(10 + 64 * i + 24, 10 + 64 * (i + 1))
let fake: FakeNet
const MAX = 2n ** 256n - 1n

beforeAll(() => {
  fake = installFakeNet((r) => {
    if (r.url.startsWith('https://eth.blockscout.com/api/v2/addresses/' + OTHER)) return new Promise((res) => setTimeout(() => res(json([])), 300))
    if (r.url.startsWith('https://eth.blockscout.com/api/v2/addresses/')) return json([{ token: { address_hash: TOKEN, decimals: '6', exchange_rate: '2', name: 'Token', symbol: 'TKN', type: 'ERC-20' }, value: '1' }, { token: { address_hash: SPAM, decimals: '18', exchange_rate: null, name: 'www.claim-drop.top', symbol: 'Visit claim-drop.top', type: 'ERC-20' }, value: '1' }])
    if (r.url.startsWith('https://eth.blockscout.com/api?module=logs')) {
      const t0 = new URL(r.url).searchParams.get('topic0')
      expect(new URL(r.url).searchParams.get('topic1')).toBe(ownerTopic(ME))
      if (t0 === TOPIC_APPROVAL) return json({ status: '1', message: 'OK', result: [{ address: TOKEN, topics: [TOPIC_APPROVAL, ownerTopic(ME), ownerTopic(SPENDER)], data: '0x' + word(MAX), blockNumber: '0x10' }, { address: TOKEN, topics: [TOPIC_APPROVAL, ownerTopic(ME), ownerTopic(OTHER)], data: '0x' + word(5n), blockNumber: '0x11' }] })
      return json({ status: '0', message: 'No logs found', result: [] })
    }
    if (r.url.startsWith('https://coins.llama.fi/')) return json({ coins: {} })
    if (r.url !== RPC) return undefined
    return rpcRoute({
      eth_chainId: () => '0x1',
      eth_getBalance: () => '0x0',
      eth_call: ([call]) => {
        const to = String(call?.to).toLowerCase()
        const data = String(call?.data || call?.input || '')
        const sel = data.slice(0, 10)
        if (to === TOKEN) {
          if (sel === '0x313ce567') return '0x' + word(6n)
          if (sel === '0x95d89b41') return abiString('TKN')
          if (sel === '0x70a08231') return '0x' + word(7n * 1_000_000n)
          if (sel === '0xdd62ed3e') {
            const sp = argAddr(data, 1)
            return '0x' + word(sp === SPENDER ? MAX : sp === OTHER ? 0n : 0n)
          }
        }
        if (to === SPAM && sel === '0x70a08231') return '0x' + word(10n ** 18n)
        if (to === NFT) {
          if (sel === '0xe985e9c5') return '0x' + word(argAddr(data, 1) === SPENDER ? 1n : 0n) // isApprovedForAll
          if (sel === '0x06fdde03') return abiString('Apes')
        }
        if (to === USDC_ETH && sel === '0x70a08231') return '0x' + word(0n)
        return new RpcFail(3, 'execution reverted')
      }
    })(r)
  })
  client(1, [RPC])
})
afterAll(() => fake.restore())

describe('holdings: explorer finds, live balances, price by address, spam flag', () => {
  it('found tokens get the live balance and the explorer price; the advert token is flagged spam; zero balances dropped', async () => {
    setCustomTokens({})
    const { EVM_CHAINS } = await import('../src/evm/chains')
    const eth = EVM_CHAINS.find((c) => c.id === 1)!
    const h = await evmHoldings(eth, ME)
    expect(h[0]).toMatchObject({ token: 'native', amount: 0n })
    const tkn = h.find((x) => x.token === TOKEN)!
    expect(tkn).toMatchObject({ symbol: 'TKN', amount: 7_000_000n, price: 2, found: true })
    expect(tkn.spam).toBeUndefined()
    expect(h.find((x) => x.token === SPAM)).toMatchObject({ spam: true, found: true })
    expect(h.some((x) => x.token.toLowerCase() === USDC_ETH)).toBe(false)
  })
  it('a slow explorer does not hold up a balance refresh: nothing this time, its answer the next time', async () => {
    const t = Date.now()
    expect(await knownTokens(1, OTHER, 50)).toBeNull()
    expect(Date.now() - t).toBeLessThan(250)
    await new Promise((r) => setTimeout(r, 400))
    expect(await knownTokens(1, OTHER, 50)).toEqual([])
    expect(fake.hits('/addresses/' + OTHER).length).toBe(1)
  })
  it('a token the person added is never spam, whatever its name', async () => {
    setCustomTokens({ 1: [{ address: SPAM, symbol: 'MINE', decimals: 18 }] })
    const { EVM_CHAINS } = await import('../src/evm/chains')
    const h = await evmHoldings(EVM_CHAINS.find((c) => c.id === 1)!, ME)
    expect(h.find((x) => x.token === SPAM)).toMatchObject({ symbol: 'MINE', custom: true })
    expect(h.find((x) => x.token === SPAM)!.spam).toBeUndefined()
    setCustomTokens({})
  })
})

describe('approvals manager', () => {
  it('decodes Approval (3 topics) and ApprovalForAll for this owner; skips one-NFT approvals, other owners, zero spenders', () => {
    const logs = [
      { address: TOKEN, topics: [TOPIC_APPROVAL, ownerTopic(ME), ownerTopic(SPENDER)], data: '0x' + word(5n), blockNumber: '0x5' },
      { address: TOKEN, topics: [TOPIC_APPROVAL, ownerTopic(ME), ownerTopic(SPENDER)], data: '0x' + word(0n), blockNumber: '0x9' },
      { address: NFT, topics: [TOPIC_APPROVAL_FOR_ALL, ownerTopic(ME), ownerTopic(SPENDER)], data: '0x' + word(1n), blockNumber: 7n },
      { address: NFT, topics: [TOPIC_APPROVAL, ownerTopic(ME), ownerTopic(SPENDER), '0x' + word(42n)], data: '0x' },
      { address: TOKEN, topics: [TOPIC_APPROVAL, ownerTopic(OTHER), ownerTopic(SPENDER)], data: '0x' },
      { address: TOKEN, topics: [TOPIC_APPROVAL, ownerTopic(ME), ownerTopic('0x0000000000000000000000000000000000000000')], data: '0x' },
      { address: 'junk', topics: [TOPIC_APPROVAL, ownerTopic(ME), ownerTopic(SPENDER)] },
      { address: TOKEN, topics: [TOPIC_APPROVAL, ownerTopic(ME), ownerTopic(OTHER), null] }
    ]
    const c = parseApprovalLogs(logs, ME)
    expect(c).toEqual([
      { kind: 'erc20', token: TOKEN, spender: SPENDER, block: 9 },
      { kind: 'nft', token: NFT, spender: SPENDER, block: 7 },
      { kind: 'erc20', token: TOKEN, spender: OTHER, block: undefined }
    ])
  })

  it('amounts: unlimited at 2^128 or above 10^12 tokens, else in token units', () => {
    expect(allowanceText(MAX, 6, 'USDC')).toEqual({ amount: 'unlimited', unlimited: true })
    expect(allowanceText(10n ** 13n * 10n ** 6n, 6, 'USDC').unlimited).toBe(true)
    expect(allowanceText(1_234_567n, 6, 'USDC')).toEqual({ amount: '1.234567 USDC', unlimited: false })
    expect(allowanceText(5n)).toEqual({ amount: '5 (base units)', unlimited: false })
  })

  it('live values: a used-up allowance is not shown; unlimited and NFT operator rights are, unknown spenders first', async () => {
    const rows = await readApprovals(1, ME, [
      { kind: 'erc20', token: TOKEN, spender: SPENDER },
      { kind: 'erc20', token: TOKEN, spender: OTHER },
      { kind: 'nft', token: NFT, spender: SPENDER },
      { kind: 'nft', token: NFT, spender: OTHER }
    ])
    expect(rows).toEqual([
      expect.objectContaining({ kind: 'erc20', token: TOKEN, spender: SPENDER, symbol: 'TKN', decimals: 6, amount: 'unlimited', unlimited: true, allowance: MAX }),
      expect.objectContaining({ kind: 'nft', token: NFT, spender: SPENDER, name: 'Apes', amount: 'all tokens in the collection', unlimited: true })
    ])
  })

  it('scan: Blockscout logs with the owner as topic1, then the live check', async () => {
    const before = fake.hits('eth.blockscout.com/api?module=logs').length
    const scan = await scanApprovals(1, ME, [TOKEN])
    expect(fake.hits('eth.blockscout.com/api?module=logs').length - before).toBe(2)
    expect(scan.source).toMatch(/Blockscout/)
    expect(scan.partial).toBe(false)
    expect(scan.rows.map((r) => [r.token, r.spender, r.amount])).toEqual([[TOKEN, SPENDER, 'unlimited']])
  })

  it('revoke: approve(spender, 0) for a token, setApprovalForAll(operator, false) for a collection', () => {
    const t = revokeTx(ME, { chainId: 1, kind: 'erc20', token: TOKEN, spender: SPENDER })
    expect(t).toMatchObject({ chainId: 1, from: ME, to: TOKEN, value: 0n })
    expect(t.data).toBe('0x095ea7b3' + SPENDER.slice(2).padStart(64, '0') + word(0n))
    expect(revokeTx(ME, { chainId: 1, kind: 'nft', token: NFT, spender: SPENDER }).data).toBe('0xa22cb465' + SPENDER.slice(2).padStart(64, '0') + word(0n))
  })

  it('labels: well-known contracts by address (any case), chain-specific ones only on their chain', () => {
    expect(spenderLabel(1, '0x000000000022D473030F116dDEE9F6B43aC78BA3')).toBe('Uniswap Permit2')
    expect(spenderLabel(8453, '0x111111125421cA6dc452d289314280a0f8842A65')).toBe('1inch v6')
    expect(spenderLabel(1, '0x7a250d5630B4cF539739dF2C5dAcb4c659F2488D')).toBe('Uniswap V2 Router')
    expect(spenderLabel(8453, '0x7a250d5630B4cF539739dF2C5dAcb4c659F2488D')).toBeUndefined()
    expect(spenderLabel(1, SPENDER)).toBeUndefined()
  })
})
