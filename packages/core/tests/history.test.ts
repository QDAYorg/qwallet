// The history's labels: well-known programs and contracts (known.ts), the words of a row (activity.ts) and the Solana
// transactions read from the chain (sol/activity.ts). Every transaction here is built in the test from freshly made
// throwaway keys; the RPC is a stub. Nothing reaches the network.
import { describe, expect, it } from 'vitest'
import { encodeFunctionData, isAddress, parseAbi } from 'viem'
import {
  activityText,
  anchorDiscriminator,
  b58,
  compileMessage,
  flowText,
  knownIds,
  labelEvm,
  labelSolana,
  mergeActivity,
  parseSolTx,
  shortAmount,
  siteLine,
  siteOf,
  solActivity,
  solFactsOfMessage,
  type ChainTx,
  type HistDelta,
  type Rpc
} from '../src'

const fresh = () => b58.encode(crypto.getRandomValues(new Uint8Array(32)))
const OWNER = fresh()
const BLOCKHASH = fresh()
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v' // a mint, not a wallet
const KLEND = 'KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD'
const JUP = 'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4'
const COMPUTE = 'ComputeBudget111111111111111111111111111111'
const hex = (h: string) => Uint8Array.from(h.match(/../g)!, (x) => parseInt(x, 16))
const ix = (name: string, rest: number[] = [0, 0, 0, 0, 0, 0, 0, 0]) => Uint8Array.from([...hex(anchorDiscriminator(name)), ...rest])
const sol = (lamports: number): HistDelta => ({ id: 'SOL', delta: BigInt(lamports), decimals: 9, native: true })
const tok = (id: string, delta: number, decimals = 6): HistDelta => ({ id, delta: BigInt(delta), decimals })

describe('the table', () => {
  it('every Solana id is a 32-byte key and every EVM address is well-formed (checksummed ones pass EIP-55)', () => {
    const { sol: ids, evm } = knownIds()
    expect(ids.length).toBeGreaterThan(30)
    for (const id of ids) expect(b58.decode(id).length, id).toBe(32)
    for (const a of evm) {
      expect(/^0x[0-9a-fA-F]{40}$/.test(a), a).toBe(true)
      // a mixed-case address carries a checksum: a typo in copying it fails here
      if (a !== a.toLowerCase()) expect(isAddress(a, { strict: true }), a).toBe(true)
    }
  })

  it('Anchor tags match the ones in the official Kamino SDK (klend-sdk src/@codegen/klend/instructions)', () => {
    expect([...hex(anchorDiscriminator('deposit_reserve_liquidity_and_obligation_collateral_v2'))]).toEqual([216, 224, 191, 27, 204, 151, 102, 175])
    expect([...hex(anchorDiscriminator('deposit_reserve_liquidity_and_obligation_collateral'))]).toEqual([129, 199, 4, 2, 222, 39, 26, 46])
  })
})

