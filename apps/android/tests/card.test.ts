// Card top-ups on Android (src/wallet.ts, src/evmswap-flow.ts): a card is saved per wallet and its deposit addresses
// only after the fingerprint; a plain send to its address goes into the history as "KAST card top-up" and
// turns "on card" once confirmed; anything but the saved address (typed, forged, another coin) is refused, and a
// LI.FI answer that pays someone other than the card is blocked. Storage and the secure store are in-memory stubs;
// a fake Arbitrum node and a recorded LI.FI quote: nothing leaves the machine. Card addresses are made-up bytes.
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import * as core from '@qwallet/core'
import { swapTokens } from '@qwallet/core/evm/swapList'
import { installFakeNet, json, rpcRoute, RpcFail, type FakeNet, type Req } from '../../../packages/core/tests/reliability/helpers/fakeNet'
import { ABANDON, keysOf } from '../../../packages/core/tests/reliability/helpers/phrases'

const storage = new Map<string, string>()
let secret: string | null = null
let fingerprints = 0
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: async (k: string) => storage.get(k) ?? null, setItem: async (k: string, v: string) => void storage.set(k, v), removeItem: async (k: string) => void storage.delete(k) }
}))
vi.mock('expo-secure-store', () => ({ WHEN_UNLOCKED_THIS_DEVICE_ONLY: 1, getItemAsync: async () => (fingerprints++, secret), setItemAsync: async () => undefined, deleteItemAsync: async () => undefined }))
vi.mock('expo-local-authentication', () => ({ authenticateAsync: async () => ({ success: true }), hasHardwareAsync: async () => true, isEnrolledAsync: async () => true }))

const me = keysOf(ABANDON, 0)
const CARD_EVM = '0x' + '12'.repeat(20)
const OTHER_EVM = '0x' + '34'.repeat(20)
const CARD_SOL = core.b58.encode(new Uint8Array(32).fill(9))
const RECORDED = '0xf153b67e34d0EaDaE057B41FA45082F353707CC1'
const dir = resolve(dirname(fileURLToPath(import.meta.url)), '../../../packages/core/tests/vectors/lifi')
const quoteFor = () => JSON.parse(readFileSync(resolve(dir, 'quote-arb-usdc-eth.json'), 'utf8').split(RECORDED).join(me.evm.address).split(RECORDED.slice(2).toLowerCase()).join(me.evm.address.slice(2).toLowerCase()))
const USDC = swapTokens(42161).find((t) => t.symbol === 'USDC')!
const ETH = swapTokens(42161).find((t) => t.id === 'native')!
const HASH = '0x' + 'ab'.repeat(32)
const word = (n: bigint) => '0x' + n.toString(16).padStart(64, '0')
const ARB = ['https://arbitrum-one-rpc.publicnode.com', 'https://arb1.arbitrum.io/rpc', 'https://arbitrum.drpc.org']
const arbitrum = (r: Req) =>
  rpcRoute({
    eth_chainId: () => '0xa4b1',
    eth_call: ([call]) => {
      const sel = String(call?.data || call?.input || '').slice(0, 10)
      if (sel === '0x70a08231') return word(1000n * 10n ** 6n) // balanceOf
      if (sel === '0xa9059cbb') return word(1n) // transfer
      if (sel === '0xdd62ed3e') return word(0n) // allowance
      if (sel === '0x313ce567') return word(6n) // decimals
      return new RpcFail(3, 'execution reverted')
    },
    eth_getCode: () => '0x',
    eth_getLogs: () => [],
    eth_getBalance: () => '0x' + (10n ** 17n).toString(16),
    eth_simulateV1: () => new RpcFail(-32601, 'the method eth_simulateV1 does not exist'),
    eth_estimateGas: () => '0xb411',
    eth_maxPriorityFeePerGas: () => '0x0',
    eth_gasPrice: () => '0x989680',
    eth_getBlockByNumber: () => ({ number: '0x10', hash: '0x' + '11'.repeat(32), parentHash: '0x' + '22'.repeat(32), timestamp: '0x6553f100', baseFeePerGas: '0x989680', gasLimit: '0x1c9c380', gasUsed: '0x0', transactions: [] }),
    eth_blockNumber: () => '0x10',
    eth_getTransactionCount: () => '0x0',
    eth_sendRawTransaction: () => HASH,
    eth_getTransactionReceipt: ([h]) => ({ blockHash: '0x' + '11'.repeat(32), blockNumber: '0x10', contractAddress: null, cumulativeGasUsed: '0xb411', effectiveGasPrice: '0x989680', from: me.evm.address, gasUsed: '0xb411', logs: [], logsBloom: '0x' + '00'.repeat(256), status: '0x1', to: USDC.id, transactionHash: h, transactionIndex: '0x0', type: '0x2' })
  })(r)

