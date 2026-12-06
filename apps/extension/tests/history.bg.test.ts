// The extension's history (apps/extension/src/background.ts): a site's transaction keeps the site's name and what it
// was, and the Solana transactions read from the chain are kept per address and network mode for the popup to draw at
// once. chrome.* is an in-memory stub, the network a fake; the wallet is the public test phrase and every other key is
// made fresh here. Nothing is sent anywhere.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import * as core from '@qwallet/core'
import { installFakeNet, rpcRoute, type FakeNet, type Methods, type Req } from '../../../packages/core/tests/reliability/helpers/fakeNet'
import { ABANDON, keysOf } from '../../../packages/core/tests/reliability/helpers/phrases'

function chromeStub() {
  const area = (m: Map<string, unknown>) => ({
    get: async (keys?: string | string[] | null) => {
      const ks = keys == null ? [...m.keys()] : typeof keys === 'string' ? [keys] : keys
      return Object.fromEntries(ks.filter((k) => m.has(k)).map((k) => [k, structuredClone(m.get(k))]))
    },
    set: async (o: Record<string, unknown>) => void Object.entries(o).forEach(([k, v]) => m.set(k, structuredClone(v))),
    remove: async (ks: string | string[]) => void [ks].flat().forEach((k) => m.delete(k)),
    clear: async () => m.clear(),
    setAccessLevel: async () => undefined
  })
  // these tests run on test networks; a new install opens on mainnet
  const local = new Map<string, unknown>([['settings', { mainnet: false, mainnetEnabled: false, evmChainId: 11155111 }]])
  const session = new Map<string, unknown>()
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
const fresh = () => core.b58.encode(crypto.getRandomValues(new Uint8Array(32)))
const KLEND = 'KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD'
const ORIGIN = 'https://app.kamino.finance'
const SITE = { id: 'qwallet-test', tab: { id: 7 }, url: ORIGIN + '/lend' }
const RENT = 2_039_280
const hex = (h: string) => Uint8Array.from(h.match(/../g)!, (x) => parseInt(x, 16))
const deposit = Uint8Array.from([...hex(core.anchorDiscriminator('deposit_reserve_liquidity_and_obligation_collateral_v2')), 0, 9, 61, 0, 0, 0, 0, 0])
const wire = (lamports: number) => ({ lamports, owner: core.SYSTEM_PROGRAM, executable: false, rentEpoch: 0, space: 0, data: ['', 'base64'] })

const sent: string[] = []
const incoming = fresh()
const sender = fresh()
const parsedTx = (sig: string) =>
  sig === sent[0]
    ? {
        blockTime: 1_763_100_000,
        transaction: { message: { accountKeys: [{ pubkey: me.sol.address, signer: true }, { pubkey: fresh() }, { pubkey: KLEND }], instructions: [{ programId: KLEND, accounts: [], data: core.b58.encode(deposit) }] } },
        meta: { err: null, fee: 5000, preBalances: [3_000_000_000, 0, 1], postBalances: [3_000_000_000 - 5000 - RENT, RENT, 1], preTokenBalances: [], postTokenBalances: [] }
      }
    : {
        blockTime: 1_763_000_000,
        transaction: { message: { accountKeys: [{ pubkey: sender, signer: true }, { pubkey: me.sol.address }], instructions: [{ programId: core.SYSTEM_PROGRAM, program: 'system', parsed: { type: 'transfer', info: { source: sender, destination: me.sol.address, lamports: 500_000_000 } } }] } },
        meta: { err: null, fee: 5000, preBalances: [1_000_000_000, 0], postBalances: [499_995_000, 500_000_000], preTokenBalances: [], postTokenBalances: [] }
      }
const sol: Methods = {
  getMultipleAccounts: ([keys]) => ({ context: { slot: 1 }, value: keys.map((k: string) => (k === me.sol.address ? wire(3_000_000_000) : null)) }),
  simulateTransaction: ([, cfg]) => ({ context: { slot: 1 }, value: { err: null, logs: [], unitsConsumed: 40_000, accounts: cfg.accounts.addresses.map((k: string) => (k === me.sol.address ? wire(3_000_000_000 - 5000 - RENT) : null)) } }),
  getFeeForMessage: () => ({ context: { slot: 1 }, value: 5000 }),
  sendTransaction: ([tx]) => {
    const sig = core.b58.encode(core.parseTransaction(core.fromB64(tx)).signatures[0])
    sent.push(sig)
    return sig
  },
  getSignatureStatuses: () => ({ context: { slot: 1 }, value: [{ confirmationStatus: 'confirmed', err: null }] }),
  getBlockHeight: () => 10,
  getSignaturesForAddress: ([a]) => (a === me.sol.address ? [...sent, incoming].map((signature) => ({ signature, blockTime: parsedTx(signature).blockTime, err: null })) : []),
  getTokenAccountsByOwner: () => ({ context: { slot: 1 }, value: [] }),
  getTransaction: ([sig]) => parsedTx(sig)
}
const network = (r: Req) => (r.url.startsWith('https://api.devnet.solana.com') ? rpcRoute(sol)(r) : undefined)

let fake: FakeNet
let x: ReturnType<typeof chromeStub>
beforeAll(async () => {
  fake = installFakeNet(network)
  x = chromeStub()
  vi.stubGlobal('chrome', x.chrome)
  const e = core.entropyFromWords(ABANDON.split(' '))
  const extra = Object.fromEntries(core.EXTRA_CHAINS.map((c) => [c, { main: core.extraAddress(me.extra, c, false), test: core.extraAddress(me.extra, c, true) }]))
  x.local.set('accounts', [{ index: 0, name: 'Wallet 1', sol: me.sol.address, evm: me.evm.address, extra }])
  x.local.set('active', 0)
  x.local.set('sites', { [ORIGIN]: { solana: true, at: 1 } })
  x.session.set('entropy', core.toB64(e))
  x.session.set('until', Date.now() + 3_600_000)
  await import('../src/background')
})
afterAll(async () => {
  await new Promise((r) => setTimeout(r, 1500))
  fake.restore()
  vi.unstubAllGlobals()
})

describe('extension history', () => {
  it('a Kamino deposit asked by its site is kept with the site name and "Kamino: deposit"', async () => {
    const msg = core.compileMessage(me.sol.address, [{ programId: KLEND, keys: [{ pubkey: me.sol.address, isSigner: true, isWritable: true }, { pubkey: fresh(), isSigner: false, isWritable: true }], data: deposit }], fresh())
    const tx = core.toB64(core.serializeTransaction([new Uint8Array(64)], msg))
    const n = x.windows.length
    const site = x.send({ type: 'dapp', chain: 'solana', method: 'signAndSendTransaction', params: { transaction: tx } }, SITE)
    for (let i = 0; i < 200 && x.windows.length === n; i++) await new Promise((r) => setTimeout(r, 25))
    const id = x.windows.at(-1)!.split('#/approve/')[1]
    expect((await x.send({ type: 'confirm', id })).ok).toBe(true)
    expect((await site).ok).toBe(true)
    const j = (x.local.get('journal') as core.JournalLike[])[0]
    expect(j).toMatchObject({ kind: 'dapp', origin: ORIGIN, siteName: 'Kamino', label: 'Kamino: deposit', protocol: 'Kamino', changes: [{ symbol: 'SOL', amount: '-0.00203928' }], hash: sent[0] })
    expect(core.activityText(j).site).toBe('Kamino · app.kamino.finance')
  })

  it('the popup gets the kept list at once and the chain read behind it; the list is kept per address and mode', async () => {
    expect((await x.send({ type: 'history' })).result).toEqual([])
    const fresh1 = (await x.send({ type: 'history:refresh' })).result as core.ChainTx[]
    expect(fresh1.map((c) => c.title)).toEqual(['Kamino: deposit', 'Received'])
    expect(x.local.get(`history:test:${me.sol.address}`)).toEqual(fresh1)
    expect((await x.send({ type: 'history' })).result).toEqual(fresh1)
    const reads = fake.hits('devnet', 'getTransaction').length
    await x.send({ type: 'history:refresh', force: true })
    expect(fake.hits('devnet', 'getTransaction')).toHaveLength(reads)
    // a website cannot read it
    expect((await x.send({ type: 'history' }, SITE)).ok).toBe(false)
  })
})
