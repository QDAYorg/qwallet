// Android: the phishing list in front of the in-app browser's website requests (src/dapp.ts) and pages
// (src/phishing.ts), and tokens added by address (src/tokens.ts). React Native storage and auth modules are
// in-memory stubs; every network is a fake.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import * as core from '@qwallet/core'
import { installFakeNet, rpcRoute, type FakeNet } from '../../../packages/core/tests/reliability/helpers/fakeNet'
import { ABANDON, keysOf } from '../../../packages/core/tests/reliability/helpers/phrases'

const storage = new Map<string, string>()
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: async (k: string) => storage.get(k) ?? null, setItem: async (k: string, v: string) => void storage.set(k, v), removeItem: async (k: string) => void storage.delete(k) }
}))
vi.mock('expo-secure-store', () => ({ getItemAsync: async () => null, setItemAsync: async () => undefined, deleteItemAsync: async () => undefined }))
vi.mock('expo-local-authentication', () => ({ authenticateAsync: async () => ({ success: false }), hasHardwareAsync: async () => false, isEnrolledAsync: async () => false }))

const me = keysOf(ABANDON, 0)
let fake: FakeNet
let dapp: typeof import('../src/dapp')
let ph: typeof import('../src/phishing')
let tokens: typeof import('../src/tokens')
const asked: core.Level[] = []
const approve = async (r: { level: string }) => (asked.push(r.level as core.Level), false)
const emit = () => undefined

beforeAll(async () => {
  fake = installFakeNet((r) => (r.url.startsWith('https://ethereum-sepolia-rpc.publicnode.com') || r.url.startsWith('https://sepolia.drpc.org') ? rpcRoute({ eth_chainId: () => '0xaa36a7', eth_getCode: () => '0x' })(r) : undefined))
  const list = core.buildPhishList({ blocklist: ['evil-uniswap.app', 'sites.google.com/view/moonpay-secure'], allowlist: ['metamask.io'], fuzzylist: ['metamask.io'], tolerance: 1 })
  await core.savePhishList({ get: async (k) => storage.get(k) ?? null, set: async (k, v) => void storage.set(k, v) }, list)
  const hiddenChains = core.EVM_CHAINS.filter((c) => c.testnet && c.id !== 11155111).map((c) => c.id)
  storage.set('qwallet.state', JSON.stringify({ sol: me.sol.address, evm: me.evm.address, active: 0, sites: { 'https://evil-uniswap.app': { evm: true, at: 1 } }, settings: { mainnet: false, mainnetEnabled: false, limits: {}, customChains: [], hiddenChains, hiddenFamilies: [], appLock: 5, uiScale: 1, hideSmall: false }, book: [], journal: [] }))
  dapp = await import('../src/dapp')
  ph = await import('../src/phishing')
  tokens = await import('../src/tokens')
  await (await import('../src/wallet')).load()
})
afterAll(() => fake.restore())

describe('phishing list in the in-app browser', () => {
  it('a listed site gets 4100 for a connect, the sheet shows the block once a minute; reads and accounts are refused too', async () => {
    await expect(dapp.dappRequest('https://evil-uniswap.app', 'evm', 'eth_requestAccounts', [], approve, emit)).rejects.toMatchObject({ code: 4100, message: expect.stringMatching(/phishing/) })
    await new Promise((r) => setTimeout(r, 10))
    expect(asked).toEqual(['block'])
    await expect(dapp.dappRequest('https://app.evil-uniswap.app', 'solana', 'signMessage', { message: 'aGk=' }, approve, emit)).rejects.toMatchObject({ code: 4100 })
    expect(asked).toEqual(['block'])
    // the hot path: a connected listed site no longer sees the address
    expect(await dapp.dappRequest('https://evil-uniswap.app', 'evm', 'eth_accounts', [], approve, emit)).toEqual([])
    await expect(dapp.dappRequest('https://evil-uniswap.app', 'evm', 'wallet_switchEthereumChain', [{ chainId: '0x1' }], approve, emit)).rejects.toMatchObject({ code: 4100 })
  })

  it('pages: a listed host, a listed path and a look-alike are stopped; "open anyway" lets the page load but not sign', async () => {
    expect(ph.blockedPage('https://evil-uniswap.app/claim')).toMatchObject({ listed: true, host: 'evil-uniswap.app' })
    expect(ph.blockedPage('https://sites.google.com/view/moonpay-secure/home')).toMatchObject({ listed: true })
    expect(ph.blockedPage('https://sites.google.com/view/other')).toBeNull()
    expect(ph.blockedPage('https://metamusk.io/')).toMatchObject({ kind: 'fuzzy', like: 'metamask.io' })
    expect(ph.blockedPage('https://metamask.io/')).toBeNull()
    expect(ph.blockedPage('about:blank')).toBeNull()
    ph.openAnyway('evil-uniswap.app')
    expect(ph.blockedPage('https://evil-uniswap.app/claim')).toBeNull()
    await expect(dapp.dappRequest('https://evil-uniswap.app', 'evm', 'personal_sign', ['0x68', me.evm.address], approve, emit)).rejects.toMatchObject({ code: 4100 })
  })

  it('other sites are not affected', async () => {
    expect(await dapp.dappRequest('https://app.uniswap.org', 'evm', 'eth_chainId', [], approve, emit)).toBe('0xaa36a7')
    expect(await dapp.dappRequest('https://app.uniswap.org', 'evm', 'eth_accounts', [], approve, emit)).toEqual([])
  })
})

describe('tokens added by address', () => {
  it('a non-contract address or an unknown network is refused; nothing is stored', async () => {
    await expect(tokens.addCustomToken(11155111, '0x' + '12'.repeat(20))).rejects.toThrow(/no contract at this address/)
    await expect(tokens.addCustomToken(424242, '0x' + '12'.repeat(20))).rejects.toThrow('Unknown network')
    await expect(tokens.addCustomToken(11155111, 'abc')).rejects.toThrow(/0x followed by 40/)
    expect(await tokens.customTokenMap()).toEqual({})
    expect(storage.has('qwallet.customTokens')).toBe(false)
  })
  it('the spam flag for Solana needs no verification, no price and an advert; a verified or priced token is kept', () => {
    expect(tokens.solSpam('Mint1', { symbol: 'claim-sol.top', name: 'Claim reward', verified: false })).toBe(true)
    expect(tokens.solSpam('Mint1', { symbol: 'claim-sol.top', verified: true })).toBeUndefined()
    expect(tokens.solSpam('Mint1', { symbol: 'claim-sol.top', usd: 0.1 })).toBeUndefined()
    expect(tokens.solSpam('Mint1', { symbol: 'BONK', name: 'Bonk' })).toBeUndefined()
    expect(tokens.solSpam('SOL', { symbol: 'www.x.com' })).toBeUndefined()
    expect(tokens.solSpam('Mint1', undefined)).toBeUndefined()
  })
})
