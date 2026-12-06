// A second phrase on Android ("Import phrase", src/wallets.ts, keystore.ts, wallet.ts) and every wallet's keys and phrase
// (wallet menu, "Private key" and "Recovery phrase"). Secure storage is an in-memory stub that records whether each
// read and write asked for the fingerprint; the Solana node is a fake. The main phrase is the public test phrase
// "abandon … about"; the other phrases are generated for this run and never funded. Nothing leaves the machine.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { ed25519 } from '@noble/curves/ed25519.js'
import * as core from '@qwallet/core'
import { installFakeNet, rpcRoute, type FakeNet, type Methods } from '../../../packages/core/tests/reliability/helpers/fakeNet'
import { ABANDON, keysOf } from '../../../packages/core/tests/reliability/helpers/phrases'

const storage = new Map<string, string>()
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: async (k: string) => storage.get(k) ?? null, setItem: async (k: string, v: string) => void storage.set(k, v), removeItem: async (k: string) => void storage.delete(k) }
}))
const secure = new Map<string, string>()
const secureLog: { op: string; key: string; auth: boolean }[] = []
let refuseNextSave = false
vi.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 1,
  getItemAsync: async (k: string, o?: { requireAuthentication?: boolean }) => (secureLog.push({ op: 'get', key: k, auth: !!o?.requireAuthentication }), secure.get(k) ?? null),
  setItemAsync: async (k: string, v: string, o?: { requireAuthentication?: boolean }) => {
    secureLog.push({ op: 'set', key: k, auth: !!o?.requireAuthentication })
    // the person closes the fingerprint prompt
    if (refuseNextSave) throw ((refuseNextSave = false), new Error('User canceled the authentication'))
    secure.set(k, v)
  },
  deleteItemAsync: async (k: string) => (secureLog.push({ op: 'delete', key: k, auth: false }), void secure.delete(k))
}))
vi.mock('expo-local-authentication', () => ({ authenticateAsync: async () => ({ success: true }), hasHardwareAsync: async () => true, isEnrolledAsync: async () => true }))

const me = keysOf(ABANDON, 0)
// throwaway phrases made for this run
const OTHER_E = core.newEntropy() // 24 words
const OTHER = core.words(OTHER_E)
const THIRD_E = crypto.getRandomValues(new Uint8Array(16)) // 12 words
const FOURTH_E = crypto.getRandomValues(new Uint8Array(16))
const other = (n: number) => core.deriveKeys(OTHER_E, n)
const o0 = other(0)
const o1 = other(1)
const ID = o0.sol.address
const RECORD = `qwallet.phrase.${ID}`
const SOL = 1_000_000_000
const hexOf = core.toHex
const addresses = (r: { sol: string; evm: string; extra: any; tonPub: string }) => ({ sol: r.sol, evm: r.evm, extra: r.extra, tonPub: r.tonPub })
const extraOf = (k: core.Keys) => Object.fromEntries(core.EXTRA_CHAINS.map((c) => [c, { main: core.extraAddress(k.extra, c, false), test: core.extraAddress(k.extra, c, true) }]))
const expected = (k: core.Keys) => ({ sol: k.sol.address, evm: k.evm.address, extra: extraOf(k), tonPub: hexOf(k.extra.ton.pub) })

