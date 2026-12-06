// Imported keys, watched addresses and native staking in the extension's background worker, driven through runtime
// messages as the popup and websites drive it. chrome.* is an in-memory stub, every network a fake, signers are
// spied on. No browser, no real network, no windows, no funds.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { ed25519 } from '@noble/curves/ed25519.js'
import * as core from '@qwallet/core'
import { installFakeNet, rpcRoute, RpcFail, type FakeNet, type Methods } from '../../../packages/core/tests/reliability/helpers/fakeNet'
import { ABANDON, keysOf } from '../../../packages/core/tests/reliability/helpers/phrases'

vi.mock('@qwallet/core', async (importOriginal) => {
  const m = await importOriginal<typeof import('@qwallet/core')>()
  return { ...m, solSign: vi.fn(m.solSign), signAndSendEvm: vi.fn(m.signAndSendEvm), extraSend: vi.fn(m.extraSend), signEvmMessage: vi.fn(m.signEvmMessage), signEvmTypedData: vi.fn(m.signEvmTypedData) }
})
const signers = () => [core.solSign, core.signAndSendEvm, core.extraSend, core.signEvmMessage, core.signEvmTypedData].map((f) => (f as any).mock.calls.length)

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
  let listener: (m: unknown, sender: unknown, reply: (r: any) => void) => void = () => undefined
  const chrome = {
    storage: { local: area(local), session: area(session) },
    alarms: { create: async () => undefined, clear: async () => true, onAlarm: { addListener: () => undefined } },
    runtime: { id: 'qwallet-test', getURL: (p: string) => 'chrome-extension://qwallet-test/' + p, onMessage: { addListener: (f: typeof listener) => (listener = f) }, sendMessage: async () => undefined },
    tabs: { query: async () => [], sendMessage: async () => undefined },
    windows: { create: async () => ({ id: 1 }), update: async () => undefined, remove: async () => undefined, onRemoved: { addListener: () => undefined } }
  }
  const POPUP = { id: 'qwallet-test', url: 'chrome-extension://qwallet-test/popup.html' }
  const send = (msg: Record<string, unknown>, sender: object = POPUP): Promise<{ ok: boolean; result?: any; error?: string; code?: number }> => new Promise((resolve) => listener(msg, sender, resolve))
  return { chrome, local, session, send }
}

// test vectors only: the phrase "abandon … about", anvil's account 0 key, RFC 8032 ed25519 key 1
const PASSWORD = 'correct horse battery'
const me = keysOf(ABANDON, 0)
const EVM_KEY = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80'
const EVM_ADDR = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266'
const hex = (h: string) => Uint8Array.from(h.match(/../g)!, (x) => parseInt(x, 16))
const SOL_SEED = hex('9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60')
const SOL_PUB = hex('d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a')
const SOL_KEY = core.b58.encode(Uint8Array.from([...SOL_SEED, ...SOL_PUB]))
const SOL_ADDR = core.b58.encode(SOL_PUB)
const WATCHED = keysOf(ABANDON, 1).sol.address
const OTHER_EVM = keysOf(ABANDON, 7).evm.address
const VOTE = core.b58.encode(new Uint8Array(32).fill(5))
const SITE = { id: 'qwallet-test', tab: { id: 7 }, url: 'https://site.example/app' }

