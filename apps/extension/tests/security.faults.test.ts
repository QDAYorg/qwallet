// The extension's background with the security hooks: a site on the phishing list is refused before anything else
// (one warning window, no connection), other sites are unaffected, names are checked against the coin's network and
// tokens added by address are validated. chrome.* is an in-memory stub; no real network, no windows.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import * as core from '@qwallet/core'
import { installFakeNet, json, rpcRoute, type FakeNet } from '../../../packages/core/tests/reliability/helpers/fakeNet'
import { ABANDON, keysOf } from '../../../packages/core/tests/reliability/helpers/phrases'

function chromeStub() {
  // these tests run on test networks; a new install opens on mainnet
  const local = new Map<string, unknown>([['settings', { mainnet: false, mainnetEnabled: false, evmChainId: 11155111 }]])
  const session = new Map<string, unknown>()
  const area = (m: Map<string, unknown>) => ({
    get: async (keys?: string | string[] | null) => {
      const ks = keys == null ? [...m.keys()] : typeof keys === 'string' ? [keys] : keys
      return Object.fromEntries(ks.filter((k) => m.has(k)).map((k) => [k, structuredClone(m.get(k))]))
    },
    set: async (o: Record<string, unknown>) => void Object.entries(o).forEach(([k, v]) => m.set(k, structuredClone(v))),
    remove: async (ks: string | string[]) => void [ks].flat().forEach((k) => m.delete(k)),
    setAccessLevel: async () => undefined
  })
  const windows: string[] = []
  let listener: (m: unknown, sender: unknown, reply: (r: any) => void) => void = () => undefined
  const chrome = {
    storage: { local: area(local), session: area(session) },
    alarms: { create: async () => undefined, clear: async () => true, onAlarm: { addListener: () => undefined } },
    runtime: { id: 'qwallet-test', getURL: (p: string) => 'chrome-extension://qwallet-test/' + p, onMessage: { addListener: (f: typeof listener) => (listener = f) }, sendMessage: async () => undefined },
    tabs: { query: async () => [], sendMessage: async () => undefined },
    windows: { create: async (o: { url: string }) => (windows.push(o.url), { id: windows.length }), update: async () => undefined, remove: async () => undefined, onRemoved: { addListener: () => undefined } }
  }
  const POPUP = { id: 'qwallet-test', url: 'chrome-extension://qwallet-test/popup.html' }
  const send = (msg: Record<string, unknown>, sender: object = POPUP): Promise<{ ok: boolean; result?: any; error?: string; code?: number }> => new Promise((resolve) => listener(msg, sender, resolve))
  return { chrome, local, session, windows, send }
}

const me = keysOf(ABANDON, 0)
let fake: FakeNet
let x: ReturnType<typeof chromeStub>
const site = (url: string) => ({ id: 'qwallet-test', tab: { id: 3, windowId: 1 }, url })

beforeAll(async () => {
  fake = installFakeNet((r) =>
    r.url.startsWith('https://ethereum-sepolia-rpc.publicnode.com') || r.url.startsWith('https://sepolia.drpc.org')
      ? rpcRoute({ eth_chainId: () => '0xaa36a7', eth_getCode: () => '0x' })(r)
      : r.url.startsWith('https://coins.llama.fi/')
        ? json({ coins: {} })
        : undefined
  )
  x = chromeStub()
  vi.stubGlobal('chrome', x.chrome)
  // a fresh list in storage, as the daily fetch leaves it
  const list = core.buildPhishList({ blocklist: ['evil-uniswap.app', ...Array.from({ length: 50 }, (_, i) => `d${i}.top`)], allowlist: ['metamask.io'], fuzzylist: ['metamask.io'], tolerance: 1 })
  await core.savePhishList({ get: async (k) => (x.local.get(k) as string) ?? null, set: async (k, v) => void x.local.set(k, v) }, list)
  const extra = Object.fromEntries(core.EXTRA_CHAINS.map((c) => [c, { main: core.extraAddress(me.extra, c, false), test: core.extraAddress(me.extra, c, true) }]))
  x.local.set('accounts', [{ index: 0, name: 'Wallet 1', sol: me.sol.address, evm: me.evm.address, extra }])
  x.local.set('active', 0)
  x.local.set('settings', { mainnet: false, mainnetEnabled: false, evmChainId: 11155111, hiddenChains: core.EVM_CHAINS.filter((c) => c.testnet && c.id !== 11155111).map((c) => c.id) })
  x.local.set('sites', { 'https://evil-uniswap.app': { evm: true, at: 1 } })
  x.session.set('entropy', core.toB64(core.entropyFromWords(ABANDON.split(' '))))
  x.session.set('until', Date.now() + 3_600_000)
  await import('../src/background')
})
afterAll(() => {
  fake.restore()
  vi.unstubAllGlobals()
})