describe('Solana labels', () => {
  it('a Kamino deposit signed on its site: "Kamino: deposit", from the instruction itself', () => {
    const wallet = fresh()
    const msg = compileMessage(
      wallet,
      [
        { programId: COMPUTE, keys: [], data: Uint8Array.of(2, 0, 0, 4, 0) },
        { programId: KLEND, keys: [{ pubkey: wallet, isSigner: true, isWritable: true }, { pubkey: fresh(), isSigner: false, isWritable: true }], data: ix('init_obligation') },
        { programId: KLEND, keys: [{ pubkey: wallet, isSigner: true, isWritable: true }, { pubkey: fresh(), isSigner: false, isWritable: true }], data: ix('deposit_reserve_liquidity_and_obligation_collateral_v2') }
      ],
      BLOCKHASH
    )
    const f = solFactsOfMessage(msg, { solDelta: -2_039_280n, tokens: [{ mint: USDC, delta: -4_000_000n, decimals: 6, program: '' }] })
    expect(labelSolana(f)).toEqual({ protocol: 'Kamino', actions: ['deposit'], text: 'Kamino: deposit' })
  })

  it('names what Kamino did, two actions at most; an instruction it cannot tell is "Interaction with Kamino"', () => {
    const k = (names: string[]) => labelSolana({ top: names.map((n) => ({ program: KLEND, data: ix(n) })), deltas: [] })?.text
    expect(k(['deposit_reserve_liquidity_and_obligation_collateral_v2', 'borrow_obligation_liquidity_v2'])).toBe('Kamino: deposit and borrow')
    expect(k(['withdraw_obligation_collateral_and_redeem_reserve_collateral_v2'])).toBe('Kamino: withdrawal')
    expect(k(['repay_obligation_liquidity_v2'])).toBe('Kamino: loan repayment')
    expect(k(['init_obligation', 'refresh_reserve'])).toBe('Interaction with Kamino')
    // the same tag under another program means nothing
    expect(labelSolana({ top: [{ program: fresh(), data: ix('deposit_reserve_liquidity_and_obligation_collateral_v2') }], deltas: [] })).toBeUndefined()
  })

  it('a DEX swaps only when one coin left and another came; SOL for new token accounts does not count', () => {
    const j = (deltas: HistDelta[]) => labelSolana({ top: [{ program: COMPUTE }, { program: JUP, data: ix('route') }], deltas })?.text
    expect(j([sol(-2_039_280), tok(USDC, -5_000_000), tok(fresh(), 123_456_789, 5)])).toBe('Jupiter: swap')
    expect(j([sol(-1_500_000_000), tok(USDC, 262_000_000)])).toBe('Jupiter: swap')
    expect(j([sol(-5000)])).toBe('Interaction with Jupiter')
    // two coins in and a position NFT back: liquidity, not a swap
    const pos = labelSolana({ top: [{ program: 'CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK' }], deltas: [tok(USDC, -5_000_000), sol(-100_000_000), tok(fresh(), 1, 0)] })
    expect(pos?.text).toBe('Interaction with Raydium')
  })

  it('staking, launchpads and NFT markets by what moved; marginfi and Marinade by the instruction', () => {
    const jitoSol = 'J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn'
    const pool = 'SPoo1Ku8WFXoNDMHPsrGSTSG1Y47rzgn41SLUNakuHy'
    expect(labelSolana({ top: [{ program: pool }], accounts: [OWNER, 'Jito4APyf642JPZPx3hGc6WWJ8zPKtRbRs4P815Awbb'], deltas: [sol(-1_000_000_000), tok(jitoSol, 870_000_000, 9)] })?.text).toBe('Jito: staking')
    // the same program for another pool is not Jito
    expect(labelSolana({ top: [{ program: pool }], accounts: [OWNER, fresh()], deltas: [sol(-1_000_000_000), tok(fresh(), 870_000_000, 9)] })).toBeUndefined()
    const pump = '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P'
    const meme = fresh()
    expect(labelSolana({ top: [{ program: pump }], deltas: [sol(-50_000_000), tok(meme, 1_000_000_000)] })?.text).toBe('Pump.fun: buy')
    expect(labelSolana({ top: [{ program: pump }], deltas: [sol(48_000_000), tok(meme, -1_000_000_000)] })?.text).toBe('Pump.fun: sell')
    expect(labelSolana({ top: [{ program: 'TCMPhJdwDryooaGtiocG1u3xcYbRpiJzb283XfCZsDp' }], deltas: [sol(-2_000_000_000), tok(fresh(), 1, 0)] })?.text).toBe('Tensor: NFT buy')
    expect(labelSolana({ top: [{ program: 'MFv2hWf31Z9kbCa1snEPYctwafyhdvnV7FZnsebVacA', data: ix('lending_account_borrow') }], deltas: [tok(USDC, 10_000_000)] })?.text).toBe('marginfi: borrow')
    const marinade = 'MarBmsSgKXdrN1egZf5sqe1TMai9K1rChYNDJgjq7aD'
    expect(labelSolana({ top: [{ program: marinade, data: ix('liquid_unstake') }], deltas: [] })?.text).toBe('Marinade: unstaking')
    expect(labelSolana({ top: [{ program: marinade, data: ix('deposit') }], deltas: [] })?.text).toBe('Marinade: staking')
  })

  it('only the programs the transaction calls itself count, the first known one decides', () => {
    expect(labelSolana({ top: [{ program: COMPUTE }, { program: fresh() }], deltas: [tok(USDC, -1), tok(fresh(), 5)] })).toBeUndefined()
    // Kamino multiply: Kamino's flash loan around a Jupiter route; Kamino comes first and the route is part of it
    const t = labelSolana({ top: [{ program: KLEND, data: ix('flash_borrow_reserve_liquidity') }, { program: JUP, data: ix('route') }, { program: KLEND, data: ix('deposit_reserve_liquidity_and_obligation_collateral_v2') }, { program: KLEND, data: ix('borrow_obligation_liquidity_v2') }], deltas: [] })
    expect(t?.text).toBe('Kamino: deposit and borrow')
  })
})