/* ---------------- devnet ---------------- */
const SOL = 1_000_000_000
const chain: Record<string, { lamports: number; owner: string; data?: string }> = {
  [me.sol.address]: { lamports: 3 * SOL, owner: core.SYSTEM_PROGRAM },
  [SOL_ADDR]: { lamports: 5 * SOL, owner: core.SYSTEM_PROGRAM },
  [VOTE]: { lamports: SOL, owner: core.VOTE_PROGRAM }
}
const wire = (a?: { lamports: number; owner: string; data?: string }) => (a ? { lamports: a.lamports, owner: a.owner, executable: false, rentEpoch: 0, space: 0, data: [a.data || '', 'base64'] } : null)
/** System transfers and CreateAccountWithSeed applied, as a node would simulate them. */
function after(txB64: string) {
  const out = structuredClone(chain)
  const m = core.decodeMessage(core.parseTransaction(core.fromB64(txB64)).message)
  out[m.accountKeys[0]] = { ...out[m.accountKeys[0]], lamports: out[m.accountKeys[0]].lamports - 5000 } // the fee
  for (const ins of m.instructions) {
    if (m.accountKeys[ins.programIdIndex] !== core.SYSTEM_PROGRAM) continue
    const kind = core.readU32(ins.data, 0)
    const [from, to] = [m.accountKeys[ins.accounts[0]], m.accountKeys[ins.accounts[1]]]
    const lamports = kind === 2 ? Number(core.readU64(ins.data, 4)) : kind === 3 ? Number(core.readU64(ins.data, 44 + Number(core.readU64(ins.data, 36)))) : 0
    if (!lamports) continue
    out[from] = { ...out[from], lamports: out[from].lamports - lamports }
    out[to] = { lamports: (out[to]?.lamports ?? 0) + lamports, owner: kind === 3 ? core.STAKE_PROGRAM : core.SYSTEM_PROGRAM }
  }
  return out
}
const devnet = (): Methods => ({
  getBalance: ([a]) => ({ context: { slot: 1 }, value: chain[a]?.lamports ?? 0 }),
  getAccountInfo: ([k]) => ({ context: { slot: 1 }, value: wire(chain[k]) }),
  getMultipleAccounts: ([keys]) => ({ context: { slot: 1 }, value: keys.map((k: string) => wire(chain[k])) }),
  getProgramAccounts: () => new RpcFail(-32602, 'Indexed requests require a personal token'),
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
  getVoteAccounts: () => ({ current: [{ votePubkey: VOTE, nodePubkey: core.b58.encode(new Uint8Array(32).fill(6)), commission: 3, activatedStake: 1_000_000 * SOL, epochCredits: [[699, 1000, 0], [700, 2000, 1000]] }], delinquent: [] }),
  getInflationRate: () => ({ validator: 0.04 }),
  getSupply: () => ({ context: { slot: 1 }, value: { total: 2_000_000 * SOL } })
})

let fake: FakeNet
let x: ReturnType<typeof chromeStub>
beforeAll(async () => {
  fake = installFakeNet((r) => (r.url.startsWith('https://api.devnet.solana.com') ? rpcRoute(devnet())(r) : undefined))
  x = chromeStub()
  vi.stubGlobal('chrome', x.chrome)
  const e = core.entropyFromWords(ABANDON.split(' '))
  x.local.set('vault', await core.seal(e, PASSWORD, { sol: me.sol.address, evm: me.evm.address, createdAt: '', imported: true }))
  const extra = Object.fromEntries(core.EXTRA_CHAINS.map((c) => [c, { main: core.extraAddress(me.extra, c, false), test: core.extraAddress(me.extra, c, true) }]))
  x.local.set('accounts', [{ index: 0, name: 'Wallet 1', sol: me.sol.address, evm: me.evm.address, extra }])
  x.local.set('active', 0)
  x.local.set('sites', { 'https://site.example': { solana: true, evm: true, at: 1 } })
  await import('../src/background')
})
afterAll(async () => {
  await new Promise((r) => setTimeout(r, 1200)) // the confirmation loop against the fake
  fake.restore()
  vi.unstubAllGlobals()
})

const state = async () => (await x.send({ type: 'state' })).result

