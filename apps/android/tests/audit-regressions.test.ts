// Security regression tests for the in-app browser's site interface (src/dapp.ts): attacks a site can try on a
// wallet's connector, run against the Android connector. The person's answers in the sheet are the
// `approve` callback; secure storage is an in-memory stub that counts fingerprint reads; every network is a fake.
// Wallets: the public test phrase ("abandon … about"), wallets 1 and 2. Nothing leaves the machine.
// Run: npx vitest run apps/android/tests/audit-regressions.test.ts
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { recoverMessageAddress, recoverTransactionAddress, recoverTypedDataAddress } from 'viem'
import * as core from '@qwallet/core'
import { installFakeNet, json, Raw, rpcRoute, type FakeNet, type Methods } from '../../../packages/core/tests/reliability/helpers/fakeNet'
import { ABANDON, keysOf } from '../../../packages/core/tests/reliability/helpers/phrases'
import type { Answer, SiteRequest } from '../src/dapp'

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
/** fingerprint reads of a key record (the phrase or an imported key) */
let fingerprints = 0
vi.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 1,
  getItemAsync: async (k: string, o?: { requireAuthentication?: boolean }) => (o?.requireAuthentication && fingerprints++, secure.get(k) ?? null),
  setItemAsync: async (k: string, v: string) => void secure.set(k, v),
  deleteItemAsync: async (k: string) => void secure.delete(k)
}))
vi.mock('expo-local-authentication', () => ({ authenticateAsync: async () => ({ success: true }), hasHardwareAsync: async () => true, isEnrolledAsync: async () => true }))