describe('EVM labels', () => {
  const pool = parseAbi(['function supply(address asset, uint256 amount, address onBehalfOf, uint16 referralCode)', 'function borrow(address asset, uint256 amount, uint256 interestRateMode, uint16 referralCode, address onBehalfOf)'])
  const gateway = parseAbi(['function depositETH(address pool, address onBehalfOf, uint16 referralCode)'])
  const me = '0x' + '11'.repeat(20)
  const usdc = '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'
  it('Aave by the function called, on the chain the address belongs to', () => {
    const data = encodeFunctionData({ abi: pool, functionName: 'supply', args: [usdc, 4_000_000n, me as `0x${string}`, 0] })
    expect(labelEvm({ chainId: 1, to: '0x87870Bca3F3fD6335C3F4ce8392D69350B4fA4E2', data, changes: [{ token: usdc, delta: -4_000_000n, decimals: 6 }] })?.text).toBe('Aave: deposit')
    const borrow = encodeFunctionData({ abi: pool, functionName: 'borrow', args: [usdc, 1n, 2n, 0, me as `0x${string}`] })
    expect(labelEvm({ chainId: 42161, to: '0x794a61358d6845594f94dc1db02a252b5b4814ad', data: borrow, changes: [] })?.text).toBe('Aave: borrow')
    const dep = encodeFunctionData({ abi: gateway, functionName: 'depositETH', args: ['0x794a61358d6845594f94dc1db02a252b5b4814ad', me as `0x${string}`, 0] })
    expect(labelEvm({ chainId: 42161, to: '0x5283BEcEd7ADF6D003225C13896E536f2D4264FF', data: dep, changes: [{ token: 'native', delta: -(10n ** 17n), decimals: 18 }] })?.text).toBe('Aave: deposit')
    // the Ethereum pool's address on Base is somebody else's
    expect(labelEvm({ chainId: 8453, to: '0x87870Bca3F3fD6335C3F4ce8392D69350B4fA4E2', data, changes: [] })).toBeUndefined()
  })

  it('routers swap, LI.FI bridges, Lido stakes; a spending right for a known contract says whose', () => {
    expect(labelEvm({ chainId: 8453, to: '0xd6145b2D3F379919E8CdEda7B97e37c4b2Ca9c40', changes: [{ token: 'native', delta: -(10n ** 16n), decimals: 18 }, { token: usdc, delta: 25_000_000n, decimals: 6 }] })?.text).toBe('Uniswap: swap')
    expect(labelEvm({ chainId: 137, to: '0x1231DEB6f5749EF6cE6943a275A1D3E7486F4EaE', changes: [{ token: usdc, delta: -25_000_000n, decimals: 6 }] })?.text).toBe('LI.FI: bridge')
    expect(labelEvm({ chainId: 1, to: '0xae7ab96520DE3A18E5e111B5EaAb095312D7fE84', changes: [{ token: 'native', delta: -(10n ** 18n), decimals: 18 }, { token: '0xae7ab96520DE3A18E5e111B5EaAb095312D7fE84', delta: 10n ** 18n - 1n, decimals: 18 }] })?.text).toBe('Lido: staking')
    expect(labelEvm({ chainId: 1, to: '0x889edC2eDab5f40e902b864aD4d7AdE8E412F9B1', changes: [] })?.text).toBe('Lido: unstaking')
    expect(labelEvm({ chainId: 1, to: usdc, changes: [], spenders: ['0x87870Bca3F3fD6335C3F4ce8392D69350B4fA4E2'] })?.text).toBe('Aave: approval')
    expect(labelEvm({ chainId: 1, to: usdc, changes: [], spenders: [me] })).toBeUndefined()
    expect(labelEvm({ chainId: 1, to: me, changes: [{ token: 'native', delta: -1n, decimals: 18 }] })).toBeUndefined()
  })
})

