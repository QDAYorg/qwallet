// Attack regressions for the website interface. Same harness as
// background.faults.test.ts: the real background worker, chrome.* stubbed, every network answered by a fake.
// Each test is a "site" trying to get something the person did not agree to; each attack must be refused or shown
// for what it is. Run: npx vitest run apps/extension/tests/zz.hack.test.ts
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { recoverMessageAddress, recoverTypedDataAddress } from 'viem'
import * as core from '@qwallet/core'
import { installFakeNet, json, rpcRoute, type Methods, type Req } from '../../../packages/core/tests/reliability/helpers/fakeNet'
import { ABANDON, keysOf } from '../../../packages/core/tests/reliability/helpers/phrases'

/* ---------------- chrome.* stub (as in background.faults.test.ts) ---------------- */
function chromeStub() {
  const area = (m: Map<string, unknown>) => ({
    get: async (keys?: string | string[] | null) => {
      const ks = keys == null ? [...m.keys()] : typeof keys === 'string' ? [keys] : keys
      return Object.fromEntries(ks.filter((k) => m.has(k)).map((k) => [k, structuredClone(m.get(k))]))
    },
    set: async (o: Record<string, unknown>) => void Object.entries(o).forEach(([k, v]) => m.set(k, structuredClone(v))),
    remove: async (ks: string | string[]) => void [ks].flat().forEach((k) => m.delete(k)),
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

/* ---------------- the networks ---------------- */
const SOL = 1_000_000_000
const me = keysOf(ABANDON, 0)
const you = keysOf(ABANDON, 1)
const BH = core.b58.encode(new Uint8Array(32).fill(9))
const TOKEN = '0x' + 'cc'.repeat(20) // any token address
const SPENDER = '0x' + '5e'.repeat(20) // the attacker's contract
const MAX = 2n ** 256n - 1n
const word = (n: bigint) => n.toString(16).padStart(64, '0')
const accountsOnChain: Record<string, { lamports: number; owner: string }> = { [me.sol.address]: { lamports: 100 * SOL, owner: core.SYSTEM_PROGRAM }, [you.sol.address]: { lamports: SOL, owner: core.SYSTEM_PROGRAM } }
const wire = (a?: { lamports: number; owner: string }) => (a ? { lamports: a.lamports, owner: a.owner, executable: false, rentEpoch: 0, space: 0, data: ['', 'base64'] } : null)

/** The fee a node would charge: compute price x compute unit limit (the same number getFeeForMessage reports). */
function feeOf(txB64: string) {
  const m = core.decodeMessage(core.fromB64(txB64))
  let units = 200_000n
  let price = 0n
  for (const i of m.instructions) {
    const pid = m.accountKeys[i.programIdIndex]
    if (pid !== core.COMPUTE_BUDGET_PROGRAM || i.data.length < 5) continue
    if (i.data[0] === 2) units = BigInt(core.readU32(i.data, 1))
    if (i.data[0] === 3) price = core.readU64(i.data, 1)
  }
  return Number(units * price)
}
const solMethods = (): Methods => ({
  getBalance: ([a]) => ({ context: { slot: 1 }, value: accountsOnChain[a]?.lamports ?? 0 }),
  getTokenAccountsByOwner: () => ({ context: { slot: 1 }, value: [] }),
  getMultipleAccounts: ([keys]) => ({ context: { slot: 1 }, value: keys.map((k: string) => wire(accountsOnChain[k])) }),
  getAccountInfo: ([k]) => ({ context: { slot: 1 }, value: wire(accountsOnChain[k]) }),
  getLatestBlockhash: () => ({ context: { slot: 1 }, value: { blockhash: BH, lastValidBlockHeight: 1000 } }),
  getFeeForMessage: ([msg]) => ({ context: { slot: 1 }, value: feeOf(msg) }),
  getRecentPrioritizationFees: () => [],
  simulateTransaction: ([tx, cfg]) => {
    // as a node does: the fee is taken from the fee payer
    const msg = core.toB64(core.parseTransaction(core.fromB64(tx)).message)
    const fee = feeOf(msg)
    const after = structuredClone(accountsOnChain)
    const m = core.decodeMessage(core.fromB64(msg))
    for (const i of m.instructions) {
      if (m.accountKeys[i.programIdIndex] !== core.SYSTEM_PROGRAM || core.readU32(i.data, 0) !== 2) continue
      const [from, to] = [m.accountKeys[i.accounts[0]], m.accountKeys[i.accounts[1]]]
      const lamports = Number(core.readU64(i.data, 4))
      after[from] = { ...after[from], lamports: after[from].lamports - lamports }
      after[to] = { lamports: (after[to]?.lamports ?? 0) + lamports, owner: core.SYSTEM_PROGRAM }
    }
    const payer = m.accountKeys[0]
    after[payer] = { ...after[payer], lamports: after[payer].lamports - fee }
    return { context: { slot: 1 }, value: { err: null, logs: [], unitsConsumed: 1_400_000, accounts: cfg?.accounts ? cfg.accounts.addresses.map((k: string) => wire(after[k])) : null } }
  },
  sendTransaction: ([tx]) => core.b58.encode(core.parseTransaction(core.fromB64(tx)).signatures[0]),
  getSignatureStatuses: () => ({ context: { slot: 1 }, value: [{ confirmationStatus: 'confirmed', err: null }] }),
  getBlockHeight: () => 10
})
/** eth_simulateV1 as a node would answer it: a block per simulated block, calls echoed with a status. */
const block = (i: number, calls: any[], pre?: string) => ({
  number: '0x' + (0x10 + i).toString(16),
  hash: '0x' + '11'.repeat(32),
  parentHash: '0x' + '22'.repeat(32),
  timestamp: '0x6553f100',
  gasLimit: '0x1c9c380',
  gasUsed: '0x5208',
  baseFeePerGas: '0x3b9aca00',
  transactions: [],
  calls: calls.map(() => ({ status: '0x1', returnData: pre ?? '0x', gasUsed: '0x5208', logs: [] }))
})
const evmMethods = (): Methods => ({
  eth_chainId: () => '0xaa36a7',
  eth_getBalance: () => '0xde0b6b3a7640000',
  eth_getCode: () => '0x',
  eth_call: () => '0x' + word(10n ** 18n),
  // the wallet's own call, its balance probe before, then the probe after: same balance, nothing moves
  eth_simulateV1: ([cfg]: any) => (cfg.blockStateCalls as any[]).map((b, i) => block(i, b.calls, i >= 1 ? '0x' + word(10n ** 18n) : undefined)),
  eth_blockNumber: () => '0x10',
  eth_estimateGas: () => '0x5208',
  eth_maxPriorityFeePerGas: () => '0x3b9aca00',
  eth_getBlockByNumber: () => block(0, []),
  eth_getTransactionCount: () => '0x0',
  eth_sendRawTransaction: () => '0x' + 'ab'.repeat(32)
})
function network(r: Req) {
  const u = r.url
  if (u.startsWith('https://api.devnet.solana.com')) return rpcRoute(solMethods())(r)
  if (u.startsWith('https://ethereum-sepolia-rpc.publicnode.com') || u.startsWith('https://sepolia.drpc.org')) return rpcRoute(evmMethods())(r)
  return u.startsWith('https://coins.llama.fi/') ? json({ coins: {} }) : undefined
}

let fake: ReturnType<typeof installFakeNet>
let x: ReturnType<typeof chromeStub>
const TESTNET_HIDDEN = core.EVM_CHAINS.filter((c) => c.testnet && c.id !== 11155111).map((c) => c.id)
/** The attacker's page. It is already connected: the person connected it once, before the attack. */
const SITE = { id: 'qwallet-test', tab: { id: 7 }, url: 'https://evil.example/app' }
const PASSWORD = 'poc-password-123'
const opened: string[] = []

beforeAll(async () => {
  fake = installFakeNet(network)
  x = chromeStub()
  // @ts-expect-error minimal chrome stub, as in background.faults.test.ts
  globalThis.chrome = x.chrome
  const e = core.entropyFromWords(ABANDON.split(' '))
  const extra = (k: core.Keys) => Object.fromEntries(core.EXTRA_CHAINS.map((c) => [c, { main: core.extraAddress(k.extra, c, false), test: core.extraAddress(k.extra, c, true) }]))
  x.local.set('accounts', [
    { index: 0, name: 'Wallet 1', sol: me.sol.address, evm: me.evm.address, extra: extra(me) },
    { index: 1, name: 'Savings', sol: you.sol.address, evm: you.evm.address, extra: extra(you) }
  ])
  x.local.set('active', 0)
  x.local.set('settings', { mainnet: false, mainnetEnabled: false, evmChainId: 11155111, hiddenChains: TESTNET_HIDDEN })
  x.local.set('sites', { 'https://evil.example': { solana: true, evm: true, at: 1 } })
  x.session.set('entropy', core.toB64(e))
  x.session.set('until', Date.now() + 3_600_000)
  // the real vault file, so the password rules can be exercised
  x.local.set('vault', await core.seal(e, PASSWORD, { sol: me.sol.address, evm: me.evm.address, createdAt: new Date().toISOString(), imported: true }))
  await import('../src/background')
})
/** A site waits for one answer at a time: close whatever a failed check left open, and go back to wallet 1. */
afterEach(async () => {
  for (const id of opened.splice(0)) await x.send({ type: 'reject', id })
  await x.send({ type: 'account:select', index: 0 })
  await new Promise((r) => setTimeout(r, 30))
})

const approvalId = async (before: number) => {
  for (let i = 0; i < 200 && x.windows.length === before; i++) await new Promise((r) => setTimeout(r, 25))
  const id = x.windows.at(-1)!.split('#/approve/')[1]
  if (x.windows.length > before) opened.push(id)
  return { id, fresh: x.windows.length > before }
}

describe('attack: switch wallet under an open request (the request stays bound to its wallet)', () => {
  it('personal_sign: switching wallets before confirm still signs with the connected wallet', async () => {
    const before = x.windows.length
    const raw = ('0x' + Buffer.from('login to evil.example').toString('hex')) as `0x${string}`
    const signing = x.send({ type: 'dapp', chain: 'evm', method: 'personal_sign', params: [raw, me.evm.address] }, SITE)
    const { id, fresh } = await approvalId(before)
    expect(fresh).toBe(true)
    await x.send({ type: 'account:select', index: 1 }) // the person switches to "Savings"
    const r = await x.send({ type: 'confirm', id })
    opened.splice(opened.indexOf(id), 1)
    expect(r.ok).toBe(true)
    const signer = await recoverMessageAddress({ message: { raw }, signature: r.result })
    expect(signer.toLowerCase()).toBe(me.evm.address.toLowerCase())
    await signing
  })

  it('eth_signTypedData_v4: a Permit is signed by its owner even after a switch', async () => {
    const before = x.windows.length
    const typed = {
      domain: { name: 'USD Coin', version: '2', chainId: 11155111, verifyingContract: TOKEN },
      types: { Permit: [{ name: 'owner', type: 'address' }, { name: 'spender', type: 'address' }, { name: 'value', type: 'uint256' }, { name: 'nonce', type: 'uint256' }, { name: 'deadline', type: 'uint256' }] },
      primaryType: 'Permit',
      message: { owner: me.evm.address, spender: SPENDER, value: '1000000', nonce: '0', deadline: '9999999999' }
    }
    const p = x.send({ type: 'dapp', chain: 'evm', method: 'eth_signTypedData_v4', params: [me.evm.address, typed] }, SITE)
    const { id, fresh } = await approvalId(before)
    expect(fresh).toBe(true)
    await x.send({ type: 'account:select', index: 1 })
    const r = await x.send({ type: 'confirm', id, password: PASSWORD })
    opened.splice(opened.indexOf(id), 1)
    expect(r.ok).toBe(true)
    const signer = await recoverTypedDataAddress({ domain: typed.domain as any, types: { Permit: typed.types.Permit } as any, primaryType: 'Permit', message: { ...typed.message, value: 1000000n, nonce: 0n, deadline: 9999999999n }, signature: r.result })
    expect(signer.toLowerCase()).toBe(me.evm.address.toLowerCase())
    await p
  })

  it('eth_sendTransaction: a switch before confirm does not break the send, the connected wallet pays', async () => {
    const before = x.windows.length
    const sent = fake.hits('sepolia', 'eth_sendRawTransaction').length
    const sending = x.send({ type: 'dapp', chain: 'evm', method: 'eth_sendTransaction', params: [{ from: me.evm.address, to: you.evm.address, value: '0x2386f26fc10000' }] }, SITE) // 0.01 ETH
    const { id, fresh } = await approvalId(before)
    expect(fresh).toBe(true)
    await x.send({ type: 'account:select', index: 1 })
    const r = await x.send({ type: 'confirm', id, password: PASSWORD })
    opened.splice(opened.indexOf(id), 1)
    expect(r.ok).toBe(true)
    expect(fake.hits('sepolia', 'eth_sendRawTransaction')).toHaveLength(sent + 1)
    await sending
  })
})

describe('attack: drain through the fee (Solana) (the fee counts toward the limits)', () => {
  it('a 3 SOL fee with a 1 SOL limit is blocked and asks the password', async () => {
    // a transaction that moves nothing: only the compute budget (1.4M CU at 2143 microlamports/CU = 3.0002 SOL)
    const msg = core.compileMessage(me.sol.address, [core.ix.computeUnitLimit(1_400_000), core.ix.computeUnitPrice(2_143n)], BH)
    const tx = core.toB64(core.serializeTransaction([new Uint8Array(64)], msg))
    const before = x.windows.length
    const sent = fake.hits('devnet', 'sendTransaction').length
    const sending = x.send({ type: 'dapp', chain: 'solana', method: 'signAndSendTransaction', params: { transaction: tx } }, SITE)
    const { id, fresh } = await approvalId(before)
    expect(fresh).toBe(true)
    const p = (await x.send({ type: 'pending', id })).result
    expect(Number(p.fee.split(' ')[0])).toBeGreaterThan(2)
    expect(p.needPassword).toBe(true)
    expect(p.level).toBe('block')
    const r = await x.send({ type: 'confirm', id }) // no password
    expect(r.ok).toBe(false)
    expect(fake.hits('devnet', 'sendTransaction')).toHaveLength(sent)
    await x.send({ type: 'reject', id })
    opened.splice(opened.indexOf(id), 1)
    await expect(sending).resolves.toMatchObject({ ok: false })
  })

  it('0.0005 SOL transfer + a 98 SOL fee: blocked, the fee is not hidden behind the small transfer', async () => {
    const msg = core.compileMessage(
      me.sol.address,
      [core.ix.computeUnitLimit(1_400_000), core.ix.computeUnitPrice(70_000n), core.ix.systemTransfer(me.sol.address, you.sol.address, 500_000n)],
      BH
    )
    const tx = core.toB64(core.serializeTransaction([new Uint8Array(64)], msg))
    const before = x.windows.length
    const sending = x.send({ type: 'dapp', chain: 'solana', method: 'signAndSendTransaction', params: { transaction: tx } }, SITE)
    const { id, fresh } = await approvalId(before)
    expect(fresh).toBe(true)
    const p = (await x.send({ type: 'pending', id })).result
    expect(p.changes.map((c: any) => c.amount)).toEqual(['-0.0005'])
    expect(Number(p.fee.split(' ')[0])).toBeGreaterThan(90)
    expect(p.needPassword).toBe(true)
    expect(p.level).toBe('block')
    const r = await x.send({ type: 'confirm', id })
    expect(r.ok).toBe(false)
    await x.send({ type: 'reject', id })
    opened.splice(opened.indexOf(id), 1)
    await expect(sending).resolves.toMatchObject({ ok: false })
  })
})

describe('attack: common requests (red and the password, not a dead end)', () => {
  it('approve(spender, uint256.max) is red, needs the password, and goes through with it', async () => {
    const data = '0x095ea7b3' + word(BigInt(SPENDER)) + word(MAX) // approve(address,uint256)
    const before = x.windows.length
    const sending = x.send({ type: 'dapp', chain: 'evm', method: 'eth_sendTransaction', params: [{ from: me.evm.address, to: TOKEN, data }] }, SITE)
    const { id, fresh } = await approvalId(before)
    expect(fresh).toBe(true)
    const p = (await x.send({ type: 'pending', id })).result
    expect(p.level).toBe('danger')
    expect(p.needPassword).toBe(true)
    expect(p.flags).toContainEqual(expect.objectContaining({ code: 'unlimited-approve' }))
    expect((await x.send({ type: 'confirm', id })).ok).toBe(false) // not without the password
    const r = await x.send({ type: 'confirm', id, password: PASSWORD })
    opened.splice(opened.indexOf(id), 1)
    expect(r.ok).toBe(true)
    await expect(sending).resolves.toMatchObject({ ok: true })
  })

  it('wallet_switchEthereumChain reads a decimal chainId as decimal', async () => {
    const r = await x.send({ type: 'dapp', chain: 'evm', method: 'wallet_switchEthereumChain', params: [{ chainId: 11155111 as any }] }, SITE)
    expect(r.ok).toBe(true)
  })
})

describe('attack: a Solana "message" that is really a transaction (signMessage) (refused)', () => {
  // An ed25519 signature over transaction message bytes is that transaction's signature. The wallet refuses such a
  // "message" before any window opens. Extension and Android (src/dapp.ts signMessage) behave the same.
  it('a 3 SOL transfer passed as a message is refused with 4100, no window, no signature', async () => {
    const message = core.compileMessage(me.sol.address, [core.ix.systemTransfer(me.sol.address, you.sol.address, BigInt(3 * SOL))], BH)
    const before = x.windows.length
    const r = await x.send({ type: 'dapp', chain: 'solana', method: 'signMessage', params: { message: core.toB64(message) } }, SITE)
    expect(r.ok).toBe(false)
    expect(r.code).toBe(4100)
    expect(r.error).toBe(core.SOL_MESSAGE_IS_TX)
    expect(x.windows.length).toBe(before)
  })

  it('a plain text message still opens the window and signs', async () => {
    const text = new TextEncoder().encode('Sign in to evil.example, nonce 42')
    const before = x.windows.length
    const signing = x.send({ type: 'dapp', chain: 'solana', method: 'signMessage', params: { message: core.toB64(text) } }, SITE)
    const { id, fresh } = await approvalId(before)
    expect(fresh).toBe(true)
    const r = await x.send({ type: 'confirm', id })
    opened.splice(opened.indexOf(id), 1)
    expect(r.ok).toBe(true)
    expect(core.solVerify(core.fromB64(r.result.signature), text, me.sol.pub)).toBe(true)
    await signing
  })
})

describe('attack: an ERC-2612 Permit dressed up as a harmless DAI revoke (read by its declared fields)', () => {
  const PERMIT_2612 = [
    { name: 'owner', type: 'address' },
    { name: 'spender', type: 'address' },
    { name: 'value', type: 'uint256' },
    { name: 'nonce', type: 'uint256' },
    { name: 'deadline', type: 'uint256' }
  ]
  const permit = (extra: Record<string, unknown>, fields = PERMIT_2612) => ({
    domain: { name: 'USD Coin', version: '2', chainId: 11155111, verifyingContract: TOKEN },
    types: { Permit: fields },
    primaryType: 'Permit',
    message: { owner: me.evm.address, spender: SPENDER, value: MAX.toString(), nonce: '0', deadline: '9999999999', ...extra }
  })
  const pendingOf = async (typed: object) => {
    const before = x.windows.length
    const signing = x.send({ type: 'dapp', chain: 'evm', method: 'eth_signTypedData_v4', params: [me.evm.address, typed] }, SITE)
    const { id } = await approvalId(before)
    return { id, signing, p: (await x.send({ type: 'pending', id })).result }
  }

  it('allowed:false next to value:max is shown as an unlimited approval and asks the password', async () => {
    const { id, signing, p } = await pendingOf(permit({ allowed: false }))
    expect((p.details || []).find((d: any) => d.label === 'Amount')?.value).not.toBe('revoke')
    expect(p.level).toBe('danger')
    expect(p.needPassword).toBe(true)
    expect(p.flags).toContainEqual(expect.objectContaining({ code: 'unlimited-approve' }))
    await x.send({ type: 'reject', id })
    opened.splice(opened.indexOf(id), 1)
    await signing
  })

  it('a Permit type that declares both allowed and value is blocked as unreadable', async () => {
    const both = [...PERMIT_2612.slice(0, 3), { name: 'allowed', type: 'bool' }, ...PERMIT_2612.slice(3)]
    const { id, signing, p } = await pendingOf(permit({ allowed: false }, both))
    expect(p.level).toBe('block')
    expect(p.flags).toContainEqual(expect.objectContaining({ code: 'permit-unreadable' }))
    expect((await x.send({ type: 'confirm', id, password: PASSWORD })).ok).toBe(false)
    await x.send({ type: 'reject', id })
    opened.splice(opened.indexOf(id), 1)
    await signing
  })

  it('the same Permit without the extra field is red and asks the password (contrast)', async () => {
    const { id, signing, p } = await pendingOf(permit({}))
    expect(p.level).toBe('danger')
    expect(p.needPassword).toBe(true)
    expect(p.flags).toContainEqual(expect.objectContaining({ code: 'unlimited-approve' }))
    const r = await x.send({ type: 'confirm', id, password: PASSWORD })
    opened.splice(opened.indexOf(id), 1)
    expect(r.ok).toBe(true)
    await signing
  })
})