// a devnet node that knows the added phrase's first wallet and answers what a SOL transfer needs
const chain: Record<string, { lamports: number; owner: string }> = { [o0.sol.address]: { lamports: 5 * SOL, owner: core.SYSTEM_PROGRAM } }
const wire = (a?: { lamports: number; owner: string }) => (a ? { lamports: a.lamports, owner: a.owner, executable: false, rentEpoch: 0, space: 0, data: ['', 'base64'] } : null)
function after(txB64: string) {
  const out = structuredClone(chain)
  const m = core.decodeMessage(core.parseTransaction(core.fromB64(txB64)).message)
  out[m.accountKeys[0]] = { ...out[m.accountKeys[0]], lamports: out[m.accountKeys[0]].lamports - 5000 }
  for (const ins of m.instructions) {
    if (m.accountKeys[ins.programIdIndex] !== core.SYSTEM_PROGRAM || core.readU32(ins.data, 0) !== 2) continue
    const lamports = Number(core.readU64(ins.data, 4))
    const [from, to] = [m.accountKeys[ins.accounts[0]], m.accountKeys[ins.accounts[1]]]
    out[from] = { ...out[from], lamports: out[from].lamports - lamports }
    out[to] = { lamports: (out[to]?.lamports ?? 0) + lamports, owner: core.SYSTEM_PROGRAM }
  }
  return out
}
const devnet: Methods = {
  getBalance: ([a]) => ({ context: { slot: 1 }, value: chain[a]?.lamports ?? 0 }),
  getAccountInfo: ([k]) => ({ context: { slot: 1 }, value: wire(chain[k]) }),
  getMultipleAccounts: ([keys]) => ({ context: { slot: 1 }, value: keys.map((k: string) => wire(chain[k])) }),
  getMinimumBalanceForRentExemption: () => 890_880,
  getLatestBlockhash: () => ({ context: { slot: 1 }, value: { blockhash: core.b58.encode(new Uint8Array(32).fill(9)), lastValidBlockHeight: 1000 } }),
  getFeeForMessage: () => ({ context: { slot: 1 }, value: 5000 }),
  getRecentPrioritizationFees: () => [],
  simulateTransaction: ([tx, cfg]) => {
    const a = after(tx)
    return { context: { slot: 1 }, value: { err: null, logs: [], unitsConsumed: 300, accounts: cfg?.accounts ? cfg.accounts.addresses.map((k: string) => wire(a[k])) : null } }
  },
  sendTransaction: ([tx]) => core.b58.encode(core.parseTransaction(core.fromB64(tx)).signatures[0]),
  getSignatureStatuses: () => ({ context: { slot: 1 }, value: [{ confirmationStatus: 'confirmed', err: null }] }),
  getBlockHeight: () => 10
}

let fake: FakeNet
let wallet: typeof import('../src/wallet')
let wallets: typeof import('../src/wallets')
let dapp: typeof import('../src/dapp')
beforeAll(async () => {
  fake = installFakeNet((r) => (r.url.startsWith('https://api.devnet.solana.com') ? rpcRoute(devnet)(r) : undefined))
  const e = core.entropyFromWords(ABANDON.split(' '))
  secure.set('qwallet.seed', `${core.toB64(e)}.${core.toB64(core.seedFromEntropy(e))}`)
  const row = { index: 0, name: 'Wallet 1', ...expected(me) }
  storage.set('qwallet.state', JSON.stringify({ sol: me.sol.address, evm: me.evm.address, extra: row.extra, accounts: [row], active: 0, settings: { mainnet: false, mainnetEnabled: false, limits: {}, customChains: [], hiddenChains: [], hiddenFamilies: [], appLock: 5, uiScale: 1, hideSmall: false }, book: [], journal: [], sites: { 'https://site.example': { solana: true, evm: true, at: 1 } } }))
  wallet = await import('../src/wallet')
  wallets = await import('../src/wallets')
  dapp = await import('../src/dapp')
  await wallet.load()
})
afterAll(async () => {
  await new Promise((r) => setTimeout(r, 1200))
  fake.restore()
})

/** Nothing secret of these keys or phrases is in plain storage. */
function plainHolds(...k: core.Keys[]) {
  const plain = [...storage.values()].join('\n')
  const found: string[] = []
  for (const x of k) for (const s of [hexOf(x.sol.key), hexOf(x.evm.key), hexOf(x.extra.tron.key), hexOf(x.extra.ton.key), core.exportPrivateKey('solana', x.sol.key)]) if (plain.includes(s)) found.push(s.slice(0, 6))
  for (const s of [OTHER.slice(0, 3).join(' '), core.toB64(OTHER_E), core.toB64(core.seedFromEntropy(OTHER_E))]) if (plain.includes(s)) found.push(s.slice(0, 6))
  return found
}

