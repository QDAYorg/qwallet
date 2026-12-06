// NFT gallery: parsers on answers recorded on 13.11.2026 (tests/vectors/nft, long descriptions shortened), the spam
// rules, picture links, tokenURI metadata and the loader with a fake fetch. No real network.
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { encodeAbiParameters } from 'viem'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { iconUrl, rawIconUrl } from '../src/prices'
import { isSpamNft } from '../src/spam'
import { evmChain } from '../src/evm/chains'
import { decodeDataJson, loadNfts, nftCopies, nftCount, metadataUrl, nftImage, nftImageDirect, nftNotes, parseBlockscoutNfts, parseDasAssets, parseMagicEdenTokens, parseNftMetadata, parseRoutescanNfts, resolveNftMeta, type Nft } from '../src/nft'

const dir = resolve(dirname(fileURLToPath(import.meta.url)), 'vectors/nft')
const raw = (name: string) => JSON.parse(readFileSync(resolve(dir, name), 'utf8'))
const ETH = evmChain(1)!
const POLYGON = evmChain(137)!
const OPTIMISM = evmChain(10)!
const AVAX = evmChain(43114)!
const byName = (items: Nft[], name: string) => {
  const n = items.find((x) => x.name === name)
  if (!n) throw new Error('missing ' + name)
  return n
}