let fake: FakeNet
let quote: any = quoteFor()
let wallet: typeof import('../src/wallet')
let flow: typeof import('../src/evmswap-flow')
let store: import('../src/wallet').Store
const kast = (deposits: core.CardDeposit[]): core.Card => ({ id: 'k1', provider: 'kast', name: 'My KAST', last4: '4242', deposits, added: 1 })
const usdcAsset = { chain: 'evm' as const, chainId: 42161, chainName: 'Arbitrum', id: USDC.id, symbol: 'USDC', decimals: 6, amount: String(100n * 10n ** 6n), ui: '100' }

beforeAll(async () => {
  fake = installFakeNet((r) => {
    if (r.url.startsWith('https://li.quest/v1/quote')) return json(quote)
    if (ARB.some((u) => r.url.startsWith(u))) return arbitrum(r)
    if (r.url.includes('coingecko') || r.url.includes('llama')) return json({})
    return undefined
  })
  const e = core.entropyFromWords(ABANDON.split(' '))
  secret = `${core.toB64(e)}.${core.toB64(core.seedFromEntropy(e))}`
  const hiddenChains = core.EVM_CHAINS.filter((c) => !c.testnet && c.id !== 42161).map((c) => c.id)
  store = { sol: me.sol.address, evm: me.evm.address, extra: {}, active: 0, accounts: [], settings: { mainnet: true, mainnetEnabled: true, limits: {}, customChains: [], hiddenChains, hiddenFamilies: [], appLock: 5, uiScale: 1, hideSmall: false }, book: [], journal: [] }
  storage.set('qwallet.state', JSON.stringify(store))
  wallet = await import('../src/wallet')
  flow = await import('../src/evmswap-flow')
  store = await wallet.load()
})
afterAll(async () => {
  await new Promise((r) => setTimeout(r, 300))
  fake.restore()
})

describe('saving a card', () => {
  it('a new card asks for the fingerprint and is kept for this wallet only', async () => {
    const before = fingerprints
    const s = await wallet.saveCard(kast([{ net: 'arbitrum', coin: 'USDC', address: CARD_EVM }, { net: 'solana', coin: 'USDC', address: CARD_SOL }]))
    expect(fingerprints).toBe(before + 1)
    expect(wallet.cardsOf(s)).toHaveLength(1)
    expect(wallet.cardsOf({ ...s, sol: me.sol.address.replace(/.$/, '1'), evm: OTHER_EVM })).toEqual([])
    // nothing but what the card's app shows: no number, CVV or login fields exist
    expect(Object.keys(JSON.parse(storage.get('qwallet.state')!).cards[wallet.cardWallet(s)][0]).sort()).toEqual(['added', 'deposits', 'id', 'last4', 'name', 'provider'])
  })
  it('a new name alone needs no fingerprint; a changed address does', async () => {
    let before = fingerprints
    let s = await wallet.saveCard({ ...wallet.cardsOf(await wallet.load())[0], name: 'Main' })
    expect(fingerprints).toBe(before)
    expect(wallet.cardsOf(s)[0].name).toBe('Main')
    before = fingerprints
    s = await wallet.saveCard({ ...wallet.cardsOf(s)[0], deposits: [{ net: 'arbitrum', coin: 'USDC', address: OTHER_EVM }, { net: 'solana', coin: 'USDC', address: CARD_SOL }] })
    expect(fingerprints).toBe(before + 1)
    s = await wallet.saveCard({ ...wallet.cardsOf(s)[0], deposits: [{ net: 'arbitrum', coin: 'USDC', address: CARD_EVM }, { net: 'solana', coin: 'USDC', address: CARD_SOL }] })
    store = s
  })
  it('a wrong address or a coin KAST does not take is refused before any fingerprint', async () => {
    const before = fingerprints
    await expect(wallet.saveCard(kast([{ net: 'arbitrum', coin: 'USDC', address: CARD_SOL }]))).rejects.toThrow(/USDC on Arbitrum/)
    await expect(wallet.saveCard(kast([{ net: 'base', coin: 'USDT', address: CARD_EVM }]))).rejects.toThrow(/does not accept USDT/)
    expect(fingerprints).toBe(before)
  })
  it('poisoning checks: the wallet itself is refused; a lookalike of the old address is a block', async () => {
    const s = await wallet.load()
    expect((await wallet.checkCardAddress(s, 'evm', me.evm.address)).level).toBe('block')
    const look = CARD_EVM.slice(0, 8) + '9'.repeat(28) + CARD_EVM.slice(-6)
    expect(await wallet.checkCardAddress(s, 'evm', look, { cardId: 'k1', net: 'arbitrum', coin: 'USDC' }, CARD_EVM)).toMatchObject({ level: 'block', code: 'lookalike' })
    // a plain send to a lookalike of a card's address is caught too
    expect(await wallet.checkTo(s, 'evm', look)).toMatchObject({ level: 'block', code: 'lookalike' })
  })
})