describe('"Import phrase": another phrase, all networks', () => {
  it('adds wallet 1 of the phrase, pasted untidily, with the same addresses as a wallet on the main phrase', async () => {
    secureLog.length = 0
    const typed = '  ' + OTHER.map((w, i) => (i % 6 === 5 ? w.toUpperCase() + '\n' : `${w}  `)).join('') + '\n'
    const s = await wallets.importPhraseAccount(typed, '')
    const row = s.accounts!.find((a) => a.index === s.active)!
    expect(row).toMatchObject({ index: core.EXTERNAL_BASE, name: 'Other phrase', kind: 'seed', phrase: { id: ID, account: 0 } })
    // the very derivation the main phrase uses (deriveKeysFromSeed and the same row builder), every network and mode
    expect(addresses(row)).toEqual(expected(o0))
    expect(addresses(row)).toEqual(addresses(wallet.rowOf(core.deriveKeysFromSeed(core.seedFromEntropy(OTHER_E), 0), '')))
    expect(s).toMatchObject({ sol: o0.sol.address, evm: o0.evm.address, phrases: [ID] })
  })

  it('the phrase is saved under the fingerprint in its own record, never in plain storage', async () => {
    expect(secureLog).toEqual([{ op: 'set', key: RECORD, auth: true }])
    expect(secure.get(RECORD)!.split('.')[0]).toBe(core.toB64(OTHER_E))
    expect(secure.get('qwallet.seed')).toBeDefined() // the main phrase is untouched
    expect(plainHolds(o0, o1)).toEqual([])
  })

  it('signs with its own record only: its keys, its number on the list, wiped afterwards', async () => {
    secureLog.length = 0
    let seen: core.Keys | null = null
    const got = await wallet.withKeys('Sign', async (k) => ((seen = k), [k.sol.address, k.evm.address, k.extra.tron.address, k.account]))
    expect(got).toEqual([o0.sol.address, o0.evm.address, o0.extra.tron.address, core.EXTERNAL_BASE])
    expect(secureLog).toEqual([{ op: 'get', key: RECORD, auth: true }])
    const k = seen! as core.Keys
    for (const b of [k.sol.key, k.evm.key, k.extra.tron.key, k.extra.ton.key, k.extra.btcMain.key, k.extra.zecTest.key]) expect(b.every((x) => x === 0)).toBe(true)
    const s = await wallet.load()
    for (const c of ['solana', 'evm', 'bitcoin', 'tron', 'ton', 'zcash']) expect(core.signRefusal(wallet.activeRow(s), c)).toBeNull()
  })

  it('a SOL transfer from it: preview, fingerprint of its record, signature by its key, history under its number', async () => {
    const s = await wallet.load()
    const sol = { chain: 'solana', chainName: 'Solana', id: 'SOL', symbol: 'SOL', decimals: 9, amount: String(5 * SOL), ui: '5' } as const
    const p = await wallet.prepareSend(s, sol, '0.5', me.sol.address)
    expect(p.level).not.toBe('block')
    const sends = fake.hits('devnet', 'sendTransaction').length
    secureLog.length = 0
    const e = await wallet.confirm(p.id)
    expect(secureLog).toEqual([{ op: 'get', key: RECORD, auth: true }])
    expect(e).toMatchObject({ kind: 'send', account: core.EXTERNAL_BASE, chain: 'solana', status: 'sent' })
    const tx = fake.hits('devnet', 'sendTransaction')[sends].json.params[0]
    const { signatures, message } = core.parseTransaction(core.fromB64(tx))
    expect(ed25519.verify(signatures[0], message, o0.sol.pub)).toBe(true)
  })

  it('a site connected in the browser gets a signature by its key', async () => {
    const msg = new TextEncoder().encode('QWallet test message')
    secureLog.length = 0
    const r = (await dapp.dappRequest('https://site.example', 'solana', 'signMessage', { message: core.toB64(msg) }, async () => true, () => undefined)) as { signature: string }
    expect(ed25519.verify(core.fromB64(r.signature), msg, o0.sol.pub)).toBe(true)
    expect(secureLog).toEqual([{ op: 'get', key: RECORD, auth: true }])
  })

  it('"New from this phrase": wallet 2 of the same phrase, on the main-phrase paths, from the same record', async () => {
    secureLog.length = 0
    const s = await wallets.addPhraseAccount(core.EXTERNAL_BASE)
    const row = s.accounts!.find((a) => a.index === s.active)!
    expect(row).toMatchObject({ kind: 'seed', phrase: { id: ID, account: 1 }, name: 'Other phrase #2' })
    expect(row.index).toBeGreaterThan(core.EXTERNAL_BASE)
    expect(addresses(row)).toEqual(expected(o1))
    expect(secureLog).toEqual([{ op: 'get', key: RECORD, auth: true }])
    // a wallet on the main phrase, made the usual way, is account 1 of that phrase on the same paths
    expect(addresses(wallet.rowOf(keysOf(ABANDON, 1), ''))).toEqual(expected(keysOf(ABANDON, 1)))
  })
})