describe('Blockscout v2 /nft', () => {
  const { items, next } = parseBlockscoutNfts(raw('blockscout-eth.json'), ETH)
  it('reads every item with its contract, id, collection and explorer link', () => {
    expect(items).toHaveLength(7)
    const wei = byName(items, 'vitalik.wei')
    expect(wei).toMatchObject({ chain: 'evm', chainId: 1, network: 'Ethereum', kind: 'ERC-721', collection: 'Wei Name Service', address: '0x0000000000696760E15f265e828DB644A0c242EB' })
    expect(wei.key).toBe(`evm:1:0x0000000000696760e15f265e828db644a0c242eb:${wei.tokenId}`)
    expect(wei.explorer).toBe(`https://etherscan.io/nft/0x0000000000696760E15f265e828DB644A0c242EB/${wei.tokenId}`)
    expect(wei.image).toMatch(/^data:image\/svg\+xml;base64,/)
    expect(wei.amount).toBeUndefined()
  })
  it('names an item without metadata after its collection and a short id, and asks for its metadata later', () => {
    const musk = items.filter((x) => x.collection === 'Elon Musk')
    expect(musk).toHaveLength(1)
    expect(musk[0].name).toMatch(/^Elon Musk #\d+$/)
    expect(musk[0].needsMeta).toBe(true)
    expect(musk[0].image).toBeUndefined()
  })
  it('hides the fake-brand mint adverts, keeps domain names and real art', () => {
    expect(byName(items, 'Bored Ape Nike Club #60').spam).toBe(true)
    expect(byName(items, 'vitalik.cloud').spam).toBeUndefined()
    expect(byName(items, 'vitalik.wei').spam).toBeUndefined()
    expect(byName(items, 'Sergeant WhiskerBlast').spam).toBeUndefined()
    expect(byName(items, 'THE GOLDEN ECHO_[LE] #23/451').spam).toBeUndefined()
    expect(items.find((x) => x.collection === 'yearn Gift NFT')!.spam).toBeUndefined()
  })
  it('passes the next page query on as strings', () => {
    expect(next).toEqual({ token_type: 'ERC-721', token_contract_address_hash: '0x026debba6a0e1f8b24923363073e99be3e4075a8', token_id: '567', items_count: '50' })
  })
  it('uses Blockscout’s own small copy when it has one', () => {
    const op = parseBlockscoutNfts(raw('blockscout-optimism.json'), OPTIMISM).items
    const gif = op.find((x) => x.name === 'Nexus Key #22125')!
    expect(gif.thumb).toMatch(/^https:\/\/nft-prod\.blockscout\.com\/optimism-mainnet\/.+_250x250\.gif$/)
    expect(nftImage(gif, 240)).toBe(`https://wsrv.nl/?url=${encodeURIComponent(gif.thumb!)}&w=240&h=240&fit=cover&output=webp`)
    // the detail view asks for the original, whole
    expect(nftImage(gif, 720, { full: true })).toContain('&fit=inside&output=webp')
    expect(op.at(-1)!.thumb).toBeUndefined()
  })
  it('throws on an answer that is not a list (a Cloudflare page parsed as JSON elsewhere)', () => {
    expect(() => parseBlockscoutNfts({ message: 'Not found' }, ETH)).toThrow(/Blockscout/)
  })
})

describe('spam on Polygon (ERC-1155 airdrops)', () => {
  const { items } = parseBlockscoutNfts(raw('blockscout-polygon-1155.json'), POLYGON)
  const spam = (collection: string) => items.find((x) => x.collection === collection)!.spam === true
  it('hides sums of money, claim sites, vouchers and QR-code bait', () => {
    for (const c of ['$1000 EURC', 'Airdrop at 5000usdt.us 🎁', '1ETH Reward at [ https://arb.cam]', 'mysterybox', 'mysterynft', '1000 USDC Voucher', '3000MATIC 🎁', 'SKGirl']) expect([c, spam(c)]).toEqual([c, true])
  })
  it('keeps ordinary ones and shows ERC-1155 copies', () => {
    expect(spam('EXCLUSIVE INFO')).toBe(false)
    expect(spam('kaprika media')).toBe(false)
    expect(spam('Entrax Of Gods')).toBe(false)
    expect(items.find((x) => x.collection === 'Entrax Of Gods')!.amount).toBe('2')
    expect(items.find((x) => x.collection === 'kaprika media')!.amount).toBe('10')
    expect(items.find((x) => x.collection === '$1000 EURC')!.amount).toBeUndefined()
  })
})

describe('isSpamNft', () => {
  it('trusts the explorer’s verdict', () => expect(isSpamNft({ name: 'Nice', reputation: 'scam' })).toBe(true))
  it('lets domain-name NFTs be named by their domain, not a collection', () => {
    expect(isSpamNft({ name: 'example.com', collection: 'NamefiNFT' })).toBe(false)
    expect(isSpamNft({ name: 'Visit example.com now', collection: 'NamefiNFT' })).toBe(true)
    expect(isSpamNft({ name: 'x', collection: 'claim-eth.xyz' })).toBe(true)
    // outside a collection a bare domain is an advert (recorded on Avalanche)
    expect(isSpamNft({ name: 'evmentry.com' })).toBe(true)
  })
  it('catches spaced-out domains and the bracketed alarm sign (recorded on Polygon)', () => {
    expect(isSpamNft({ name: 'UP 5000 TO 50000', collection: '! [ ! ] boxswap . net #01067' })).toBe(true)
    expect(isSpamNft({ name: 'UP 5000 TO 50000', collection: '! ( ! ) ADDBOX' })).toBe(true)
    expect(isSpamNft({ name: 'COIN Earnings | Q4\'23', collection: 'COIN Earnings' })).toBe(false)
    expect(isSpamNft({ name: 'Wow!', collection: 'Exclaim (Season 1)' })).toBe(false)
  })
  it('reads tickers only in capitals and does not mind gifts, free or rewards in a name', () => {
    expect(isSpamNft({ name: 'Chapter 1 Link' })).toBe(false)
    expect(isSpamNft({ name: '500 LINK' })).toBe(true)
    expect(isSpamNft({ name: 'FREE ROSS' })).toBe(false)
    expect(isSpamNft({ name: 'yearn Gift NFT' })).toBe(false)
    expect(isSpamNft({ name: 'Holder Rewards Pass' })).toBe(false)
  })
  it('sees through letters styled to dodge filters (recorded on Optimism and Avalanche)', () => {
    for (const name of ['ek ｅｖｍｅｎｔｒｙ .ｃｏｍ', 'ih ｅｖｍｅｎｔｒｙ ｃｏｍ', 'eg ｅｖｍｅｎｔｒｙ,ｃｏｍ', '𝗲𝘃𝗺𝗲𝗻𝘁𝗿𝘆,𝗰𝗼𝗺', 'dx 𝚎ｖ𝚖ｅ𝚗ｔ𝚛ｙ.ｃ𝚘ｍ', '𝗰𝗹𝗮𝗶𝗺 now']) expect([name, isSpamNft({ name, collection: name })]).toEqual([name, true])
    // styling alone, or ™ folding to TM, is not an advert
    expect(isSpamNft({ name: '𝕮𝖔𝖔𝖑 𝕮𝖆𝖙 #1', collection: '𝕮𝖔𝖔𝖑 𝕮𝖆𝖙𝖘' })).toBe(false)
    expect(isSpamNft({ name: 'Drippies #4825', collection: 'Drippies™️' })).toBe(false)
  })
  it('catches zero spelled as O, "for free" and a site of any zone after "at"', () => {
    expect(isSpamNft({ name: '[ 5O OOO USD FOR FREE ]' })).toBe(true)
    expect(isSpamNft({ name: 'LayerZero Token at : layerzero.pl' })).toBe(true)
    expect(isSpamNft({ name: 'Visit drop.gg' })).toBe(true)
    expect(isSpamNft({ name: 'Sunset on Mars' })).toBe(false)
    expect(isSpamNft({ name: 'Built on Base.' })).toBe(false)
  })
  it('hides contracts without a name and collections named with punctuation (their picture is the advert)', () => {
    // recorded on Optimism: nameless contracts with items "d", "AB" and copies of VeeFriends' metadata
    expect(isSpamNft({ name: 'd', nameless: true })).toBe(true)
    expect(isSpamNft({ name: '"Content" Condor', description: 'This token is verifiable for admission to VeeCon 2023, 2024', nameless: true })).toBe(true)
    expect(isSpamNft({ name: 'b', collection: 'b' })).toBe(true)
    expect(isSpamNft({ name: 'UP 5000 TO 50000', collection: '!' })).toBe(true)
    expect(isSpamNft({ name: 'X', collection: 'Punks' })).toBe(false)
    expect(isSpamNft({ name: 'I’m a Voter 9609', collection: 'I’m a Voter' })).toBe(false)
  })
  it('hides the "eligible to claim" template even without a link (recorded on Base)', () => {
    expect(isSpamNft({ name: 'SUI #666 NFT Pass', collection: 'SUI EARNING 666', description: 'You are eligible to claim your $SUI AIRDROP. Be part of the victory movement and unlock your special reward now' })).toBe(true)
    expect(isSpamNft({ name: 'PENGU #451 NFT Pass', collection: '$PENGU DROP', description: 'You are eligible to claim your Official PENGU 2025 NFT.' })).toBe(true)
    expect(isSpamNft({ name: 'Decentralized Social Frontiers SBT', collection: 'DeBox Soulbound Token', description: 'Holding this NFT gives you the chance to join a variety of events hosted by DeBox' })).toBe(false)
    expect(isSpamNft({ name: 'reuf35.base.eth', collection: 'Basenames', description: 'reuf35.base.eth, a Basename' })).toBe(false)
  })
  it('needs a link or a QR code next to a promise in the description', () => {
    expect(isSpamNft({ name: 'a', description: 'Holders are eligible for future drops' })).toBe(false)
    expect(isSpamNft({ name: 'a', description: 'You are eligible! Go to https://x.top' })).toBe(true)
    expect(isSpamNft({ name: 'a', description: 'Scan the QR code to claim' })).toBe(true)
  })
})

describe('Routescan holdings (Avalanche)', () => {
  it('lists contract and id, with the collection name and a tokenURI read pending', () => {
    const { items, more } = parseRoutescanNfts(raw('routescan-avalanche-721.json'), AVAX, 'ERC-721')
    expect(items.length).toBe(3)
    expect(more).toBe(false)
    expect(items[0]).toMatchObject({ name: 'ZKFAIR AIRDROP #9772', collection: 'ZKFAIR AIRDROP', kind: 'ERC-721', needsMeta: true, spam: true })
    expect(items[0].explorer).toBe('https://snowtrace.io/nft/0x0e11d8d829989085eED704295c4d3269746760eb/9772')
    expect(items[1].spam).toBeUndefined()
  })
  it('shows ERC-1155 balances', () => {
    const { items } = parseRoutescanNfts(raw('routescan-eth-1155.json'), ETH, 'ERC-1155')
    expect(items[0].amount).toBe('10000000000000000000000')
    expect(items[0].name).toMatch(/^NFT #1154…6726$/)
  })
})

describe('Magic Eden wallet tokens (Solana)', () => {
  const items = parseMagicEdenTokens(raw('magiceden-wallet.json'))
  it('reads mint, name, collection and picture', () => {
    expect(items).toHaveLength(6)
    expect(items[0]).toMatchObject({ key: 'sol:E2Ut9B1A9Po7N1mJxr73FHUvrfDobRnU43JEGYWH5f1P', chain: 'solana', network: 'Solana', kind: 'Solana', name: 'Meerkat #6668', collection: 'Meerkat Millionaires Country Club', explorer: 'https://solscan.io/token/E2Ut9B1A9Po7N1mJxr73FHUvrfDobRnU43JEGYWH5f1P' })
    expect(items[0].image).toMatch(/^https:\/\/www\.arweave\.net\//)
    expect(byName(items, 'y00t #4064').animated).toBe(true)
    expect(byName(items, 'Cogent Cog #1926').collection).toBeUndefined()
  })
  it('does not hide real names that contain "free" or "redeemable"', () => {
    expect(items.filter((x) => x.spam)).toEqual([])
  })
  it('refuses an error object', () => expect(() => parseMagicEdenTokens({ errors: [{ msg: 'invalid wallet_address' }] })).toThrow(/Magic Eden/))
})

describe('DAS getAssetsByOwner (own RPC)', () => {
  it('keeps NFTs only and marks compressed and Core assets', () => {
    const { items, total } = parseDasAssets(raw('das-getAssetsByOwner.json'))
    expect(total).toBe(4)
    expect(items.map((x) => x.kind)).toEqual(['Solana', 'cNFT', 'Core'])
    expect(items[0]).toMatchObject({ name: 'Meerkat #6668', collection: 'Meerkat Millionaires Country Club' })
    expect(items[1].spam).toBe(true)
    expect(items[2]).toMatchObject({ image: 'https://arweave.net/core-image', animated: true })
  })
})

describe('pictures', () => {
  it('moves subdomain IPFS gateways and ar:// links to fast ones', () => {
    expect(rawIconUrl('https://bafybeihzv7pmemnnugyeirf4mjcx6fd2vd4zvkbuu5kix27mkkm.ipfs.nftstorage.link/12.png')).toBe('https://ipfs.filebase.io/ipfs/bafybeihzv7pmemnnugyeirf4mjcx6fd2vd4zvkbuu5kix27mkkm/12.png')
    expect(rawIconUrl('https://bafybeihzv7pmemnnugyeirf4mjcx6fd2vd4zvkbuu5kix27mkkm.ipfs.dweb.link/')).toBe('https://ipfs.filebase.io/ipfs/bafybeihzv7pmemnnugyeirf4mjcx6fd2vd4zvkbuu5kix27mkkm')
    expect(rawIconUrl('ar://abc123')).toBe('https://arweave.net/abc123')
  })
  it('keeps token logos as before and asks for WebP for NFTs', () => {
    expect(iconUrl('https://arweave.net/abc', 64)).toBe('https://wsrv.nl/?url=https%3A%2F%2Farweave.net%2Fabc&w=64&h=64&fit=cover&output=png')
    expect(nftImage({ image: 'ipfs://Qm1/2.png' }, 200)).toBe(`https://wsrv.nl/?url=${encodeURIComponent('https://ipfs.filebase.io/ipfs/Qm1/2.png')}&w=200&h=200&fit=cover&output=webp`)
    expect(nftImage({ image: 'http://gateway.example/x.gif' }, 200)).toContain('url=http%3A%2F%2Fgateway.example%2Fx.gif')
    expect(nftImageDirect({ image: 'https://dweb.link/ipfs/Qm1' })).toBe('https://ipfs.filebase.io/ipfs/Qm1')
  })
  it('gives inline SVG to the browser and nothing to React Native', () => {
    const svg = { image: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=' }
    expect(nftImage(svg)).toBe(svg.image)
    expect(nftImage(svg, 256, { svg: false })).toBeUndefined()
    expect(nftImage({ image: 'data:image/png;base64,AAAA' }, 256, { svg: false })).toBe('data:image/png;base64,AAAA')
    expect(nftImage({})).toBeUndefined()
  })
  it('never takes script or file links as pictures', () => {
    const { items } = parseBlockscoutNfts({ items: [{ id: '1', token_type: 'ERC-721', image_url: 'javascript:alert(1)', metadata: { name: 'x', image: 'file:///etc/passwd' }, token: { address_hash: '0x' + '1'.repeat(40), name: 'C', type: 'ERC-721' } }] }, ETH)
    expect(items[0].image).toBeUndefined()
  })
})

describe('copies of an ERC-1155', () => {
  it('fits the badge and stays exact in the detail view', () => {
    expect(nftCopies('5')).toBe('×5')
    expect(nftCopies('99999')).toBe('×99999')
    expect(nftCopies('450000')).toBe('×450K')
    expect(nftCopies('3200000')).toBe('×3M')
    expect(nftCopies('10000000000000000000000')).toBe('×1B+')
    expect(nftCount('10000000000000000000000')).toBe('10 000 000 000 000 000 000 000'.replace(/ /g, ' '))
    expect(nftCount('999')).toBe('999')
  })
})

describe('tokenURI metadata', () => {
  it('turns token URIs into addresses to fetch', () => {
    expect(metadataUrl('ipfs://QmX/1.json', '1')).toBe('https://ipfs.filebase.io/ipfs/QmX/1.json')
    expect(metadataUrl('https://api.example/{id}.json', '255')).toBe(`https://api.example/${'0'.repeat(62)}ff.json`)
    expect(metadataUrl('ar://tx', '1')).toBe('https://arweave.net/tx')
    expect(metadataUrl('javascript:alert(1)', '1')).toBeUndefined()
    expect(metadataUrl(undefined, '1')).toBeUndefined()
    expect(metadataUrl('data:application/json;base64,e30=', '1')).toBe('data:application/json;base64,e30=')
  })
  it('decodes data: JSON and reads OpenSea-style metadata', () => {
    const b64 = Buffer.from(JSON.stringify({ name: 'On-chain #1', image_data: '<svg xmlns="http://www.w3.org/2000/svg"/>' })).toString('base64')
    const m = parseNftMetadata(decodeDataJson(`data:application/json;base64,${b64}`))
    expect(m?.name).toBe('On-chain #1')
    expect(m?.image).toMatch(/^data:image\/svg\+xml;charset=utf-8,%3Csvg/)
    expect(parseNftMetadata(decodeDataJson('data:application/json,%7B%22name%22%3A%22x%22%2C%22image%22%3A%22ipfs%3A%2F%2FQm%22%7D'))).toMatchObject({ name: 'x', image: 'ipfs://Qm' })
    expect(parseNftMetadata('nope')).toBeNull()
  })
})

/* ---------------- loader with a fake network ---------------- */
type Route = (url: string, init?: RequestInit) => { status?: number; body: unknown } | undefined
function fakeFetch(route: Route) {
  const calls: string[] = []
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input)
    calls.push(url)
    const r = route(url, init)
    if (!r) return new Response('<!DOCTYPE html><title>Just a moment...</title>', { status: 403, headers: { 'content-type': 'text/html' } })
    return new Response(typeof r.body === 'string' ? r.body : JSON.stringify(r.body), { status: r.status ?? 200, headers: { 'content-type': 'application/json' } })
  })
  return calls
}
afterEach(() => vi.unstubAllGlobals())

const EVM = '0x' + 'a'.repeat(40)
const SOL = '86xCnPeV69n6t3DnyGvkKobf9FdN2H9oiVDdaMpo2MMY'

describe('loadNfts', () => {
  it('collects every network, follows Blockscout pages and reports the ones that failed or have no source', async () => {
    const eth = raw('blockscout-eth.json')
    const calls = fakeFetch((url) => {
      if (url.startsWith('https://eth.blockscout.com/') && !url.includes('token_id=')) return { body: eth }
      if (url.startsWith('https://eth.blockscout.com/') && url.includes('token_id=567')) return { body: { items: raw('blockscout-optimism.json').items.map((x: any) => ({ ...x, id: '9' + x.id })), next_page_params: null } }
      if (url.startsWith('https://api-mainnet.magiceden.dev/')) return { body: raw('magiceden-wallet.json') }
      return undefined // Base: the Cloudflare page
    })
    const parts: number[] = []
    const g = await loadNfts({ evm: EVM, sol: SOL, mainnet: true, chains: [ETH, evmChain(8453)!, evmChain(56)!], fresh: true, onPart: (p) => parts.push(p.items.length) })
    expect(g.sources.map((s) => [s.network, s.state, s.via, s.count])).toEqual([
      ['Solana', 'ok', 'Magic Eden', 6],
      ['Ethereum', 'ok', 'Blockscout', 10],
      ['Base', 'failed', 'Blockscout', 0],
      ['BNB Chain', 'none', undefined, 0]
    ])
    expect(g.items[0].network).toBe('Solana')
    expect(g.items.filter((x) => x.network === 'Ethereum')).toHaveLength(10)
    // the second page asked for exactly what the first one returned
    expect(calls.some((u) => u.includes('items_count=50') && u.includes('token_contract_address_hash=0x026debba6a0e1f8b24923363073e99be3e4075a8'))).toBe(true)
    expect(parts.length).toBeGreaterThanOrEqual(3)
    expect(nftNotes(g.sources)).toEqual(['No response: Base. Try refreshing later.', 'No free NFT source: BNB Chain.'])
  })
  it('uses the own Solana RPC through DAS, and Magic Eden when the RPC has no DAS', async () => {
    let das = true
    const calls = fakeFetch((url, init) => {
      if (url === 'https://my.rpc/') {
        const body = JSON.parse(String(init?.body))
        expect(body.method).toBe('getAssetsByOwner')
        expect(body.params.ownerAddress).toBe(SOL)
        return das ? { body: { jsonrpc: '2.0', id: body.id, result: raw('das-getAssetsByOwner.json') } } : { body: { jsonrpc: '2.0', id: body.id, error: { code: -32601, message: 'Method not found' } } }
      }
      if (url.startsWith('https://api-mainnet.magiceden.dev/')) return { body: raw('magiceden-wallet.json') }
    })
    const a = await loadNfts({ sol: SOL, mainnet: true, chains: [], solRpc: 'https://my.rpc/', fresh: true })
    expect(a.sources[0]).toMatchObject({ via: 'DAS', state: 'ok', count: 3 })
    expect(calls.some((u) => u.includes('magiceden'))).toBe(false)
    das = false
    const b = await loadNfts({ sol: SOL, mainnet: true, chains: [], solRpc: 'https://my.rpc/', fresh: true })
    expect(b.sources[0]).toMatchObject({ via: 'Magic Eden', state: 'ok', count: 6 })
  })
  it('says why Solana is empty: test networks, or Magic Eden down', async () => {
    fakeFetch(() => ({ status: 503, body: 'no healthy upstream' }))
    const test = await loadNfts({ sol: SOL, mainnet: false, chains: [] })
    expect(nftNotes(test.sources)).toEqual(['Solana NFTs show on mainnet only.'])
    const down = await loadNfts({ sol: SOL, mainnet: true, chains: [], fresh: true })
    expect(down.sources[0].state).toBe('failed')
    expect(nftNotes(down.sources)[0]).toMatch(/Magic Eden did not respond.+Helius/)
  })
  it('serves a repeat visit from the cache', async () => {
    const calls = fakeFetch((url) => (url.startsWith('https://api-mainnet.magiceden.dev/') ? { body: raw('magiceden-wallet.json') } : undefined))
    const owner = 'BRRRExTpokH9F3asR4Jp2Wg3GvHUE8HxUYMZZwuYvyEo'
    await loadNfts({ sol: owner, mainnet: true, chains: [] })
    await loadNfts({ sol: owner, mainnet: true, chains: [] })
    expect(calls.filter((u) => u.includes(owner))).toHaveLength(1)
  })
})

describe('resolveNftMeta', () => {
  it('reads tokenURI from the contract and the JSON from IPFS', async () => {
    const item = parseRoutescanNfts(raw('routescan-avalanche-721.json'), AVAX, 'ERC-721').items[1]
    fakeFetch((url, init) => {
      if (init?.method === 'POST') {
        const body = JSON.parse(String(init.body))
        const one = (b: any) => ({ jsonrpc: '2.0', id: b.id, result: encodeAbiParameters([{ type: 'string' }], ['ipfs://QmMeta/36.json']) })
        return { body: Array.isArray(body) ? body.map(one) : one(body) }
      }
      if (url === 'https://ipfs.filebase.io/ipfs/QmMeta/36.json') return { body: { name: 'Thing #36', image: 'ipfs://QmImg/36.png', description: 'A thing' } }
    })
    const m = await resolveNftMeta(item)
    expect(m).toEqual({ name: 'Thing #36', image: 'ipfs://QmImg/36.png', description: 'A thing', animated: undefined })
    // a second call is the same promise, no new request
    expect(await resolveNftMeta(item)).toBe(m)
  })
})