describe('a top-up', () => {
  it('a plain send to the saved address: "Card top-up", journalled as kind card, "on card" once confirmed', async () => {
    const s = await wallet.load()
    const r = core.cardRecipient(wallet.cardsOf(s)[0], { net: 'arbitrum', coin: 'USDC' })
    const p = await wallet.prepareSend(s, usdcAsset as any, '25', CARD_EVM, false, r)
    expect(p).toMatchObject({ title: 'Card top-up', to: { address: CARD_EVM, label: 'KAST card' } })
    expect(p.level).not.toBe('block')
    const e = await wallet.confirm(p.id)
    expect(e).toMatchObject({ kind: 'card', title: 'KAST card top-up', status: 'sent', to: CARD_EVM, card: { id: 'k1', provider: 'KAST', net: 'arbitrum', coin: 'USDC', usd: 25 } })
    expect(core.cardStatus(e).text).toBe('in transit')
    for (let i = 0; i < 50 && (await wallet.load()).journal.find((j) => j.id === p.id)!.status === 'sent'; i++) await new Promise((r) => setTimeout(r, 20))
    const done = (await wallet.load()).journal.find((j) => j.id === p.id)!
    expect(core.cardStatus(done).text).toBe('on card')
    expect(core.cardTotals((await wallet.load()).journal, 'k1')).toEqual({ arrived: 25, onWay: 0 })
    expect(core.activityText(done)).toEqual({ title: 'KAST card top-up', flow: '25 USDC · Arbitrum' })
  })
  it('refused: another address, a forged recipient, another coin', async () => {
    const s = await wallet.load()
    const r = core.cardRecipient(wallet.cardsOf(s)[0], { net: 'arbitrum', coin: 'USDC' })
    await expect(wallet.prepareSend(s, usdcAsset as any, '5', OTHER_EVM, false, r)).rejects.toThrow(/only top up a saved card address/)
    await expect(wallet.prepareSend(s, usdcAsset as any, '5', OTHER_EVM, false, { ...r, address: OTHER_EVM } as any)).rejects.toThrow(/only top up a saved card address/)
    const eth = { ...usdcAsset, id: 'native', symbol: 'ETH', decimals: 18, amount: String(10n ** 18n), ui: '1' }
    await expect(wallet.prepareSend(s, eth as any, '0.01', CARD_EVM, false, r)).rejects.toThrow(/accepts only USDC on Arbitrum/)
  })
  it('LI.FI to the card: a forged receiver throws; an answer paying the wallet instead of the card is blocked, never pending', async () => {
    const s = await wallet.load()
    const forged = { cardId: 'k1', cardName: 'x', provider: 'KAST', net: 'arbitrum', coin: 'USDC', address: OTHER_EVM, label: 'KAST card' } as any
    await expect(flow.quoteEvm(s, ETH, USDC, '0.01', 0.005, forged)).rejects.toThrow(/Unknown recipient/)
    quote = quoteFor() // USDC → ETH for the wallet itself
    const r = core.cardRecipient(wallet.cardsOf(s)[0], { net: 'arbitrum', coin: 'USDC' })
    // the recorded answer is USDC → ETH: asked as ETH → USDC to the card, every mismatch blocks it
    const { preview } = await flow.prepareEvm(s, ETH, USDC, '0.01', 0.005, r)
    expect(preview.level).toBe('block')
    expect(preview.flags.map((f) => f.message).join(' ')).toMatch(/The recipient in the quote is not this wallet/)
    expect(preview.to).toEqual({ address: CARD_EVM, label: 'KAST card' })
    await expect(wallet.confirm(preview.id)).rejects.toThrow()
    expect(fake.hits('arbitrum', 'eth_sendRawTransaction').length).toBe(1) // only the plain send above
  })
})

describe('"Check address" and the 30-day reminder', () => {
  it('a saved address gets its date; a new name keeps it', async () => {
    let s = await wallet.load()
    const c = wallet.cardsOf(s)[0]
    const at = c.deposits.find((d) => d.net === 'arbitrum')!.saved!
    expect(at).toBeGreaterThan(0)
    s = await wallet.saveCard({ ...c, name: 'Once more' })
    expect(wallet.cardsOf(s)[0].deposits.find((d) => d.net === 'arbitrum')!.saved).toBe(at)
  })
  it('the check reads the chain only, keeps its verdict on the deposit and sends nothing', async () => {
    const sends = fake.hits('arbitrum', 'eth_sendRawTransaction').length
    const s = await wallet.load()
    const v = await wallet.checkCardDeposit(s, 'k1', { net: 'arbitrum', coin: 'USDC' })
    expect(v.lines[v.lines.length - 1]).toBe('Only the KAST app can do a full check')
    const d = wallet.cardsOf(await wallet.load())[0].deposits.find((x) => x.net === 'arbitrum')!
    expect(d.check).toMatchObject({ tone: v.tone, title: v.title })
    expect(Date.now() - d.check!.at).toBeLessThan(60_000)
    expect(fake.hits('arbitrum', 'eth_sendRawTransaction').length).toBe(sends)
    await expect(wallet.checkCardDeposit(s, 'k1', { net: 'base', coin: 'USDC' })).rejects.toThrow(/not found/)
  })
})
