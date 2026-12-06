// The Android history: a site's transaction keeps the site and what it was (dapp.ts), and the Solana transactions
// read from the chain are kept per address and network mode and drawn at once next time (wallet.ts). The wallet is
// the public test phrase; every other key is made fresh in the test; the network is a fake. Nothing is sent anywhere.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import * as core from '@qwallet/core'
import { installFakeNet, rpcRoute, type FakeNet, type Methods } from '../../../packages/core/tests/reliability/helpers/fakeNet'
import { ABANDON, keysOf } from '../../../packages/core/tests/reliability/helpers/phrases'
import type { SiteRequest } from '../src/dapp'

const storage = new Map<string, string>()
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: async (k: string) => storage.get(k) ?? null,
    setItem: async (k: string, v: string) => void storage.set(k, v),
    removeItem: async (k: string) => void storage.delete(k),
    getAllKeys: async () => [...storage.keys()],
    multiRemove: async (ks: string[]) => ks.forEach((k) => storage.delete(k))
  }
}))
const secure = new Map<string, string>()
vi.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 1,
  getItemAsync: async (k: string) => secure.get(k) ?? null,
  setItemAsync: async (k: string, v: string) => void secure.set(k, v),
  deleteItemAsync: async (k: string) => void secure.delete(k)
}))
vi.mock('expo-local-authentication', () => ({ authenticateAsync: async () => ({ success: true }), hasHardwareAsync: async () => true, isEnrolledAsync: async () => true }))

const me = keysOf(ABANDON, 0)
const fresh = () => core.b58.encode(crypto.getRandomValues(new Uint8Array(32)))
const KLEND = 'KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD'
const SITE = 'https://app.kamino.finance'
const RENT = 2_039_280
const hex = (h: string) => Uint8Array.from(h.match(/../g)!, (x) => parseInt(x, 16))
const deposit = Uint8Array.from([...hex(core.anchorDiscriminator('deposit_reserve_liquidity_and_obligation_collateral_v2')), 0, 9, 61, 0, 0, 0, 0, 0])
const wire = (lamports: number) => ({ lamports, owner: core.SYSTEM_PROGRAM, executable: false, rentEpoch: 0, space: 0, data: ['', 'base64'] })

// the chain as the history reads it: the site's deposit and an older transfer someone sent
const depositSig = { v: '' }
const olderSig = fresh()
const sender = fresh()
const parsed = (sig: string) =>
  sig === depositSig.v
    ? {
        blockTime: 1_763_100_000,
        transaction: { message: { accountKeys: [{ pubkey: me.sol.address, signer: true }, { pubkey: fresh() }, { pubkey: KLEND }], instructions: [{ programId: KLEND, accounts: [], data: core.b58.encode(deposit) }] } },
        meta: { err: null, fee: 5000, preBalances: [1_000_000_000, 0, 1], postBalances: [1_000_000_000 - 5000 - RENT, RENT, 1], preTokenBalances: [], postTokenBalances: [] }
      }
    : {
        blockTime: 1_763_000_000,
        transaction: { message: { accountKeys: [{ pubkey: sender, signer: true }, { pubkey: me.sol.address }], instructions: [{ programId: core.SYSTEM_PROGRAM, program: 'system', parsed: { type: 'transfer', info: { source: sender, destination: me.sol.address, lamports: 1_000_000_000 } } }] } },
        meta: { err: null, fee: 5000, preBalances: [3_000_000_000, 0], postBalances: [1_999_995_000, 1_000_000_000], preTokenBalances: [], postTokenBalances: [] }
      }
let getTransaction = 0
const devnet: Methods = {
  getMultipleAccounts: ([keys]) => ({ context: { slot: 1 }, value: keys.map((k: string) => (k === me.sol.address ? wire(1_000_000_000) : null)) }),
  simulateTransaction: ([, cfg]) => ({ context: { slot: 1 }, value: { err: null, logs: [], unitsConsumed: 40_000, accounts: cfg.accounts.addresses.map((k: string) => (k === me.sol.address ? wire(1_000_000_000 - 5000 - RENT) : null)) } }),
  getFeeForMessage: () => ({ context: { slot: 1 }, value: 5000 }),
  sendTransaction: ([tx]) => (depositSig.v = core.b58.encode(core.parseTransaction(core.fromB64(tx)).signatures[0])),
  getSignatureStatuses: () => ({ context: { slot: 1 }, value: [{ confirmationStatus: 'confirmed', err: null }] }),
  getBlockHeight: () => 10,
  getSignaturesForAddress: ([a]) => (a === me.sol.address ? [depositSig.v, olderSig].filter(Boolean).map((signature) => ({ signature, blockTime: parsed(signature).blockTime, err: null })) : []),
  getTokenAccountsByOwner: () => ({ context: { slot: 1 }, value: [] }),
  getTransaction: ([sig]) => (getTransaction++, parsed(sig))
}

