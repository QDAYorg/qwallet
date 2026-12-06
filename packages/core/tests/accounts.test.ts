// Several wallets on one phrase: wallet N uses the paths other wallets use for their N-th account.
import { describe, expect, it } from 'vitest'
import { deriveKeys, deriveKeysFromSeed, entropyFromWords, extraAddress, seedFromEntropy } from '../src/index'

const ABANDON = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'.split(' ')

describe('wallets on one phrase', () => {
  it('wallet 1 and wallet 2 match MetaMask accounts 1 and 2', () => {
    const e = entropyFromWords(ABANDON)
    expect(deriveKeys(e, 0).evm.address).toBe('0x9858EfFD232B4033E47d90003D41EC34EcaEda94')
    expect(deriveKeys(e, 1).evm.address).toBe('0x6Fac4D18c912343BF86fa7049364Dd4E424Ab9C0')
  })

  it('wallet 1 keeps the addresses of the single-wallet version', () => {
    const k = deriveKeys(entropyFromWords(ABANDON))
    expect(k.account).toBe(0)
    expect(k.extra.btcMain.address).toBe('bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu')
    expect(k.extra.tron.address).toBe('TUEZSdKsoDHQMeZwihtdoBiN46zxhGWYdH')
    expect(k.extra.ton.main).toBe('UQAzWZa6nM5mJev91wGc7VCSfBoIsYRqKJpV78N8Add9-RKY')
  })

  it('every network gets a different address per wallet, and the seed path gives the same keys', () => {
    const e = entropyFromWords(ABANDON)
    const seed = seedFromEntropy(e)
    const seen = new Set<string>()
    for (let i = 0; i < 3; i++) {
      const a = deriveKeys(e, i)
      const b = deriveKeysFromSeed(seed, i)
      expect(b.sol.address).toBe(a.sol.address)
      expect(b.evm.address).toBe(a.evm.address)
      for (const addr of [a.sol.address, a.evm.address, extraAddress(a.extra, 'bitcoin', false), extraAddress(a.extra, 'tron', false), extraAddress(a.extra, 'ton', false)]) {
        expect(seen.has(addr)).toBe(false)
        seen.add(addr)
      }
    }
    expect(seen.size).toBe(15)
  })
})
