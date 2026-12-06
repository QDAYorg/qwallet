// "Perps" on Android (src/perps-flow.ts) against a fake Hyperliquid: nothing leaves the machine and no real order
// exists. Secure storage is an in-memory stub recording whether each read asked for the fingerprint. Checked: the
// agent is approved by the main key under the fingerprint and kept without one; orders are signed by the agent with
// no fingerprint; a withdrawal is signed by the main key under the fingerprint, to the wallet's own address only;
// an agent Hyperliquid no longer knows asks for approval again; removing the wallet deletes the agent key.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { recoverAddress } from 'viem'
import * as core from '@qwallet/core'
import { l1Digest, orderAction, orderWire, userDigest } from '@qwallet/core/hyperliquid'
import { ABANDON, keysOf } from '../../../packages/core/tests/reliability/helpers/phrases'

const storage = new Map<string, string>()
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: async (k: string) => storage.get(k) ?? null, setItem: async (k: string, v: string) => void storage.set(k, v), removeItem: async (k: string) => void storage.delete(k), getAllKeys: async () => [...storage.keys()], multiRemove: async (ks: string[]) => ks.forEach((k) => storage.delete(k)) }
}))
const secure = new Map<string, string>()
const secureLog: { op: string; key: string; auth: boolean }[] = []
vi.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 1,
  getItemAsync: async (k: string, o?: { requireAuthentication?: boolean }) => (secureLog.push({ op: 'get', key: k, auth: !!o?.requireAuthentication }), secure.get(k) ?? null),
  setItemAsync: async (k: string, v: string, o?: { requireAuthentication?: boolean }) => (secureLog.push({ op: 'set', key: k, auth: !!o?.requireAuthentication }), void secure.set(k, v)),
  deleteItemAsync: async (k: string) => (secureLog.push({ op: 'delete', key: k, auth: false }), void secure.delete(k))
}))
vi.mock('expo-local-authentication', () => ({ authenticateAsync: async () => ({ success: true }), hasHardwareAsync: async () => true, isEnrolledAsync: async () => true }))

const me = keysOf(ABANDON, 0)
const posts: any[] = []
let agents: { name: string; address: string }[] = []
let refuse = ''
const answer = (j: unknown) => new Response(JSON.stringify(j), { status: 200, headers: { 'Content-Type': 'application/json' } })
const fakeFetch = vi.fn(async (url: string, init?: RequestInit) => {
  const body = JSON.parse(String(init?.body || '{}'))
  if (url === 'https://api.hyperliquid.xyz/exchange') {
    posts.push(body)
    if (refuse) return answer({ status: 'err', response: refuse })
    if (body.action.type === 'approveAgent') agents = [{ name: body.action.agentName, address: body.action.agentAddress }]
    if (body.action.type === 'order') return answer({ status: 'ok', response: { type: 'order', data: { statuses: [{ filled: { totalSz: '0.001', avgPx: '60000', oid: 1 } }] } } })
    return answer({ status: 'ok', response: { type: 'default' } })
  }
  if (url === 'https://api.hyperliquid.xyz/info' && body.type === 'extraAgents') return answer(agents)
  throw new Error('no network in tests: ' + url)
})

let wallet: typeof import('../src/wallet')
let perps: typeof import('../src/perps-flow')
beforeAll(async () => {
  vi.stubGlobal('fetch', fakeFetch)
  const e = core.entropyFromWords(ABANDON.split(' '))
  secure.set('qwallet.seed', `${core.toB64(e)}.${core.toB64(core.seedFromEntropy(e))}`)
  const extra = Object.fromEntries(core.EXTRA_CHAINS.map((c) => [c, { main: core.extraAddress(me.extra, c, false), test: core.extraAddress(me.extra, c, true) }]))
  const row = { index: 0, name: 'Wallet 1', sol: me.sol.address, evm: me.evm.address, extra, tonPub: '' }
  storage.set('qwallet.state', JSON.stringify({ sol: me.sol.address, evm: me.evm.address, extra, accounts: [row], active: 0, settings: { mainnet: true, mainnetEnabled: true, limits: {}, customChains: [], hiddenChains: [], hiddenFamilies: [], appLock: 5, uiScale: 1, hideSmall: false }, book: [], journal: [] }))
  wallet = await import('../src/wallet')
  perps = await import('../src/perps-flow')
})
afterAll(() => vi.unstubAllGlobals())

const AGENT_RECORD = `qwallet.hlagent.${me.evm.address.toLowerCase()}`
const action = orderAction([orderWire({ asset: 0, isBuy: true, px: 63000, sz: 0.001, reduceOnly: false, type: { limit: { tif: 'Ioc' } } })])