describe('imported keys in the extension', () => {
  it('unlocks, imports an EVM key with the password; the key is only in the vault', async () => {
    expect((await x.send({ type: 'unlock', password: PASSWORD })).ok).toBe(true)
    expect(await x.send({ type: 'account:import', key: EVM_KEY, password: 'wrong password' })).toMatchObject({ ok: false, error: 'Wrong password' })
    const r = await x.send({ type: 'account:import', key: EVM_KEY, password: PASSWORD })
    expect(r.ok).toBe(true)
    expect(r.result.index).toBe(core.EXTERNAL_BASE)
    const s = r.result.state
    expect(s).toMatchObject({ account: core.EXTERNAL_BASE, kind: 'imported', network: 'evm', evm: EVM_ADDR })
    expect(s.sol).toBeFalsy()
    expect(s.btc).toBeFalsy()
    expect(s.accounts.find((a: any) => a.index === core.EXTERNAL_BASE)).toMatchObject({ name: 'EVM key', kind: 'imported', address: EVM_ADDR })
    // sealed with the phrase; nothing in local storage carries it in clear
    const kr = await core.openKeyring(x.local.get('vault') as core.VaultFile, PASSWORD)
    expect(kr.keys.map((k) => [k.index, k.network, '0x' + core.toHex(k.key)])).toEqual([[core.EXTERNAL_BASE, 'evm', EVM_KEY]])
    expect(JSON.stringify([...x.local.values()])).not.toContain(EVM_KEY.slice(2))
    expect(core.words(await core.open(x.local.get('vault') as core.VaultFile, PASSWORD)).join(' ')).toBe(ABANDON)
  })

  it('refuses the same key twice, and Solana signing for an EVM key', async () => {
    expect((await x.send({ type: 'account:import', key: EVM_KEY.slice(2), password: PASSWORD })).error).toMatch(/already/)
    const before = signers()
    expect((await x.send({ type: 'prepareSend', chain: 'solana', asset: 'SOL', amount: '0.1', to: me.sol.address })).error).toMatch(/only on EVM/)
    expect((await x.send({ type: 'prepareSwap', inputMint: 'SOL', outputMint: 'x', amount: '1', decimals: 9 })).error).toMatch(/only on EVM/)
    expect((await x.send({ type: 'dapp', chain: 'solana', method: 'connect', params: {} }, SITE))).toMatchObject({ ok: false, code: 4100 })
    expect(signers()).toEqual(before)
  })

  it('a Solana key (Phantom base58) signs a real transfer preview; the signature verifies with its public key', async () => {
    const r = await x.send({ type: 'account:import', key: SOL_KEY, name: 'Old Phantom', password: PASSWORD })
    expect(r.result.state).toMatchObject({ kind: 'imported', network: 'solana', sol: SOL_ADDR })
    const p = await x.send({ type: 'prepareSend', chain: 'solana', asset: 'SOL', amount: '0.5', to: me.sol.address })
    expect(p.ok).toBe(true)
    expect(p.result.level).not.toBe('block')
    const sent = fake.hits('devnet', 'sendTransaction').length
    const c = await x.send({ type: 'confirm', id: p.result.id })
    expect(c.ok).toBe(true)
    const tx = fake.hits('devnet', 'sendTransaction')[sent].json.params[0]
    const { signatures, message } = core.parseTransaction(core.fromB64(tx))
    expect(ed25519.verify(signatures[0], message, SOL_PUB)).toBe(true)
  })

  it('shows a key only with the password, and keeps the keys across a password change and a lock', async () => {
    expect((await x.send({ type: 'account:revealKey', index: core.EXTERNAL_BASE, password: 'nope nope' })).ok).toBe(false)
    expect((await x.send({ type: 'account:revealKey', index: core.EXTERNAL_BASE, password: PASSWORD })).result.key).toBe(EVM_KEY)
    expect((await x.send({ type: 'changePassword', password: PASSWORD, next: PASSWORD + '!' })).ok).toBe(true)
    expect((await x.send({ type: 'lock' })).ok).toBe(true)
    expect(x.session.has('imported')).toBe(false)
    expect((await x.send({ type: 'unlock', password: PASSWORD + '!' })).ok).toBe(true)
    expect(x.session.has('imported')).toBe(true)
    expect((await x.send({ type: 'account:revealKey', index: core.EXTERNAL_BASE + 1, password: PASSWORD + '!' })).result.key).toBe(SOL_KEY)
    const s = await state()
    expect(s.account).toBe(core.EXTERNAL_BASE + 1) // the active wallet stays the imported one
    expect(s.sol).toBe(SOL_ADDR)
  })

  it('new wallets on the phrase still count 2, 3… after imported ones', async () => {
    const r = await x.send({ type: 'account:add' })
    expect(r.result.account).toBe(1)
    expect(r.result.sol).toBe(keysOf(ABANDON, 1).sol.address)
  })
})