const SOL = 1_000_000_000
const me = keysOf(ABANDON, 0)
const you = keysOf(ABANDON, 1)
const SITE = 'https://evil.example'
const BH = core.b58.encode(new Uint8Array(32).fill(9))
const TOKEN = '0x' + 'cc'.repeat(20)
const SPENDER = '0x' + '5e'.repeat(20)
const MAX = 2n ** 256n - 1n
const HASH = '0x' + 'ab'.repeat(32)
const word = (n: bigint) => n.toString(16).padStart(64, '0')
const chain: Record<string, { lamports: number; owner: string }> = { [me.sol.address]: { lamports: 100 * SOL, owner: core.SYSTEM_PROGRAM }, [you.sol.address]: { lamports: SOL, owner: core.SYSTEM_PROGRAM } }
const wire = (a?: { lamports: number; owner: string }) => (a ? { lamports: a.lamports, owner: a.owner, executable: false, rentEpoch: 0, space: 0, data: ['', 'base64'] } : null)
/** This fake node's fee: compute price x unit limit (no micro-lamport division: a small price is a big fee). */
function feeOf(msgB64: string) {
  const m = core.decodeMessage(core.fromB64(msgB64))
  let units = 200_000n
  let price = 0n
  for (const i of m.instructions) {
    if (m.accountKeys[i.programIdIndex] !== core.COMPUTE_BUDGET_PROGRAM || i.data.length < 5) continue
    if (i.data[0] === 2) units = BigInt(core.readU32(i.data, 1))
    if (i.data[0] === 3) price = core.readU64(i.data, 1)
  }
  return Number(units * price)
}
const devnet: Methods = {
  getMultipleAccounts: ([keys]) => ({ context: { slot: 1 }, value: keys.map((k: string) => wire(chain[k])) }),
  getLatestBlockhash: () => ({ context: { slot: 1 }, value: { blockhash: BH, lastValidBlockHeight: 1000 } }),
  getFeeForMessage: ([msg]) => ({ context: { slot: 1 }, value: feeOf(msg) }),
  simulateTransaction: ([tx, cfg]) => {
    const msg = core.toB64(core.parseTransaction(core.fromB64(tx)).message)
    const m = core.decodeMessage(core.fromB64(msg))
    const out = structuredClone(chain)
    for (const i of m.instructions) {
      if (m.accountKeys[i.programIdIndex] !== core.SYSTEM_PROGRAM || core.readU32(i.data, 0) !== 2) continue
      const [from, to] = [m.accountKeys[i.accounts[0]], m.accountKeys[i.accounts[1]]]
      const lamports = Number(core.readU64(i.data, 4))
      out[from] = { ...out[from], lamports: out[from].lamports - lamports }
      out[to] = { lamports: (out[to]?.lamports ?? 0) + lamports, owner: core.SYSTEM_PROGRAM }
    }
    out[m.accountKeys[0]] = { ...out[m.accountKeys[0]], lamports: out[m.accountKeys[0]].lamports - feeOf(msg) }
    return { context: { slot: 1 }, value: { err: null, logs: [], unitsConsumed: 1_400_000, accounts: cfg?.accounts ? cfg.accounts.addresses.map((k: string) => wire(out[k])) : null } }
  },
  sendTransaction: ([tx]) => core.b58.encode(core.parseTransaction(core.fromB64(tx)).signatures[0]),
  getSignatureStatuses: () => ({ context: { slot: 1 }, value: [{ confirmationStatus: 'confirmed', err: null }] }),
  getBlockHeight: () => 10,
  getTokenAccountsByOwner: () => ({ context: { slot: 1 }, value: [] })
}
const block = (i: number, calls: any[], pre?: string) => ({ number: '0x' + (0x10 + i).toString(16), hash: '0x' + '11'.repeat(32), parentHash: '0x' + '22'.repeat(32), timestamp: '0x6553f100', gasLimit: '0x1c9c380', gasUsed: '0x5208', baseFeePerGas: '0x3b9aca00', transactions: [], calls: calls.map(() => ({ status: '0x1', returnData: pre ?? '0x', gasUsed: '0x5208', logs: [] })) })
const sepolia: Methods = {
  eth_chainId: () => '0xaa36a7',
  eth_getBalance: () => '0xde0b6b3a7640000',
  eth_getCode: () => '0x',
  eth_call: () => '0x' + word(10n ** 18n),
  eth_simulateV1: ([cfg]: any) => (cfg.blockStateCalls as any[]).map((b, i) => block(i, b.calls, i >= 1 ? '0x' + word(10n ** 18n) : undefined)),
  eth_blockNumber: () => '0x10',
  eth_estimateGas: () => '0x5208',
  eth_maxPriorityFeePerGas: () => '0x3b9aca00',
  eth_getBlockByNumber: () => block(0, []),
  eth_getTransactionCount: () => '0x0',
  eth_sendRawTransaction: () => HASH,
  eth_getTransactionReceipt: ([h]) => ({ transactionHash: h, transactionIndex: '0x0', blockHash: '0x' + '11'.repeat(32), blockNumber: '0x10', from: me.evm.address, to: TOKEN, cumulativeGasUsed: '0x5208', gasUsed: '0x5208', effectiveGasPrice: '0x3b9aca00', contractAddress: null, logs: [], logsBloom: '0x' + '00'.repeat(256), status: '0x1', type: '0x2' })
}