describe('"Import phrase": refusals', () => {
  it('the main phrase, typed again', async () => {
    secureLog.length = 0
    await expect(wallets.importPhraseAccount(ABANDON.toUpperCase(), '')).rejects.toThrow('This is the phrase of this same wallet: use "New from phrase"')
    expect(secureLog.filter((x) => x.op === 'set')).toEqual([])
  })
  it('a phrase already added', async () => {
    await expect(wallets.importPhraseAccount(OTHER.join(' '), 'Once more')).rejects.toThrow('This phrase is already added: "Other phrase"')
  })
  it('a phrase whose address is already on the list (here as an imported key)', async () => {
    const t = core.deriveKeys(THIRD_E, 0)
    await wallets.importKeyAccount(hexOf(t.evm.key), '')
    secureLog.length = 0
    await expect(wallets.importPhraseAccount(core.words(THIRD_E).join(' '), '')).rejects.toThrow('An address from this phrase is already in the list: "EVM key". Remove that wallet, then add the phrase')
    expect(secureLog).toEqual([])
    expect((await wallet.load()).phrases).toEqual([ID])
  })
  it('words that are not a phrase, with what is wrong', async () => {
    const w = ABANDON.split(' ')
    await expect(wallets.importPhraseAccount('abandon abandon', '')).rejects.toThrow('The phrase needs 12 or 24 words, this one has 2')
    await expect(wallets.importPhraseAccount([...w.slice(0, 11), 'abuot'].join(' '), '')).rejects.toThrow('Word 12 is not in the BIP39 list: check its spelling')
    await expect(wallets.importPhraseAccount(Array(12).fill('abandon').join(' '), '')).rejects.toThrow(/does not check out/)
    expect(secureLog.filter((x) => x.op === 'set')).toEqual([])
  })
})

describe('keys and phrase of every wallet (fingerprint each time)', () => {
  const by = (l: core.ExportedKey[]) => Object.fromEntries(l.map((k) => [k.network, k.key]))
  it('a wallet on the main phrase: every network, Bitcoin and Zcash in the current mode', async () => {
    secureLog.length = 0
    const test = by(await wallets.revealWalletKeys(0))
    expect(secureLog).toEqual([{ op: 'get', key: 'qwallet.seed', auth: true }])
    expect(test).toEqual({ solana: core.exportPrivateKey('solana', me.sol.key), evm: '0x1ab42cc412b618bdea3a599e3c9bae199ebf030895b039e9db1e30dafb12b727', bitcoin: core.wif(me.extra.btcTest.key, true), tron: 'b5a4cea271ff424d7c31dc12a3e43e401df7a40d7412a15750f3f0b6b5449a28', ton: hexOf(me.extra.ton.key), zcash: core.wif(me.extra.zecTest.key, true) })
    await wallet.update((x) => void (x.settings.mainnet = true))
    const main = by(await wallets.revealWalletKeys(0))
    await wallet.update((x) => void (x.settings.mainnet = false))
    expect(main.bitcoin).toBe('KyZpNDKnfs94vbrwhJneDi77V6jF64PWPF8x5cdJb8ifgg2DUc9d') // BIP84 spec vector
    expect(main.zcash).toBe(core.wif(me.extra.zecMain.key, false))
  })
  it('a wallet on the main phrase shows the main phrase and its number on it', async () => {
    secureLog.length = 0
    expect(await wallets.revealWalletPhrase(0)).toEqual({ words: ABANDON.split(' '), main: true, account: 0 })
    expect(secureLog).toEqual([{ op: 'get', key: 'qwallet.seed', auth: true }])
  })
  it('a wallet on the added phrase shows that phrase, its number on it, and its own keys', async () => {
    const s = await wallet.load()
    const second = s.accounts!.find((a) => a.phrase?.account === 1)!
    secureLog.length = 0
    expect(await wallets.revealWalletPhrase(second.index)).toEqual({ words: OTHER, main: false, account: 1 })
    expect(by(await wallets.revealWalletKeys(second.index))).toMatchObject({ solana: core.exportPrivateKey('solana', o1.sol.key), evm: core.exportPrivateKey('evm', o1.evm.key), tron: hexOf(o1.extra.tron.key) })
    expect(secureLog).toEqual([{ op: 'get', key: RECORD, auth: true }, { op: 'get', key: RECORD, auth: true }])
  })
  it('an imported key: exactly that key, and no phrase', async () => {
    const s = await wallet.load()
    const imp = s.accounts!.find((a) => a.kind === 'imported')!
    const t = core.deriveKeys(THIRD_E, 0)
    expect(await wallets.revealWalletKeys(imp.index)).toEqual([{ network: 'evm', key: '0x' + hexOf(t.evm.key) }])
    await expect(wallets.revealWalletPhrase(imp.index)).rejects.toThrow(core.NO_PHRASE)
  })
  it('a watched address: no keys, no phrase', async () => {
    const s = await wallets.addWatchAccount(keysOf(ABANDON, 7).evm.address, '')
    secureLog.length = 0
    await expect(wallets.revealWalletKeys(s.active!)).rejects.toThrow(/watch-only/)
    await expect(wallets.revealWalletPhrase(s.active!)).rejects.toThrow(/watch-only/)
    expect(secureLog).toEqual([])
  })
})