describe('Hyperliquid on Android', () => {
  it('the account is the wallet’s own EVM address, mainnet only', async () => {
    const s = await wallet.load()
    expect(perps.perpsUser(s)).toBe(me.evm.address)
    expect(perps.perpsUser({ ...s, settings: { ...s.settings, mainnet: false } })).toBeNull()
  })

  it('without an agent an order is not sent: approval first', async () => {
    expect(await perps.agentStatus(me.evm.address)).toBe('none')
    await expect(perps.trade(me.evm.address, action)).rejects.toBeInstanceOf(perps.NoAgent)
    expect(posts).toEqual([])
  })

  it('approveAgent is signed by the main key after the fingerprint; the agent is kept without one', async () => {
    secureLog.length = 0
    await perps.enableTrading(await wallet.load())
    expect(secureLog.find((x) => x.key === 'qwallet.seed')).toMatchObject({ op: 'get', auth: true })
    expect(secureLog.find((x) => x.key === AGENT_RECORD)).toMatchObject({ op: 'set', auth: false })
    const p = posts.at(-1)
    expect(p.action).toMatchObject({ type: 'approveAgent', agentName: 'QWallet', signatureChainId: '0x66eee', hyperliquidChain: 'Mainnet' })
    expect(p.nonce).toBe(p.action.nonce)
    const signer = await recoverAddress({ hash: userDigest('HyperliquidTransaction:ApproveAgent', p.action), signature: p.signature })
    expect(signer).toBe(me.evm.address)
    expect(secure.get(AGENT_RECORD)!.startsWith(p.action.agentAddress + '.')).toBe(true)
    expect(await perps.agentStatus(me.evm.address)).toBe('ready')
  })

  it('orders are signed by the agent, with no fingerprint', async () => {
    secureLog.length = 0
    const r = await perps.trade(me.evm.address, action)
    expect(r.statuses[0]).toMatchObject({ filled: { avgPx: '60000' } })
    expect(secureLog.every((x) => !x.auth)).toBe(true)
    const p = posts.at(-1)
    expect(p.action).toEqual(action)
    expect(p.vaultAddress).toBeNull()
    const signer = await recoverAddress({ hash: l1Digest(p.action, p.nonce, true), signature: p.signature })
    expect(signer.toLowerCase()).toBe(agents[0].address.toLowerCase())
    expect(signer.toLowerCase()).not.toBe(me.evm.address.toLowerCase())
  })

  it('withdraw3 goes to the wallet’s own address, signed by the main key after the fingerprint', async () => {
    secureLog.length = 0
    await perps.withdraw(await wallet.load(), '12.5')
    expect(secureLog.find((x) => x.key === 'qwallet.seed')).toMatchObject({ auth: true })
    const p = posts.at(-1)
    expect(p.action).toMatchObject({ type: 'withdraw3', destination: me.evm.address, amount: '12.5', hyperliquidChain: 'Mainnet' })
    expect(p.nonce).toBe(p.action.time)
    expect(await recoverAddress({ hash: userDigest('HyperliquidTransaction:Withdraw', p.action), signature: p.signature })).toBe(me.evm.address)
    await expect(perps.withdraw(await wallet.load(), '1')).rejects.toThrow(/\$1/)
    expect((await wallet.load()).journal[0]).toMatchObject({ title: 'Withdrawal from Hyperliquid · 12.5 USDC', chain: 'evm' })
  })

  it('an agent Hyperliquid no longer knows asks for approval again', async () => {
    refuse = 'User or API Wallet 0x0000000000000000000000000000000000000001 does not exist.'
    await expect(perps.trade(me.evm.address, action)).rejects.toBeInstanceOf(perps.NoAgent)
    refuse = ''
  })

  it('revoking hands the name to a throwaway address and deletes the key', async () => {
    const old = agents[0].address
    await perps.revokeTrading(await wallet.load())
    expect(posts.at(-1).action).toMatchObject({ type: 'approveAgent', agentName: 'QWallet' })
    expect(agents[0].address).not.toBe(old)
    expect(secure.has(AGENT_RECORD)).toBe(false)
    await expect(perps.trade(me.evm.address, action)).rejects.toBeInstanceOf(perps.NoAgent)
  })

  it('removing the wallet from the phone deletes the agent key', async () => {
    await perps.enableTrading(await wallet.load())
    expect(secure.has(AGENT_RECORD)).toBe(true)
    await wallet.resetWallet()
    expect(secure.has(AGENT_RECORD)).toBe(false)
  })
})