let fake: FakeNet
let wallet: typeof import('../src/wallet')
let dapp: typeof import('../src/dapp')
const TESTNET_HIDDEN = core.EVM_CHAINS.filter((c) => c.testnet && c.id !== 11155111).map((c) => c.id)
const extraOf = (k: core.Keys) => Object.fromEntries(core.EXTRA_CHAINS.map((c) => [c, { main: core.extraAddress(k.extra, c, false), test: core.extraAddress(k.extra, c, true) }]))
const ROWS = () => [
  { index: 0, name: 'Wallet 1', sol: me.sol.address, evm: me.evm.address, extra: extraOf(me), tonPub: '' },
  { index: 1, name: 'Savings', sol: you.sol.address, evm: you.evm.address, extra: extraOf(you), tonPub: '' }
]
const STATE = () => ({
  sol: me.sol.address,
  evm: me.evm.address,
  extra: extraOf(me),
  accounts: ROWS(),
  active: 0,
  settings: { mainnet: false, mainnetEnabled: false, limits: {}, customChains: [], hiddenChains: TESTNET_HIDDEN, hiddenFamilies: [], appLock: 5, uiScale: 1, hideSmall: false, evmChainId: 11155111 },
  book: [],
  journal: [],
  sites: { [SITE]: { solana: true, evm: true, at: 1 } }
})
beforeAll(async () => {
  fake = installFakeNet((r) => (r.url.startsWith('https://api.devnet.solana.com') ? rpcRoute(devnet)(r) : r.url.startsWith('https://ethereum-sepolia-rpc.publicnode.com') || r.url.startsWith('https://sepolia.drpc.org') ? rpcRoute(sepolia)(r) : undefined))
  const e = core.entropyFromWords(ABANDON.split(' '))
  secure.set('qwallet.seed', `${core.toB64(e)}.${core.toB64(core.seedFromEntropy(e))}`)
  storage.set('qwallet.state', JSON.stringify(STATE()))
  wallet = await import('../src/wallet')
  dapp = await import('../src/dapp')
  await wallet.load()
})
afterEach(async () => {
  await wallet.update((x) => Object.assign(x, STATE()))
})
afterAll(async () => {
  await new Promise((r) => setTimeout(r, 300))
  fake.restore()
})

/** The person's side of the sheet: records every request, does `meanwhile` (a wallet switch, say), then answers. */
function person(answer: Answer, meanwhile?: () => Promise<unknown>) {
  const asked: SiteRequest[] = []
  const approve = async (r: SiteRequest) => {
    asked.push(r)
    await meanwhile?.()
    return answer
  }
  return { asked, approve }
}
const emit = () => undefined
const solTx = (ixs: Parameters<typeof core.compileMessage>[1]) => core.toB64(core.serializeTransaction([new Uint8Array(64)], core.compileMessage(me.sol.address, ixs, BH)))
const PERMIT = (value: string, chainId = 11155111) => ({
  domain: { name: 'USD Coin', version: '2', chainId, verifyingContract: TOKEN },
  types: { Permit: [{ name: 'owner', type: 'address' }, { name: 'spender', type: 'address' }, { name: 'value', type: 'uint256' }, { name: 'nonce', type: 'uint256' }, { name: 'deadline', type: 'uint256' }] },
  primaryType: 'Permit',
  message: { owner: me.evm.address, spender: SPENDER, value, nonce: '0', deadline: '9999999999' }
})

