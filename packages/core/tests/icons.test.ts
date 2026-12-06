import { describe, expect, it } from 'vitest'
import { iconUrl, rawIconUrl } from '../src/prices'

describe('token logo links', () => {
  it('moves throttled IPFS gateways to a fast one', () => {
    expect(rawIconUrl('https://ipfs.io/ipfs/QmZ7L8yd5j36oXXydUiYFiFsRHbi3EdgC4RuFwvM7dcqge')).toBe('https://ipfs.filebase.io/ipfs/QmZ7L8yd5j36oXXydUiYFiFsRHbi3EdgC4RuFwvM7dcqge')
    expect(rawIconUrl('ipfs://bafy123/logo.png')).toBe('https://ipfs.filebase.io/ipfs/bafy123/logo.png')
    expect(rawIconUrl('https://arweave.net/abc')).toBe('https://arweave.net/abc')
  })
  it('sends remote logos through the image proxy as PNG', () => {
    expect(iconUrl('https://arweave.net/abc', 64)).toBe('https://wsrv.nl/?url=https%3A%2F%2Farweave.net%2Fabc&w=64&h=64&fit=cover&output=png')
    expect(iconUrl(undefined)).toBeUndefined()
    expect(iconUrl('data:image/png;base64,AAAA')).toBe('data:image/png;base64,AAAA')
  })
})