describe('watch-only wallets in the extension', () => {
  it('adds an address, refuses a duplicate and a key pasted as an address', async () => {
    expect((await x.send({ type: 'account:watch', address: SOL_KEY })).error).toMatch(/private key/)
    // an address that is already a wallet here (wallet 1 on the phrase, wallet 2 added above)
    expect((await x.send({ type: 'account:watch', address: me.evm.address })).error).toMatch(/already/)
    expect((await x.send({ type: 'account:watch', address: WATCHED })).error).toMatch(/already/)
    const r = await x.send({ type: 'account:watch', address: OTHER_EVM.toLowerCase(), name: 'Other EVM' })
    expect(r.result.state).toMatchObject({ kind: 'watch', network: 'evm', evm: OTHER_EVM })
    expect(r.result.state.sol).toBeFalsy()
    expect((await x.send({ type: 'account:watch', address: OTHER_EVM })).error).toMatch(/already/)
  })

  it('never signs: send, swap, staking and every site request that connects or signs are refused in plain words', async () => {
    const before = signers()
    const sends = fake.hits('devnet', 'sendTransaction').length
    for (const m of [
      { type: 'prepareSend', chain: 'evm', asset: 'native', amount: '0.01', to: EVM_ADDR },
      { type: 'prepareSend', chain: 'solana', asset: 'SOL', amount: '0.01', to: SOL_ADDR },
      { type: 'prepareSend', chain: 'bitcoin', asset: 'BTC', amount: '0.0001', to: 'tb1qxyz' },
      { type: 'prepareSwap', inputMint: 'SOL', outputMint: 'x', amount: '1', decimals: 9 },
      { type: 'stake:prepare', vote: VOTE, amount: '1' }
    ])
      expect(await x.send(m)).toMatchObject({ ok: false, error: core.WATCH_ONLY })
    for (const [chain, method] of [['evm', 'eth_requestAccounts'], ['evm', 'personal_sign'], ['evm', 'eth_sendTransaction'], ['solana', 'connect'], ['solana', 'signTransaction']])
      expect(await x.send({ type: 'dapp', chain, method, params: [] }, SITE)).toMatchObject({ ok: false, code: 4100, error: expect.stringMatching(/watch-only/) })
    // reading stays possible and shows no account
    expect(await x.send({ type: 'dapp', chain: 'evm', method: 'eth_accounts', params: [] }, SITE)).toMatchObject({ ok: true, result: [] })
    expect(await x.send({ type: 'dapp', chain: 'evm', method: 'eth_chainId', params: [] }, SITE)).toMatchObject({ ok: true, result: '0xaa36a7' })
    expect(signers()).toEqual(before)
    expect(fake.hits('devnet', 'sendTransaction')).toHaveLength(sends)
  })
})

describe('native staking in the extension', () => {
  it('stakes from the imported Solana key through preview, signature and history', async () => {
    expect((await x.send({ type: 'account:select', index: core.EXTERNAL_BASE + 1 })).ok).toBe(true)
    const list = await x.send({ type: 'stake:list' })
    expect(list.result).toMatchObject({ accounts: [], partial: true, minimumSol: '1', rentSol: '0.00228288' })
    const v = await x.send({ type: 'stake:validators' })
    expect(v.result.pick).toBe(VOTE)
    expect(v.result.list[0]).toMatchObject({ vote: VOTE, commission: 3 })
    expect((await x.send({ type: 'stake:prepare', vote: VOTE, amount: '0.5' })).error).toMatch(/staking minimum/)
    const p = await x.send({ type: 'stake:prepare', vote: VOTE, amount: '2' })
    expect(p.ok).toBe(true)
    expect(p.result).toMatchObject({ kind: 'stake', title: 'SOL staking', chain: 'solana', needPassword: false })
    expect(p.result.level).not.toBe('block')
    expect(p.result.changes).toEqual([expect.objectContaining({ symbol: 'SOL', amount: '-2.00228288' })])
    const stakeAccount = core.createWithSeed(SOL_ADDR, 'stake:0', core.STAKE_PROGRAM)
    expect(p.result.details).toEqual(expect.arrayContaining([{ label: 'Stake account', value: stakeAccount }, { label: 'Commission', value: '3%' }]))
    const sent = fake.hits('devnet', 'sendTransaction').length
    const c = await x.send({ type: 'confirm', id: p.result.id })
    expect(c.ok).toBe(true)
    expect(c.result).toMatchObject({ kind: 'stake', chain: 'solana', account: core.EXTERNAL_BASE + 1, status: 'sent' })
    const tx = fake.hits('devnet', 'sendTransaction')[sent].json.params[0]
    const { signatures, message } = core.parseTransaction(core.fromB64(tx))
    expect(ed25519.verify(signatures[0], message, SOL_PUB)).toBe(true)
    const m = core.decodeMessage(message)
    expect(m.instructions.map((i) => i.programId).slice(-3)).toEqual([core.SYSTEM_PROGRAM, core.STAKE_PROGRAM, core.STAKE_PROGRAM])
    expect((await state()).journal[0]).toMatchObject({ kind: 'stake', title: expect.stringMatching(/^Stake 2 SOL with /) })
  })
})