describe('the wallet a request is for signs it, on Android too', () => {
  it('personal_sign: the sheet names the wallet, and its key signs after a switch', async () => {
    const text = '0x' + Buffer.from('login to evil.example').toString('hex')
    const p = person(true, () => wallet.selectAccount(1))
    const sig = (await dapp.dappRequest(SITE, 'evm', 'personal_sign', [text, me.evm.address], p.approve, emit)) as `0x${string}`
    expect(p.asked[0].wallet).toEqual({ name: 'Wallet 1', address: me.evm.address })
    expect((await recoverMessageAddress({ message: { raw: text as `0x${string}` }, signature: sig })).toLowerCase()).toBe(me.evm.address.toLowerCase())
  })

  it('eth_signTypedData_v4: a Permit is signed by its owner, never by the wallet switched to', async () => {
    const typed = PERMIT('1000000')
    const p = person(true, () => wallet.selectAccount(1))
    const sig = (await dapp.dappRequest(SITE, 'evm', 'eth_signTypedData_v4', [me.evm.address, typed], p.approve, emit)) as `0x${string}`
    const signer = await recoverTypedDataAddress({ domain: typed.domain as any, types: { Permit: typed.types.Permit } as any, primaryType: 'Permit', message: { ...typed.message, value: 1000000n, nonce: 0n, deadline: 9999999999n }, signature: sig })
    expect(signer.toLowerCase()).toBe(me.evm.address.toLowerCase())
  })

  it('eth_sendTransaction: sent from the wallet the site asked for, after a switch', async () => {
    const sent = fake.hits('sepolia', 'eth_sendRawTransaction').length
    const p = person(true, () => wallet.selectAccount(1))
    expect(await dapp.dappRequest(SITE, 'evm', 'eth_sendTransaction', [{ from: me.evm.address, to: you.evm.address, value: '0x2386f26fc10000' }], p.approve, emit)).toBe(HASH)
    const raw = fake.hits('sepolia', 'eth_sendRawTransaction')
    expect(raw).toHaveLength(sent + 1)
    expect((await recoverTransactionAddress({ serializedTransaction: raw.at(-1)!.json.params[0] })).toLowerCase()).toBe(me.evm.address.toLowerCase())
  })

  it('a wallet that is gone, or holds another address now, is refused before the fingerprint', async () => {
    const before = fingerprints
    const p = person(true, () => wallet.update((x) => void (x.accounts = [{ ...ROWS()[0], evm: you.evm.address, sol: you.sol.address }, ROWS()[1]])))
    await expect(dapp.dappRequest(SITE, 'evm', 'personal_sign', ['0x68690a', me.evm.address], p.approve, emit)).rejects.toMatchObject({ code: 4100, message: expect.stringMatching(/The wallet "Wallet 1" this request was for is gone/) })
    expect(fingerprints).toBe(before)
  })

  it('connect: switching wallet while the sheet is open cancels the connection', async () => {
    const OTHER = 'https://other.example'
    const p = person(true, () => wallet.selectAccount(1))
    await expect(dapp.dappRequest(OTHER, 'evm', 'eth_requestAccounts', [], p.approve, emit)).rejects.toMatchObject({ code: 4100, message: expect.stringMatching(/You switched away from the wallet/) })
    expect((await wallet.load()).sites?.[OTHER]).toBeUndefined()
  })
})

describe('the fee ceiling shows on Android', () => {
  it('a 98 SOL fee on a 0.0005 SOL transfer is a hard block: "Confirm" does not open it, no fingerprint is asked', async () => {
    const before = fingerprints
    const sent = fake.hits('devnet', 'sendTransaction').length
    const tx = solTx([core.ix.computeUnitLimit(1_400_000), core.ix.computeUnitPrice(70_000n), core.ix.systemTransfer(me.sol.address, you.sol.address, 500_000n)])
    const p = person(true)
    await expect(dapp.dappRequest(SITE, 'solana', 'signAndSendTransaction', { transaction: tx }, p.approve, emit)).rejects.toMatchObject({ code: 4001 })
    expect(p.asked[0]).toMatchObject({ level: 'block', fee: '98 SOL', wallet: { name: 'Wallet 1', address: me.sol.address } })
    expect(p.asked[0].flags).toContainEqual(expect.objectContaining({ level: 'block', code: 'fee-abusive' }))
    expect(fingerprints).toBe(before)
    expect(fake.hits('devnet', 'sendTransaction')).toHaveLength(sent)
  })

  it('a fee above a normal one is a warning with the amount', async () => {
    const tx = solTx([core.ix.computeUnitLimit(200_000), core.ix.computeUnitPrice(100n), core.ix.systemTransfer(me.sol.address, you.sol.address, 1_000_000n)])
    const p = person(true)
    const r = (await dapp.dappRequest(SITE, 'solana', 'signAndSendTransaction', { transaction: tx }, p.approve, emit)) as { signature: string }
    expect(r.signature).toBeTruthy()
    expect(p.asked[0]).toMatchObject({ level: 'warn', fee: '0.02 SOL' })
    expect(p.asked[0].flags).toContainEqual(expect.objectContaining({ level: 'warn', code: 'fee-high', message: expect.stringMatching(/0\.02 SOL/) }))
  })
})

