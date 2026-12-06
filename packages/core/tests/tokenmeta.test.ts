// A token's own on-chain metadata, for icons and names Jupiter does not have: Metaplex accounts are parsed from their
// bytes, Token-2022 metadata from the parsed mint, and the picture comes from the JSON at the uri. No network.
import { describe, expect, it } from 'vitest'
import { toB64 } from '../src/bytes'
import { metadataPda, onchainTokenMeta, parseMetaplex } from '../src/sol/tokenmeta'

function metaplexBytes(name: string, symbol: string, uri: string): Uint8Array {
  const enc = new TextEncoder()
  const str = (s: string, pad: number) => {
    const b = new Uint8Array(4 + pad)
    new DataView(b.buffer).setUint32(0, pad, true)
    b.set(enc.encode(s), 4)
    return b
  }
  const parts = [new Uint8Array([4]), new Uint8Array(32), new Uint8Array(32), str(name, 32), str(symbol, 10), str(uri, 200), new Uint8Array(40)]
  const out = new Uint8Array(parts.reduce((n, x) => n + x.length, 0))
  let o = 0
  for (const x of parts) (out.set(x, o), (o += x.length))
  return out
}

describe('on-chain token metadata', () => {
  it('parses a Metaplex account with its zero padding', () => {
    expect(parseMetaplex(metaplexBytes('Senior LP eHYUSD', 'srEHYUSD', 'https://meta.example/sr.json'))).toEqual({ name: 'Senior LP eHYUSD', symbol: 'srEHYUSD', uri: 'https://meta.example/sr.json' })
    expect(parseMetaplex(new Uint8Array(10))).toBeNull()
  })
  it('derives the metadata account of a mint', () => {
    // USDC's Metaplex metadata account
    expect(metadataPda('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v')).toBe('5x38Kp4hvdomTCnCrAny4UtMUt5rQBdB6px2K1Ui45Wq')
  })
  it('reads Token-2022 metadata or the Metaplex account, then the picture from the JSON; https and ipfs only', async () => {
    const A = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN'
    const B = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263'
    const C = 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm'
    const rpc = async (method: string, params?: unknown[]): Promise<any> => {
      expect(method).toBe('getMultipleAccounts')
      const opts = (params as any[])[1]
      if (opts.encoding === 'jsonParsed') return { value: [{ data: { parsed: { info: { extensions: [{ extension: 'tokenMetadata', state: { name: 'Liquid ONyc', symbol: 'lsONyc', uri: 'ipfs://bafyabc' } }] } } } }, null, null] }
      return { value: [null, { data: [toB64(metaplexBytes('Senior LP', 'srEHYUSD', 'https://meta.example/sr.json')), 'base64'] }, null] }
    }
    const json = async (url: string) => (url === 'https://ipfs.io/ipfs/bafyabc' ? { image: 'https://img.example/ls.png', external_url: 'https://onre.finance' } : url === 'https://meta.example/sr.json' ? { image: 'javascript:alert(1)' } : null)
    const m = await onchainTokenMeta(rpc, [A, B, C], { json })
    expect(m.get(A)).toEqual({ name: 'Liquid ONyc', symbol: 'lsONyc', image: 'https://img.example/ls.png', website: 'https://onre.finance' })
    expect(m.get(B)).toEqual({ name: 'Senior LP', symbol: 'srEHYUSD', image: undefined, website: undefined })
    expect(m.get(C)).toBeNull()
  })
  it('a network that does not answer leaves the mint out, to be asked again', async () => {
    const m = await onchainTokenMeta(async () => Promise.reject(new Error('down')), ['7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr'])
    expect(m.has('7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr')).toBe(false)
  })
})