describe('sites', () => {
  it('a known app by its domain over https; look-alikes and plain http get the host only', () => {
    expect(siteOf('https://app.kamino.finance')).toEqual({ origin: 'https://app.kamino.finance', host: 'app.kamino.finance', name: 'Kamino' })
    expect(siteOf('https://kamino.com').name).toBe('Kamino')
    expect(siteOf('https://kamino.com.example.net').name).toBeUndefined()
    expect(siteOf('https://notkamino.com').name).toBeUndefined()
    expect(siteOf('http://kamino.com').name).toBeUndefined()
    expect(siteLine('https://app.kamino.finance')).toBe('Kamino · app.kamino.finance')
    expect(siteLine('https://dapp.example.org')).toBe('dapp.example.org')
  })
})

describe('history rows', () => {
  it('amounts are cut to what a person reads, never rounded up', () => {
    expect(shortAmount('-0.00203928')).toBe('0.00203')
    expect(shortAmount('+4')).toBe('4')
    expect(shortAmount('262.18345')).toBe('262.1834')
    expect(shortAmount('-12345.678')).toBe('12345.67')
    expect(shortAmount('1.50000')).toBe('1.5')
  })

  it('says where the money went: to the protocol, from it, or one coin for another', () => {
    expect(flowText([{ symbol: 'SOL', amount: '-0.00203928' }, { symbol: 'USDC', amount: '-4' }], 'Kamino')).toBe('4 USDC, 0.00203 SOL to Kamino')
    expect(flowText([{ symbol: 'USDC', amount: '+4.01' }], 'Kamino')).toBe('+4.01 USDC from Kamino')
    expect(flowText([{ symbol: 'SOL', amount: '-1.5' }, { symbol: 'USDC', amount: '+262.18' }])).toBe('1.5 SOL to 262.18 USDC')
    expect(flowText([{ symbol: 'SOL', amount: '-0.002' }, { symbol: 'USDC', amount: '-4' }])).toBe('-4 USDC, -0.002 SOL')
  })

  it('the complaint: yesterday\'s site deposit, recorded as «-0.00203928 SOL, -4 USDC», reads as a Kamino deposit once the chain is read', () => {
    const sig = fresh()
    const old = { id: 'a', t: 1000, kind: 'swap', title: '-0.00203928 SOL, -4 USDC', hash: sig }
    const c: ChainTx = { id: sig, t: 1000, status: 'confirmed', title: 'Kamino: deposit', protocol: 'Kamino', changes: [{ symbol: 'SOL', amount: '-0.00203928' }, { symbol: 'USDC', amount: '-4' }] }
    expect(activityText(old, undefined)).toEqual({ title: '-0.00203928 SOL, -4 USDC', site: undefined })
    expect(activityText(old, c)).toEqual({ title: 'Kamino: deposit', flow: '4 USDC, 0.00203 SOL to Kamino', site: undefined })
  })

  it('a new site entry carries the site and the label it was signed with; an unknown one says "Site request"', () => {
    const j = { kind: 'dapp', t: 1, title: '-4 USDC', origin: 'https://app.kamino.finance', siteName: 'Kamino', label: 'Kamino: deposit', protocol: 'Kamino', changes: [{ symbol: 'USDC', amount: '-4' }] }
    expect(activityText(j)).toEqual({ title: 'Kamino: deposit', flow: '4 USDC to Kamino', site: 'Kamino · app.kamino.finance' })
    expect(activityText({ kind: 'dapp', t: 1, title: 'Site request', origin: 'https://dapp.example.org' })).toEqual({ title: 'Site request', flow: undefined, site: 'dapp.example.org' })
    expect(activityText({ kind: 'dapp', t: 1, title: '-1 USDC', origin: 'https://dapp.example.org', changes: [{ symbol: 'USDC', amount: '-1' }] }).flow).toBe('-1 USDC')
    // the wallet's own transfer keeps its title even when the chain knows more
    expect(activityText({ kind: 'send', t: 1, title: '1 SOL to Abcd…wxyz' }, { id: 'x', t: 1, status: 'confirmed', title: 'Transfer', changes: [] }).title).toBe('1 SOL to Abcd…wxyz')
  })

  it('one row per transaction, newest first; hidden chain entries stay out', () => {
    const a = fresh()
    const rows = mergeActivity(
      [{ id: 'j1', t: 3000, hash: a }],
      [
        { id: a, t: 2990, status: 'confirmed', title: 'Kamino: deposit', protocol: 'Kamino', changes: [] },
        { id: 'b', t: 5000, status: 'confirmed', title: 'Received', changes: [{ symbol: 'SOL', amount: '+1' }] },
        { id: 'c', t: 4000, status: 'confirmed', title: 'Received', changes: [], hidden: true }
      ]
    )
    expect(rows.map((r) => r.key)).toEqual(['cb', 'jj1'])
    expect(rows[1].c?.id).toBe(a)
  })
})