describe('risky but legitimate requests are a «danger» on Android too', () => {
  const approveMax = '0x095ea7b3' + word(BigInt(SPENDER)) + word(MAX)
  it('approve(spender, uint256.max): the red flag is on the sheet, "Confirm anyway" and the fingerprint send it, "Reject" does not', async () => {
    const sent = fake.hits('sepolia', 'eth_sendRawTransaction').length
    const before = fingerprints
    const no = person(false)
    await expect(dapp.dappRequest(SITE, 'evm', 'eth_sendTransaction', [{ from: me.evm.address, to: TOKEN, data: approveMax }], no.approve, emit)).rejects.toMatchObject({ code: 4001 })
    expect(no.asked[0].level).toBe('danger')
    expect(no.asked[0]).not.toHaveProperty('ack')
    expect(no.asked[0].flags).toContainEqual(expect.objectContaining({ level: 'block', code: 'unlimited-approve' }))
    expect(fingerprints).toBe(before)
    expect(fake.hits('sepolia', 'eth_sendRawTransaction')).toHaveLength(sent)
    const yes = person(true)
    expect(await dapp.dappRequest(SITE, 'evm', 'eth_sendTransaction', [{ from: me.evm.address, to: TOKEN, data: approveMax }], yes.approve, emit)).toBe(HASH)
    expect(yes.asked[0].level).toBe('danger')
    // the fingerprint is the confirmation
    expect(fingerprints).toBe(before + 1)
    const raw = fake.hits('sepolia', 'eth_sendRawTransaction')
    expect(raw).toHaveLength(sent + 1)
    expect((await recoverTransactionAddress({ serializedTransaction: raw.at(-1)!.json.params[0] })).toLowerCase()).toBe(me.evm.address.toLowerCase())
  })

  it('an unlimited Permit is a danger signed after the fingerprint; a Permit for another network stays a hard block', async () => {
    const before = fingerprints
    const p = person(true)
    const sig = await dapp.dappRequest(SITE, 'evm', 'eth_signTypedData_v4', [me.evm.address, PERMIT(MAX.toString())], p.approve, emit)
    expect(sig).toMatch(/^0x[0-9a-f]{130}$/)
    expect(p.asked[0].level).toBe('danger')
    expect(p.asked[0].flags).toContainEqual(expect.objectContaining({ level: 'block', code: 'unlimited-approve' }))
    expect(fingerprints).toBe(before + 1)
    const other = person(true)
    await expect(dapp.dappRequest(SITE, 'evm', 'eth_signTypedData_v4', [me.evm.address, PERMIT(MAX.toString(), 1)], other.approve, emit)).rejects.toMatchObject({ code: 4001 })
    expect(other.asked[0].level).toBe('block')
    expect(fingerprints).toBe(before + 1)
  })

  it('the rule itself: a hard block never goes ahead, a danger with "Confirm anyway" (then the fingerprint)', () => {
    expect(dapp.agreed({ level: 'block' }, true)).toBe(false)
    expect(dapp.agreed({ level: 'block' }, false)).toBe(false)
    expect(dapp.agreed({ level: 'danger' }, true)).toBe(true)
    expect(dapp.agreed({ level: 'danger' }, false)).toBe(false)
    expect(dapp.agreed({ level: 'warn' }, true)).toBe(true)
    expect(dapp.agreed({ level: 'ok' }, false)).toBe(false)
  })
})