describe('removing wallets and their secrets', () => {
  it('the phrase record stays while a wallet on it is left, and goes with the last one', async () => {
    const s = await wallet.load()
    const onIt = s.accounts!.filter((a) => a.phrase?.id === ID)
    expect(onIt).toHaveLength(2)
    await wallet.removeAccount(onIt[0].index)
    expect(secure.has(RECORD)).toBe(true)
    expect((await wallet.load()).phrases).toEqual([ID])
    secureLog.length = 0
    const after = await wallet.removeAccount(onIt[1].index)
    expect(secure.has(RECORD)).toBe(false)
    // its Hyperliquid agent record (if any) goes with it too
    expect(secureLog).toEqual([
      { op: 'delete', key: `qwallet.hlagent.${onIt[1].evm.toLowerCase()}`, auth: false },
      { op: 'delete', key: RECORD, auth: false }
    ])
    expect(after.phrases).toEqual([])
    expect(after.accounts!.some((a) => a.phrase)).toBe(false)
  })
  it('an imported key loses its record; wallets on the main phrase cannot be removed', async () => {
    const s = await wallet.load()
    const imp = s.accounts!.find((a) => a.kind === 'imported')!
    expect(secure.has(`qwallet.key.${imp.index}`)).toBe(true)
    await wallet.removeAccount(imp.index)
    expect(secure.has(`qwallet.key.${imp.index}`)).toBe(false)
    await expect(wallet.removeAccount(0)).rejects.toThrow(/on the main phrase cannot be removed/)
  })
  it('the same phrase can be added again; its new wallet does not take the old number (and its history)', async () => {
    const s = await wallets.importPhraseAccount(OTHER.join(' '), 'Again')
    expect(s.active).not.toBe(core.EXTERNAL_BASE)
    expect(s.journal.some((j) => j.account === s.active)).toBe(false)
    expect(secure.has(RECORD)).toBe(true)
  })
  it('a save cut short (fingerprint closed) leaves no wallet, and the reset still finds the record name', async () => {
    refuseNextSave = true
    const id = core.deriveKeys(FOURTH_E, 0).sol.address
    await expect(wallets.importPhraseAccount(core.words(FOURTH_E).join(' '), '')).rejects.toThrow(/cancel/i)
    const s = await wallet.load()
    expect(s.accounts!.some((a) => a.sol === id)).toBe(false)
    expect(s.phrases).toContain(id)
    secure.set(`qwallet.phrase.${id}`, 'x') // as if the record had been written after all
  })
  it('removing the wallet from the phone deletes every record: main phrase, added phrases, imported keys', async () => {
    await wallets.importKeyAccount(hexOf(core.deriveKeys(THIRD_E, 0).evm.key), '')
    expect([...secure.keys()].length).toBeGreaterThanOrEqual(4)
    await wallet.resetWallet()
    expect([...secure.keys()]).toEqual([])
  })
})