/* ---------------- chain history ---------------- */
interface TxSpec {
  keys: { pubkey: string; signer?: boolean }[]
  ixs: { programId: string; data?: Uint8Array; parsed?: any }[]
  pre: number[]
  post: number[]
  preTok?: any[]
  postTok?: any[]
  fee?: number
  err?: unknown
  blockTime: number
}
const parsedTx = (o: TxSpec) => ({
  blockTime: o.blockTime,
  transaction: {
    message: {
      accountKeys: o.keys.map((k) => ({ pubkey: k.pubkey, signer: !!k.signer, writable: true, source: 'transaction' })),
      instructions: o.ixs.map((i) => (i.parsed ? { programId: i.programId, program: 'system', parsed: i.parsed, stackHeight: null } : { programId: i.programId, accounts: [], data: b58.encode(i.data || new Uint8Array()), stackHeight: null }))
    }
  },
  meta: { err: o.err ?? null, fee: o.fee ?? 5000, preBalances: o.pre, postBalances: o.post, preTokenBalances: o.preTok || [], postTokenBalances: o.postTok || [], logMessages: [] }
})
const bal = (accountIndex: number, owner: string, mint: string, amount: string, decimals = 6) => ({ accountIndex, mint, owner, uiTokenAmount: { amount, decimals, uiAmountString: '' } })