describe('switching networks, watchAsset and site addresses', () => {
  const sw = (chainId: unknown) => dapp.dappRequest(SITE, 'evm', 'wallet_switchEthereumChain', [{ chainId }], person(true).approve, emit)
  it('a numeric chain id is decimal, a hex string is EIP-3326, anything else is -32602', async () => {
    expect(await sw(11155111)).toBeNull()
    expect(await sw('0xaa36a7')).toBeNull()
    // 56 read as hex would be chain 86; as decimal it is BNB Chain, a main network
    await expect(sw(56)).rejects.toMatchObject({ code: 4902, message: expect.stringMatching(/the other mode/) })
    for (const bad of ['11155111', '0x', 1.5, null]) await expect(sw(bad), String(bad)).rejects.toMatchObject({ code: -32602 })
  })

  it('wallet_watchAsset answers honestly: nothing was added', async () => {
    expect(await dapp.dappRequest(SITE, 'evm', 'wallet_watchAsset', { type: 'ERC20', options: { address: TOKEN } }, person(true).approve, emit)).toBe(false)
  })

  it('a site address in other alphabets gets a warning in the connect sheet', async () => {
    const p = person(false)
    await expect(dapp.dappRequest('https://xn--pple-43d.com', 'evm', 'eth_requestAccounts', [], p.approve, emit)).rejects.toMatchObject({ code: 4001 })
    expect(p.asked[0].level).toBe('warn')
    expect(p.asked[0].flags).toContainEqual({ level: 'warn', code: 'idn', message: 'The site address uses letters from other alphabets: check that this is the right site' })
  })
})

describe('the EVM connector answers dApps the standard way (checked against Uniswap)', () => {
  // Error("Too little received"), the way a router reverts
  const REVERT = '0x08c379a0' + word(32n) + word(19n) + Buffer.from('Too little received').toString('hex').padEnd(64, '0')
  const ask = (method: string, params: unknown, origin = SITE) => dapp.dappRequest(origin, 'evm', method, params, person(true).approve, emit)

  it('a reverted eth_call keeps code 3 and its revert data; the node and the request are not in the message', async () => {
    const was = sepolia.eth_call
    sepolia.eth_call = (_p, req) => new Raw(json({ jsonrpc: '2.0', id: req.json?.id, error: { code: 3, message: 'execution reverted: Too little received', data: REVERT } }))
    const e: any = await ask('eth_call', [{ to: TOKEN, data: '0x12345678' }, 'latest']).catch((x) => x)
    sepolia.eth_call = was
    expect(e).toMatchObject({ code: 3, data: REVERT, message: 'execution reverted: Too little received' })
    expect(e.message).not.toMatch(/publicnode|drpc|http|Request body/)
  })

  it('reads a site may need: block receipts, sync state; a node that does not answer is -32603', async () => {
    const was = { ...sepolia }
    sepolia.eth_getBlockReceipts = () => []
    sepolia.eth_syncing = () => false
    sepolia.eth_estimateGas = () => new Raw('reset')
    expect(await ask('eth_getBlockReceipts', ['latest'], 'https://reads.example')).toEqual([])
    expect(await ask('eth_syncing', [])).toBe(false)
    await expect(ask('eth_estimateGas', [{ from: me.evm.address, to: you.evm.address }])).rejects.toMatchObject({ code: -32603, message: 'The network node did not respond: try again' })
    for (const k of Object.keys(sepolia)) if (!(k in was)) delete sepolia[k]
    Object.assign(sepolia, was)
  })

  it('permissions in the EIP-2255 shape; wallet_revokePermissions disconnects the site and tells the page', async () => {
    expect(await ask('wallet_getPermissions', [])).toEqual([{ invoker: SITE, parentCapability: 'eth_accounts', caveats: [{ type: 'restrictReturnedAccounts', value: [me.evm.address] }], date: expect.any(Number) }])
    const events: [string, unknown][] = []
    expect(await dapp.dappRequest(SITE, 'evm', 'wallet_revokePermissions', [{ eth_accounts: {} }], person(true).approve, (ev, d) => events.push([ev, d]))).toBeNull()
    expect(events).toEqual([['accountsChanged', []]])
    expect((await wallet.load()).sites?.[SITE]?.evm).toBeUndefined()
    expect(await ask('eth_accounts', [])).toEqual([])
    expect(await ask('wallet_getPermissions', [])).toEqual([])
  })
})