describe('phishing list in front of website requests', () => {
  it('a listed site (and its subdomains) is refused with 4100 and one warning window; a connected one too', async () => {
    const r = await x.send({ type: 'dapp', chain: 'evm', method: 'eth_requestAccounts', params: [] }, site('https://evil-uniswap.app/claim'))
    expect(r).toMatchObject({ ok: false, code: 4100 })
    expect(r.error).toMatch(/phishing/)
    await new Promise((res) => setTimeout(res, 20))
    expect(x.windows).toHaveLength(1)
    expect(x.windows[0]).toMatch(/approve\//)
    // the warning is a blocked preview: nothing to confirm
    const id = x.windows[0].split('approve/')[1]
    const p = (await x.send({ type: 'pending', id })).result
    expect(p).toMatchObject({ level: 'block', title: 'Phishing site', origin: 'https://evil-uniswap.app' })
    expect(p.flags[0].message).toMatch(/evil-uniswap\.app is on the phishing lists/)
    const c = await x.send({ type: 'confirm', id })
    expect(c.ok).toBe(false)
    // more requests within the minute: refused without more windows; even plain reads and accounts of a connected site
    for (const method of ['personal_sign', 'eth_accounts', 'eth_chainId']) {
      const again = await x.send({ type: 'dapp', chain: 'evm', method, params: [] }, site('https://app.evil-uniswap.app/'))
      expect(again, method).toMatchObject({ ok: false, code: 4100 })
    }
    expect(x.windows).toHaveLength(1)
    const sol = await x.send({ type: 'dapp', chain: 'solana', method: 'connect', params: {} }, site('https://d7.top/'))
    expect(sol).toMatchObject({ ok: false, code: 4100 })
  })

  it('a look-alike of a protected name is refused; the real one and unlisted sites work as before', async () => {
    expect(await x.send({ type: 'dapp', chain: 'evm', method: 'eth_chainId', params: [] }, site('https://metamusk.io/'))).toMatchObject({ ok: false, code: 4100 })
    expect(await x.send({ type: 'dapp', chain: 'evm', method: 'eth_chainId', params: [] }, site('https://metamask.io/'))).toEqual({ ok: true, result: '0xaa36a7' })
    expect(await x.send({ type: 'dapp', chain: 'evm', method: 'eth_chainId', params: [] }, site('https://app.uniswap.org/'))).toEqual({ ok: true, result: '0xaa36a7' })
  })
})

describe('popup commands', () => {
  it('a name of another network is refused with a clear message, before any lookup', async () => {
    const before = fake.log.length
    expect(await x.send({ type: 'resolveName', input: 'toly.sol', chain: 'evm' })).toMatchObject({ ok: false, error: expect.stringMatching(/Solana/) })
    expect(await x.send({ type: 'prepareSend', chain: 'evm', asset: 'native', amount: '0.01', to: 'foundation.ton' })).toMatchObject({ ok: false, error: expect.stringMatching(/TON/) })
    expect(fake.log.length).toBe(before)
  })

  it('a token is added only when the address is a contract on that chain', async () => {
    expect(await x.send({ type: 'tokens:add', chainId: 11155111, address: 'not-an-address' })).toMatchObject({ ok: false, error: expect.stringMatching(/0x followed by 40/) })
    expect(await x.send({ type: 'tokens:add', chainId: 11155111, address: '0x' + '12'.repeat(20) })).toMatchObject({ ok: false, error: expect.stringMatching(/no contract at this address/) })
    expect(await x.send({ type: 'tokens:add', chainId: 424242, address: '0x' + '12'.repeat(20) })).toMatchObject({ ok: false, error: 'Unknown network' })
    expect((await x.send({ type: 'tokens:list' })).result).toEqual({})
  })

  it('a revoke for a malformed approval is refused', async () => {
    expect(await x.send({ type: 'approvals:revoke', row: { chainId: 11155111, kind: 'erc20', token: '0x123', spender: '0x' + '1'.repeat(40) } })).toMatchObject({ ok: false, error: 'Invalid approval' })
  })
})
