// Imported keys, watched addresses and native staking in the Android app's services (src/wallets.ts, keystore.ts,
// stake.ts, wallet.ts, dapp.ts). Secure storage is an in-memory stub that records whether each read and write asked for
// the fingerprint; every network is a fake. Nothing leaves the machine, no funds.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { ed25519 } from '@noble/curves/ed25519.js'
import * as core from '@qwallet/core'
import { installFakeNet, rpcRoute, RpcFail, type FakeNet, type Methods } from '../../../packages/core/tests/reliability/helpers/fakeNet'
import { ABANDON, keysOf } from '../../../packages/core/tests/reliability/helpers/phrases'

const storage = new Map<string, string>()
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: async (k: string) => storage.get(k) ?? null, setItem: async (k: string, v: string) => void storage.set(k, v), removeItem: async (k: string) => void storage.delete(k) }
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

// test vectors only
const me = keysOf(ABANDON, 0)
const EVM_KEY = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80'
const EVM_ADDR = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266'
const hex = (h: string) => Uint8Array.from(h.match(/../g)!, (x) => parseInt(x, 16))
const SOL_SEED = hex('9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60')
const SOL_PUB = hex('d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a')
const SOL_KEY_JSON = JSON.stringify([...SOL_SEED, ...SOL_PUB]) // as a Solana CLI keypair file
const SOL_ADDR = core.b58.encode(SOL_PUB)
const WATCHED = keysOf(ABANDON, 4).sol.address
const VOTE = core.b58.encode(new Uint8Array(32).fill(5))
const SOL = 1_000_000_000

const chain: Record<string, { lamports: number; owner: string }> = { [SOL_ADDR]: { lamports: 5 * SOL, owner: core.SYSTEM_PROGRAM }, [VOTE]: { lamports: SOL, owner: core.VOTE_PROGRAM } }
const wire = (a?: { lamports: number; owner: string }) => (a ? { lamports: a.lamports, owner: a.owner, executable: false, rentEpoch: 0, space: 0, data: ['', 'base64'] } : null)
function after(txB64: string) {
  const out = structuredClone(chain)
  const m = core.decodeMessage(core.parseTransaction(core.fromB64(txB64)).message)
  out[m.accountKeys[0]] = { ...out[m.accountKeys[0]], lamports: out[m.accountKeys[0]].lamports - 5000 }
  for (const ins of m.instructions) {
    if (m.accountKeys[ins.programIdIndex] !== core.SYSTEM_PROGRAM || core.readU32(ins.data, 0) !== 3) continue
    const lamports = Number(core.readU64(ins.data, 44 + Number(core.readU64(ins.data, 36))))
    const [from, to] = [m.accountKeys[ins.accounts[0]], m.accountKeys[ins.accounts[1]]]
    out[from] = { ...out[from], lamports: out[from].lamports - lamports }
    out[to] = { lamports, owner: core.STAKE_PROGRAM }
  }
  return out
}
const devnet: Methods = {
  getBalance: ([a]) => ({ context: { slot: 1 }, value: chain[a]?.lamports ?? 0 }),
  getAccountInfo: ([k]) => ({ context: { slot: 1 }, value: wire(chain[k]) }),
  getMultipleAccounts: ([keys]) => ({ context: { slot: 1 }, value: keys.map((k: string) => wire(chain[k])) }),
  getProgramAccounts: () => [],
  getEpochInfo: () => ({ epoch: 700 }),
  getMinimumBalanceForRentExemption: () => 2_282_880,
  getStakeMinimumDelegation: () => ({ context: { slot: 1 }, value: SOL }),
  getLatestBlockhash: () => ({ context: { slot: 1 }, value: { blockhash: core.b58.encode(new Uint8Array(32).fill(9)), lastValidBlockHeight: 1000 } }),
  getFeeForMessage: () => ({ context: { slot: 1 }, value: 5000 }),
  getRecentPrioritizationFees: () => [],
  simulateTransaction: ([tx, cfg]) => {
    const a = after(tx)
    return { context: { slot: 1 }, value: { err: null, logs: [], unitsConsumed: 3000, accounts: cfg?.accounts ? cfg.accounts.addresses.map((k: string) => wire(a[k])) : null } }
  },
  sendTransaction: ([tx]) => core.b58.encode(core.parseTransaction(core.fromB64(tx)).signatures[0]),
  getSignatureStatuses: () => ({ context: { slot: 1 }, value: [{ confirmationStatus: 'confirmed', err: null }] }),
  getBlockHeight: () => 10,
  getVoteAccounts: () => ({ current: [{ votePubkey: VOTE, nodePubkey: core.b58.encode(new Uint8Array(32).fill(6)), commission: 0, activatedStake: 1_000_000 * SOL, epochCredits: [[699, 1000, 0], [700, 2000, 1000]] }], delinquent: [] }),
  getInflationRate: () => new RpcFail(-32601, 'no'),
  getSupply: () => new RpcFail(-32602, 'Indexed requests require a personal token')
}