describe('Solana history from the chain', () => {
  const usdcAcc = fresh()
  const other = fresh()
  const obligation = fresh()
  const kamino = parsedTx({
    keys: [{ pubkey: OWNER, signer: true }, { pubkey: obligation }, { pubkey: usdcAcc }, { pubkey: KLEND }, { pubkey: COMPUTE }],
    ixs: [{ programId: COMPUTE, data: Uint8Array.of(2, 0, 0, 4, 0) }, { programId: KLEND, data: ix('deposit_reserve_liquidity_and_obligation_collateral_v2') }],
    pre: [1_000_000_000, 0, 2_039_280, 1, 1],
    post: [1_000_000_000 - 5000 - 2_039_280, 2_039_280, 2_039_280, 1, 1],
    preTok: [bal(2, OWNER, USDC, '10000000')],
    postTok: [bal(2, OWNER, USDC, '6000000')],
    blockTime: 1_763_000_000
  })
  // a USDC transfer to this wallet's token account: the wallet itself is not in the transaction
  const incoming = parsedTx({
    keys: [{ pubkey: other, signer: true }, { pubkey: fresh() }, { pubkey: usdcAcc }],
    ixs: [{ programId: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', parsed: { type: 'transferChecked', info: { source: 'x', destination: usdcAcc, authority: other } } }],
    pre: [5_000_000, 2_039_280, 2_039_280],
    post: [4_995_000, 2_039_280, 2_039_280],
    preTok: [bal(2, OWNER, USDC, '6000000')],
    postTok: [bal(2, OWNER, USDC, '31000000')],
    blockTime: 1_763_000_100
  })
  const sent = parsedTx({
    keys: [{ pubkey: OWNER, signer: true }, { pubkey: other }, { pubkey: '11111111111111111111111111111111' }],
    ixs: [{ programId: '11111111111111111111111111111111', parsed: { type: 'transfer', info: { source: OWNER, destination: other, lamports: 250_000_000 } } }],
    pre: [997_955_720, 0, 1],
    post: [997_955_720 - 5000 - 250_000_000, 250_000_000, 1],
    blockTime: 1_763_000_200
  })
  const dust = parsedTx({
    keys: [{ pubkey: fresh(), signer: true }, { pubkey: OWNER }],
    ixs: [{ programId: '11111111111111111111111111111111', parsed: { type: 'transfer', info: { source: 'y', destination: OWNER, lamports: 1 } } }],
    pre: [1_000_000, 747_950_720],
    post: [994_999, 747_950_721],
    blockTime: 1_763_000_300
  })
  const sigs = { kamino: fresh(), incoming: fresh(), sent: fresh(), dust: fresh() }
  const txs: Record<string, any> = { [sigs.kamino]: kamino, [sigs.incoming]: incoming, [sigs.sent]: sent, [sigs.dust]: dust }
  const calls: string[] = []
  let fail = new Set<string>()
  const rpc: Rpc = async <T,>(method: string, params: any[] = []): Promise<T> => {
    calls.push(method)
    if (method === 'getSignaturesForAddress') {
      const list = params[0] === OWNER ? [sigs.dust, sigs.sent, sigs.kamino] : params[0] === usdcAcc ? [sigs.incoming, sigs.kamino] : []
      return list.map((signature) => ({ signature, blockTime: txs[signature].blockTime, err: null })) as T
    }
    if (method === 'getTokenAccountsByOwner') return { value: params[1].programId.startsWith('Tokenkeg') ? [{ pubkey: usdcAcc, account: { data: { parsed: { info: { tokenAmount: { amount: '31000000' } } } } } }] : [] } as T
    if (method === 'getTransaction') {
      if (fail.has(params[0])) throw new Error('429')
      return txs[params[0]] as T
    }
    throw new Error('unexpected ' + method)
  }
  const meta = async (mints: string[]) => new Map(mints.filter((m) => m === USDC).map((m) => [m, { symbol: 'USDC' }]))

  it('reads one transaction as this wallet sees it: the fee left out, the label from the instruction', () => {
    const p = parseSolTx(sigs.kamino, kamino, OWNER)!
    expect(p.tx).toMatchObject({ id: sigs.kamino, t: 1_763_000_000_000, status: 'confirmed', title: 'Kamino: deposit', protocol: 'Kamino' })
    expect(p.deltas).toEqual([sol(-2_039_280), tok(USDC, -4_000_000)])
    expect(p.signer).toBe(true)
  })

  it('builds the list once, then fetches only what is new; a transaction that failed to load is tried again', async () => {
    fail = new Set([sigs.sent])
    const first = await solActivity(rpc, OWNER, [], { meta })
    expect(calls.filter((c) => c === 'getTransaction')).toHaveLength(4)
    expect(first.map((c) => c.id)).toEqual([sigs.dust, sigs.incoming, sigs.kamino])
    const byId = Object.fromEntries(first.map((c) => [c.id, c]))
    expect(byId[sigs.kamino]).toMatchObject({ title: 'Kamino: deposit', changes: [{ symbol: 'SOL', amount: '-0.00203928' }, { symbol: 'USDC', amount: '-4' }] })
    expect(activityText(undefined, byId[sigs.kamino])).toEqual({ title: 'Kamino: deposit', flow: '4 USDC, 0.00203 SOL to Kamino' })
    // found through the token account, though the wallet is not in it
    expect(byId[sigs.incoming]).toMatchObject({ title: 'Received', changes: [{ symbol: 'USDC', amount: '+25' }] })
    // a lamport from a stranger is kept out of sight (address poisoning)
    expect(byId[sigs.dust].hidden).toBe(true)

    fail = new Set()
    calls.length = 0
    const second = await solActivity(rpc, OWNER, first, { meta })
    expect(calls.filter((c) => c === 'getTransaction')).toHaveLength(1)
    const s = second.find((c) => c.id === sigs.sent)!
    expect(s).toMatchObject({ title: 'Transfer', to: other, changes: [{ symbol: 'SOL', amount: '-0.25' }] })
    expect(activityText(undefined, s).flow).toBe(`0.25 SOL to ${other.slice(0, 4)}…${other.slice(-4)}`)
    expect(mergeActivity([], second).map((r) => r.c!.id)).toEqual([sigs.sent, sigs.incoming, sigs.kamino])
  })

  it('a failing signature list throws, so the app keeps what it showed', async () => {
    const down: Rpc = async () => {
      throw new Error('503')
    }
    await expect(solActivity(down, OWNER, [])).rejects.toThrow('503')
  })
})