let fake: FakeNet
let wallet: typeof import('../src/wallet')
let dapp: typeof import('../src/dapp')
beforeAll(async () => {
  fake = installFakeNet((r) => (r.url.startsWith('https://api.devnet.solana.com') ? rpcRoute(devnet)(r) : undefined))
  const e = core.entropyFromWords(ABANDON.split(' '))
  secure.set('qwallet.seed', `${core.toB64(e)}.${core.toB64(core.seedFromEntropy(e))}`)
  const extra = Object.fromEntries(core.EXTRA_CHAINS.map((c) => [c, { main: core.extraAddress(me.extra, c, false), test: core.extraAddress(me.extra, c, true) }]))
  const row = { index: 0, name: 'Wallet 1', sol: me.sol.address, evm: me.evm.address, extra, tonPub: '' }
  storage.set('qwallet.state', JSON.stringify({ sol: me.sol.address, evm: me.evm.address, extra, accounts: [row], active: 0, settings: { mainnet: false, mainnetEnabled: false, limits: {}, customChains: [], hiddenChains: [], hiddenFamilies: [], appLock: 5, uiScale: 1, hideSmall: false }, book: [], journal: [], sites: { [SITE]: { solana: true, at: 1 } } }))
  wallet = await import('../src/wallet')
  dapp = await import('../src/dapp')
  await wallet.load()
})
afterAll(async () => {
  await new Promise((r) => setTimeout(r, 1200))
  fake.restore()
})

describe('history on Android', () => {
  it('a Kamino deposit from the in-app browser is kept with the site, what it was and what it moved', async () => {
    const msg = core.compileMessage(me.sol.address, [{ programId: KLEND, keys: [{ pubkey: me.sol.address, isSigner: true, isWritable: true }, { pubkey: fresh(), isSigner: false, isWritable: true }], data: deposit }], fresh())
    const tx = core.toB64(core.serializeTransaction([new Uint8Array(64)], msg))
    const asked: SiteRequest[] = []
    const r = (await dapp.dappRequest(SITE, 'solana', 'signAndSendTransaction', { transaction: tx }, async (q) => (asked.push(q), true), () => undefined)) as { signature: string }
    expect(r.signature).toBe(depositSig.v)
    expect(asked[0].changes).toEqual([{ symbol: 'SOL', amount: '-0.00203928' }])
    const j = (await wallet.load()).journal[0]
    expect(j).toMatchObject({ kind: 'dapp', origin: SITE, siteName: 'Kamino', label: 'Kamino: deposit', protocol: 'Kamino', changes: [{ symbol: 'SOL', amount: '-0.00203928' }], hash: depositSig.v })
    expect(core.activityText(j)).toEqual({ title: 'Kamino: deposit', flow: '0.00203 SOL to Kamino', site: 'Kamino · app.kamino.finance' })
  })

  it('reads the chain once, keeps the list per address and mode, and next time draws it from storage', async () => {
    const s = await wallet.load()
    expect(wallet.peekHistory(s)).toBeUndefined()
    const list = await wallet.refreshHistory(s, true)
    expect(getTransaction).toBe(2)
    expect(list.map((c) => c.title)).toEqual(['Kamino: deposit', 'Received'])
    expect(JSON.parse(storage.get(`qwallet.history.test.${me.sol.address}`)!)).toHaveLength(2)
    expect(wallet.peekHistory(s)).toBe(list)
    // within 20 s the tab does not ask again; a pull does, and only for what is new
    expect(await wallet.refreshHistory(s)).toBe(list)
    await wallet.refreshHistory(s, true)
    expect(getTransaction).toBe(2)
    // the journal row and the chain row of the deposit are one row, the older transfer comes after it
    const rows = core.mergeActivity(s.journal, list)
    expect(rows.map((x) => (x.j ? 'journal' : x.c!.title))).toEqual(['journal', 'Received'])
    expect(core.activityText(undefined, rows[1].c).flow).toBe('+1 SOL')
  })

  it('removing the wallet removes its kept history', async () => {
    await wallet.resetWallet()
    expect([...storage.keys()].some((k) => k.startsWith('qwallet.history.'))).toBe(false)
  })
})