let fake: FakeNet
let wallet: typeof import('../src/wallet')
let wallets: typeof import('../src/wallets')
let stake: typeof import('../src/stake')
let dapp: typeof import('../src/dapp')
beforeAll(async () => {
  fake = installFakeNet((r) => (r.url.startsWith('https://api.devnet.solana.com') ? rpcRoute(devnet)(r) : undefined))
  const e = core.entropyFromWords(ABANDON.split(' '))
  secure.set('qwallet.seed', `${core.toB64(e)}.${core.toB64(core.seedFromEntropy(e))}`)
  const extra = Object.fromEntries(core.EXTRA_CHAINS.map((c) => [c, { main: core.extraAddress(me.extra, c, false), test: core.extraAddress(me.extra, c, true) }]))
  const row = { index: 0, name: 'Wallet 1', sol: me.sol.address, evm: me.evm.address, extra, tonPub: '' }
  storage.set('qwallet.state', JSON.stringify({ sol: me.sol.address, evm: me.evm.address, extra, accounts: [row], active: 0, settings: { mainnet: false, mainnetEnabled: false, limits: {}, customChains: [], hiddenChains: [], hiddenFamilies: [], appLock: 5, uiScale: 1, hideSmall: false }, book: [], journal: [], sites: { 'https://site.example': { solana: true, evm: true, at: 1 } } }))
  wallet = await import('../src/wallet')
  wallets = await import('../src/wallets')
  stake = await import('../src/stake')
  dapp = await import('../src/dapp')
  await wallet.load()
})
afterAll(async () => {
  await new Promise((r) => setTimeout(r, 1200))
  fake.restore()
})

describe('imported keys on Android', () => {
  it('an EVM key is saved under the fingerprint, in its own record, and never in plain storage', async () => {
    const s = await wallets.importKeyAccount(EVM_KEY, '')
    expect(s.active).toBe(core.EXTERNAL_BASE)
    expect(s).toMatchObject({ evm: EVM_ADDR, sol: '' })
    expect(s.accounts!.find((a) => a.index === core.EXTERNAL_BASE)).toMatchObject({ kind: 'imported', network: 'evm', name: 'EVM key', address: EVM_ADDR })
    expect(secureLog.filter((x) => x.op === 'set')).toEqual([{ op: 'set', key: `qwallet.key.${core.EXTERNAL_BASE}`, auth: true }])
    expect([...storage.values()].join('')).not.toContain(EVM_KEY.slice(2))
    expect(wallets.hasWallet(s)).toBe(true)
  })

  it('withKeys for it reads only that record, with the fingerprint, and wipes the key afterwards', async () => {
    secureLog.length = 0
    let seen: core.Keys | null = null
    const addr = await wallet.withKeys('Sign', async (k) => ((seen = k), k.evm.address))
    expect(addr).toBe(EVM_ADDR)
    expect(secureLog).toEqual([{ op: 'get', key: `qwallet.key.${core.EXTERNAL_BASE}`, auth: true }])
    expect(seen!.evm.key.every((b) => b === 0)).toBe(true)
  })

  it('refuses Solana for an EVM key, everywhere', async () => {
    const s = await wallet.load()
    const sol = { chain: 'solana', chainName: 'Solana', id: 'SOL', symbol: 'SOL', decimals: 9, amount: '1', ui: '1' } as const
    await expect(wallet.prepareSend(s, sol, '0.1', me.sol.address)).rejects.toThrow(/only on EVM/)
    await expect(wallet.prepareSwap(s, sol, 'x', '1')).rejects.toThrow(/only on EVM/)
    await expect(stake.prepareStake(s, { kind: 'stake', vote: VOTE, amount: SOL })).rejects.toThrow(/only on EVM/)
    await expect(dapp.dappRequest('https://site.example', 'solana', 'connect', {}, async () => true, () => undefined)).rejects.toMatchObject({ code: 4100 })
  })

  it('shows the key in the form other wallets import (fingerprint)', async () => {
    secureLog.length = 0
    expect(await wallets.revealImportedKey(core.EXTERNAL_BASE)).toBe(EVM_KEY)
    expect(secureLog[0]).toMatchObject({ op: 'get', auth: true })
  })

  it('a Solana key from a CLI file stakes through the preview, the fingerprint and the history', async () => {
    const s = await wallets.importKeyAccount(SOL_KEY_JSON, 'CLI')
    expect(s).toMatchObject({ active: core.EXTERNAL_BASE + 1, sol: SOL_ADDR, evm: '' })
    const o = await stake.stakeOverview(s)
    expect(o).toMatchObject({ accounts: [], partial: false, minimum: BigInt(SOL), rent: 2_282_880n })
    const v = await stake.stakeValidators(s)
    expect(v.pick).toBe(VOTE)
    const p = await stake.prepareStake(s, { kind: 'stake', vote: VOTE, amount: 2n * BigInt(SOL) })
    expect(p).toMatchObject({ kind: 'stake', title: 'SOL staking' })
    expect(p.level).not.toBe('block')
    expect(p.changes).toEqual([{ symbol: 'SOL', amount: '-2.00228288' }])
    const sends = fake.hits('devnet', 'sendTransaction').length
    secureLog.length = 0
    const e = await wallet.confirm(p.id)
    expect(secureLog).toEqual([{ op: 'get', key: `qwallet.key.${core.EXTERNAL_BASE + 1}`, auth: true }])
    expect(e).toMatchObject({ kind: 'stake', account: core.EXTERNAL_BASE + 1, chain: 'solana', status: 'sent' })
    const tx = fake.hits('devnet', 'sendTransaction')[sends].json.params[0]
    const { signatures, message } = core.parseTransaction(core.fromB64(tx))
    expect(ed25519.verify(signatures[0], message, SOL_PUB)).toBe(true)
    expect((await wallet.load()).journal[0]).toMatchObject({ kind: 'stake' })
  })

  it('new wallets on the phrase keep their numbers', async () => {
    const s = await wallet.addAccount()
    expect(s.active).toBe(1)
    expect(s.sol).toBe(keysOf(ABANDON, 1).sol.address)
  })
})

describe('watch-only on Android', () => {
  it('never signs: send, swap, stake and site requests are refused in plain words', async () => {
    const s = await wallets.addWatchAccount(WATCHED, '')
    expect(s.accounts!.find((a) => a.index === s.active)).toMatchObject({ kind: 'watch', network: 'solana', name: 'Watch Solana' })
    const sol = { chain: 'solana', chainName: 'Solana', id: 'SOL', symbol: 'SOL', decimals: 9, amount: '1', ui: '1' } as const
    const sends = fake.hits('devnet', 'sendTransaction').length
    await expect(wallet.prepareSend(s, sol, '0.1', SOL_ADDR)).rejects.toThrow(core.WATCH_ONLY)
    await expect(wallet.prepareSwap(s, sol, 'x', '1')).rejects.toThrow(core.WATCH_ONLY)
    await expect(stake.prepareStake(s, { kind: 'stake', vote: VOTE, amount: SOL })).rejects.toThrow(core.WATCH_ONLY)
    for (const [ch, m] of [['solana', 'connect'], ['solana', 'signMessage'], ['evm', 'eth_requestAccounts'], ['evm', 'eth_sendTransaction']] as const)
      await expect(dapp.dappRequest('https://site.example', ch, m, {}, async () => true, () => undefined)).rejects.toMatchObject({ code: 4100, message: expect.stringMatching(/watch-only/) })
    expect(await dapp.dappRequest('https://site.example', 'evm', 'eth_accounts', [], async () => true, () => undefined)).toEqual([])
    expect(fake.hits('devnet', 'sendTransaction')).toHaveLength(sends)
    // its stake is still visible
    expect((await stake.stakeOverview(s)).accounts).toEqual([])
  })

  it('withKeys for a watched wallet asks for the fingerprint and gives no key to sign with', async () => {
    secureLog.length = 0
    await expect(wallet.withKeys('Sign', async (k) => core.solSign(new Uint8Array(1), k.sol.key))).rejects.toThrow()
    expect(secureLog).toEqual([{ op: 'get', key: 'qwallet.seed', auth: true }])
  })

  it('refuses duplicates and keys pasted as addresses', async () => {
    await expect(wallets.addWatchAccount(WATCHED, '')).rejects.toThrow(/already/)
    await expect(wallets.addWatchAccount(EVM_ADDR, '')).rejects.toThrow(/already/) // it is the imported key's address
    await expect(wallets.addWatchAccount(core.b58.encode(Uint8Array.from([...SOL_SEED, ...SOL_PUB])), '')).rejects.toThrow(/private key/)
    await expect(wallets.importKeyAccount(EVM_KEY.slice(2), '')).rejects.toThrow(/already/)
  })

  it('removing the wallet from the phone deletes the imported key records too', async () => {
    await wallet.resetWallet()
    expect([...secure.keys()]).toEqual([])
  })
})
