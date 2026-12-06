// Well-known Solana programs and EVM contracts, and the sites of their apps: the history names the protocol a
// transaction went to ("Kamino: deposit") and the site that asked for it («Kamino · app.kamino.finance»).
// Every id and address below was read on 2026-11-14 from the project's own docs or GitHub; the source is next to it.
// A program that is not here is never guessed: the history then says only what moved.
import { sha256 } from '@noble/hashes/sha2.js'
import { toFunctionSelector } from 'viem'
import { toHex, utf8 } from './bytes'

export type HistAction = 'deposit' | 'withdraw' | 'borrow' | 'repay' | 'swap' | 'stake' | 'unstake' | 'buy' | 'sell' | 'nftBuy' | 'nftSell' | 'reward' | 'bridge' | 'approve'
export const ACTION_TEXT: Record<HistAction, string> = {
  deposit: 'deposit',
  withdraw: 'withdrawal',
  borrow: 'borrow',
  repay: 'loan repayment',
  swap: 'swap',
  stake: 'staking',
  unstake: 'unstaking',
  buy: 'buy',
  sell: 'sell',
  nftBuy: 'NFT buy',
  nftSell: 'NFT sell',
  reward: 'reward',
  bridge: 'bridge',
  approve: 'approval'
}
/** What the coins that moved can tell when the instruction itself does not: a DEX only swaps, a launchpad buys and sells. */
type Kind = 'dex' | 'launch' | 'stake' | 'nft' | 'bridge'

const NAMES = {
  kamino: 'Kamino',
  jupiter: 'Jupiter',
  raydium: 'Raydium',
  orca: 'Orca',
  meteora: 'Meteora',
  marinade: 'Marinade',
  jito: 'Jito',
  sanctum: 'Sanctum',
  drift: 'Drift',
  velocity: 'Velocity',
  marginfi: 'marginfi',
  save: 'Save',
  pump: 'Pump.fun',
  tensor: 'Tensor',
  magiceden: 'Magic Eden',
  uniswap: 'Uniswap',
  aave: 'Aave',
  lido: 'Lido',
  oneinch: '1inch',
  lifi: 'LI.FI'
} as const
type Proto = keyof typeof NAMES

/** Sites of these apps (the domain and its subdomains), from the project's own pages and GitHub org. */
const SITES: [domain: string, name: string][] = [
  ['kamino.com', 'Kamino'], // kamino.finance and app.kamino.finance redirect here
  ['kamino.finance', 'Kamino'],
  ['jup.ag', 'Jupiter'],
  ['raydium.io', 'Raydium'],
  ['orca.so', 'Orca'],
  ['meteora.ag', 'Meteora'],
  ['marinade.finance', 'Marinade'],
  ['jito.network', 'Jito'],
  ['sanctum.so', 'Sanctum'],
  ['drift.trade', 'Drift'],
  ['velocity.exchange', 'Velocity'],
  ['marginfi.com', 'marginfi'],
  ['save.finance', 'Save'],
  ['solend.fi', 'Save'],
  ['pump.fun', 'Pump.fun'],
  ['tensor.trade', 'Tensor'],
  ['magiceden.io', 'Magic Eden'],
  ['uniswap.org', 'Uniswap'],
  ['aave.com', 'Aave'],
  ['lido.fi', 'Lido'],
  ['1inch.io', '1inch'], // app.1inch.io redirects to 1inch.com
  ['1inch.com', '1inch'],
  ['li.fi', 'LI.FI'],
  ['jumper.exchange', 'Jumper'], // LI.FI's app; redirects to jumper.xyz
  ['jumper.xyz', 'Jumper']
]

/** The site that asked for an operation: its origin, host and, for a known app, its name. Only the host proves who it is. */
export function siteOf(origin: string): { origin: string; host: string; name?: string } {
  let host = origin
  try {
    host = new URL(origin).host
  } catch {
    /* kept as given */
  }
  const h = host.toLowerCase()
  const name = /^https:/.test(origin) ? SITES.find(([d]) => h === d || h.endsWith('.' + d))?.[1] : undefined
  return { origin, host, name }
}

/* ---------------- Solana ---------------- */
type IxMap = Record<string, HistAction | HistAction[]>
interface SolProgram {
  p: Proto
  kind?: Kind
  /** Anchor instructions (snake_case, as declared in the program) and what they do */
  ix?: IxMap
}
const KLEND_IX: IxMap = {
  deposit_reserve_liquidity: 'deposit',
  deposit_reserve_liquidity_and_obligation_collateral: 'deposit',
  deposit_reserve_liquidity_and_obligation_collateral_v2: 'deposit',
  deposit_obligation_collateral: 'deposit',
  deposit_obligation_collateral_v2: 'deposit',
  redeem_reserve_collateral: 'withdraw',
  withdraw_obligation_collateral: 'withdraw',
  withdraw_obligation_collateral_v2: 'withdraw',
  withdraw_obligation_collateral_and_redeem_reserve_collateral: 'withdraw',
  withdraw_obligation_collateral_and_redeem_reserve_collateral_v2: 'withdraw',
  withdraw_queued_liquidity: 'withdraw',
  borrow_obligation_liquidity: 'borrow',
  borrow_obligation_liquidity_v2: 'borrow',
  repay_obligation_liquidity: 'repay',
  repay_obligation_liquidity_v2: 'repay',
  repay_and_withdraw_and_redeem: ['repay', 'withdraw'],
  deposit_and_withdraw: ['deposit', 'withdraw']
}
const SOL_PROGRAMS: Record<string, SolProgram> = {
  // Kamino. Lend: declare_id! in github.com/Kamino-Finance/klend programs/klend/src/lib.rs (instruction names from the same
  // file); Vaults: kvault libs/kvault-interface/src/lib.rs and programs/kvault/src/lib.rs; Liquidity: kliquidity-sdk
  // src/@codegen/kliquidity/programs/yvaults.ts; Farms: kfarms programs/kfarms/src/lib.rs. All four are also listed on
  // docs.kamino.com/build/resources/program-addresses.
  KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD: { p: 'kamino', ix: KLEND_IX },
  KvauGMspG5k6rtzrqqn7WNn3oZdyKqLKwK2XWQ8FLjd: { p: 'kamino', ix: { deposit: 'deposit', deposit_with_min_shares_out: 'deposit', withdraw: 'withdraw', withdraw_from_available: 'withdraw' } },
  '6LtLpnUFNByNXLyCoK9wA2MykKAmQNZKBdY8s47dehDc': { p: 'kamino' },
  FarmsPZpWu9i7Kky8tPN37rs2TpmMrAZrC7S7vJa91Hr: { p: 'kamino', ix: { stake: 'stake', unstake: 'unstake', withdraw_unstaked_deposits: 'unstake', harvest_reward: 'reward' } },
  // Jupiter. Aggregator v6: github.com/jup-ag/jupiter-cpi src/lib.rs; DCA: jup-ag/dca-cpi src/lib.rs; Perpetuals:
  // developers.jup.ag/docs/perps/custody-account; Lend (Earn, Vaults, Liquidity): developers.jup.ag/docs/lend/program-addresses
  JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4: { p: 'jupiter', kind: 'dex' },
  DCA265Vj8a9CEuX1eb1LWRnDT7uK6q1xMipnNyatn23M: { p: 'jupiter' },
  PERPHjGBqRHArX4DySjwM6UJHiR3sWAatqfdBS2qQJu: { p: 'jupiter' },
  jup3YeL8QhtSx1e253b2FDvsMNC87fDrgQZivbrndc9: { p: 'jupiter' },
  jupr81YtYssSyPt8jbnGuiWon5f6x9TcDEFxYe3Bdzi: { p: 'jupiter' },
  jupeiUmn818Jg1ekPURTpr4mFo29p46vygyykFJ3wZC: { p: 'jupiter' },
  // Raydium: docs.raydium.io/reference/program-addresses; CLMM raydium-io/raydium-clmm programs/amm/src/lib.rs; CPMM
  // raydium-io/raydium-cp-swap programs/cp-swap/src/lib.rs; LaunchLab and routing raydium-sdk-V2 src/common/programId.ts
  '675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8': { p: 'raydium', kind: 'dex' },
  CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK: { p: 'raydium', kind: 'dex' },
  CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C: { p: 'raydium', kind: 'dex' },
  routeUGWgWzqBWFcrCfv8tritsqukccJPu3q5GPP3xS: { p: 'raydium', kind: 'dex' },
  LanMV9sAd7wArD4vJFi2qDdfnVhFxYSUg6eADduJ3uj: { p: 'raydium', kind: 'launch' },
  // Orca Whirlpools: github.com/orca-so/whirlpools programs/whirlpool/src/lib.rs
  whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc: { p: 'orca', kind: 'dex' },
  // Meteora: DLMM MeteoraAg/dlmm-sdk ts-client/src/dlmm/constants/index.ts; DAMM v1 damm-v1-sdk ts-client/src/amm/constants.ts;
  // DAMM v2 damm-v2 programs/cp-amm/src/lib.rs; Dynamic Vault vault-sdk ts-client/src/vault/constants.ts; Dynamic Bonding
  // Curve dynamic-bonding-curve programs/dynamic-bonding-curve/src/lib.rs (also docs.meteora.ag DBC SDK reference)
  LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo: { p: 'meteora', kind: 'dex' },
  Eo7WjKq67rjJQSZxS6z3YkapzY3eMj6Xy8X5EQVn5UaB: { p: 'meteora', kind: 'dex' },
  cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG: { p: 'meteora', kind: 'dex' },
  '24Uqj9JCLxUeoC3hGfh5W3s9FM9uCHDS2SG3LYwBpyTi': { p: 'meteora' },
  dbcij3LWUppWqq96dh6gJWwBifmcGfLSB5D4DuSMaqN: { p: 'meteora', kind: 'launch' },
  // Marinade: github.com/marinade-finance/liquid-staking-program programs/marinade-finance/src/lib.rs (and the
  // instruction names there); docs.marinade.finance/developers/contract-addresses
  MarBmsSgKXdrN1egZf5sqe1TMai9K1rChYNDJgjq7aD: { p: 'marinade', kind: 'stake', ix: { deposit: 'stake', deposit_stake_account: 'stake', liquid_unstake: 'unstake', order_unstake: 'unstake', claim: 'unstake', add_liquidity: 'deposit', remove_liquidity: 'withdraw' } },
  // Jito Interceptor (stake-account deposits): jito.network/docs/jitosol/jitosol-liquid-staking/security/deployed-programs
  '5TAiuAh3YGDbwjEruC1ZpXTJWdNDS7Ur7VeqNNiHMmGV': { p: 'jito', kind: 'stake' },
  // Sanctum: SanctumSpl, SanctumSplMulti and Infinity from learn.sanctum.so/docs/for-developers/deployed-programs; Router
  // from github.com/igneous-labs/stakedex-sdk interfaces/stakedex_interface/src/lib.rs
  SP12tWFxD9oJsVWNavTTBZvMbA6gkAmxtVgxdqvyvhY: { p: 'sanctum', kind: 'stake' },
  SPMBzsVUuoHA4Jm6KunbsotaahvVikZs1JyTW6iJvbn: { p: 'sanctum', kind: 'stake' },
  '5ocnV1qiCgaQR8Jb8xWnVbApfaygJ8tNoZfgPwsgx9kx': { p: 'sanctum', kind: 'stake' },
  stkitrT1Uoy18Dk1fTrgPw8W6MVzoCfYoAFT4MLsmhq: { p: 'sanctum', kind: 'stake' },
  // Drift v2: github.com/drift-labs/protocol-v2 (tag v2.161.0) programs/drift/src/lib.rs; its successor Velocity runs a new
  // program: docs.velocity.exchange/developers/migrate-from-drift
  dRiftyHA39MWEi3m9aunc5MzRF1JYuBsbn6VPcn33UH: { p: 'drift', ix: { deposit: 'deposit', withdraw: 'withdraw' } },
  vELoC1audYbSYVRXn1vPaV8Axoa9oU6BYmNGZZBDZ1P: { p: 'velocity' },
  // marginfi v2: github.com/mrgnlabs/marginfi-v2 id-crate/src/lib.rs, instruction names in programs/marginfi/src/lib.rs
  MFv2hWf31Z9kbCa1snEPYctwafyhdvnV7FZnsebVacA: { p: 'marginfi', ix: { lending_account_deposit: 'deposit', lending_account_withdraw: 'withdraw', lending_account_borrow: 'borrow', lending_account_repay: 'repay' } },
  // Save (Solend): github.com/solendprotocol/solana-program-library token-lending/program/src/lib.rs; docs.save.finance
  So1endDq2YkqhipRh3WViPa8hdiSpxWy6z3Z6tMCpAo: { p: 'save' },
  // Pump.fun bonding curve and PumpSwap: github.com/pump-fun/pump-public-docs idl/pump.json and idl/pump_amm.json
  '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P': { p: 'pump', kind: 'launch' },
  pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA: { p: 'pump', kind: 'launch' },
  // Tensor: TensorSwap (now escrow) tensor-hq/tensorswap-sdk src/tensorswap/constants.ts; Marketplace
  // tensor-foundation/marketplace program/src/lib.rs; AMM tensor-foundation/amm program/src/lib.rs
  TSWAPaqyCSx2KABk68Shruf4rp7CxcNi8hAsbdwmHbN: { p: 'tensor', kind: 'nft' },
  TCMPhJdwDryooaGtiocG1u3xcYbRpiJzb283XfCZsDp: { p: 'tensor', kind: 'nft' },
  TAMM6ub33ij1mbetoMyVBLeKY5iP41i4UPUJQGkhfsg: { p: 'tensor', kind: 'nft' },
  // Magic Eden: M2 github.com/me-foundation/m2 programs/m2/src/lib.rs; MMM me-foundation/mmm programs/mmm/src/lib.rs
  M2mx93ekt1fmXSVkTrUL9xVFHkmME8HTUi5Cyc5aF7K: { p: 'magiceden', kind: 'nft' },
  mmm3XBJg5gk8XJxEKBvdgptZz6SgK4tXvn36sodowMc: { p: 'magiceden', kind: 'nft' }
}
/** Programs many pools share: the pool account in the transaction says whose it is. */
const SOL_POOLS: { program: string; account: string; p: Proto; kind: Kind }[] = [
  // JitoSOL runs on the SPL Stake Pool program (jito.network deployed-programs page); its pool account is from
  // jito.network/docs/jitosol/jitosol-liquid-staking/for-developers/staking-integration
  { program: 'SPoo1Ku8WFXoNDMHPsrGSTSG1Y47rzgn41SLUNakuHy', account: 'Jito4APyf642JPZPx3hGc6WWJ8zPKtRbRs4P815Awbb', p: 'jito', kind: 'stake' }
]

/** Plumbing every transaction may use: it never names who the money went to. */
export const SOL_INFRA = new Set([
  '11111111111111111111111111111111',
  'ComputeBudget111111111111111111111111111111',
  'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
  'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb',
  'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL',
  'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr',
  'Memo1UhkJRfHyvLMcVucJwxXeuD728EqVDDwQDxFMNo'
])

/** Anchor's instruction tag: the first 8 bytes of sha256("global:" + name). */
export const anchorDiscriminator = (name: string) => toHex(sha256(utf8('global:' + name)).slice(0, 8))
let discs: Map<string, Map<string, HistAction[]>> | null = null
function solIxActions(program: string, data?: Uint8Array): HistAction[] | undefined {
  if (!discs) {
    discs = new Map()
    for (const [id, p] of Object.entries(SOL_PROGRAMS))
      if (p.ix) discs.set(id, new Map(Object.entries(p.ix).map(([name, a]) => [anchorDiscriminator(name), Array.isArray(a) ? a : [a]])))
  }
  if (!data || data.length < 8) return undefined
  return discs.get(program)?.get(toHex(data.slice(0, 8)))
}

/** A change of the wallet's balance: `native` for SOL (or ETH, BNB…), the mint or token address otherwise. */
export interface HistDelta {
  id: string
  delta: bigint
  decimals: number
  native?: boolean
}
/** What a transaction did, as far as the history needs it. */
export interface TxFacts {
  /** top-level instructions in order: the program and its data */
  top: { program: string; data?: Uint8Array }[]
  /** every account the transaction touches (for programs that pools share) */
  accounts?: string[]
  deltas: HistDelta[]
}
export interface HistLabel {
  /** the protocol's name: «Kamino» */
  protocol: string
  actions: HistAction[]
  /** "Kamino: deposit", or "Interaction with Kamino" when what it did is not certain */
  text: string
}

const abs = (x: bigint) => (x < 0n ? -x : x)
/** What the coins that moved say, for programs whose every use is of one kind; nothing when it is not clear-cut. */
function byDeltas(kind: Kind | undefined, ds: HistDelta[]): HistAction | undefined {
  if (!kind) return undefined
  const isNft = (d: HistDelta) => !d.native && d.decimals === 0 && abs(d.delta) === 1n
  const live = ds.filter((d) => d.delta !== 0n)
  const nfts = live.filter(isNft)
  const coins = live.filter((d) => !isNft(d))
  const native = coins.find((d) => d.native)
  if (kind === 'nft') {
    if (nfts.length !== 1 || !native) return undefined
    if (nfts[0].delta > 0n && native.delta < 0n) return 'nftBuy'
    if (nfts[0].delta < 0n && native.delta > 0n) return 'nftSell'
    return undefined
  }
  if (nfts.length) return undefined // a position NFT: liquidity, not a swap
  // a token for a token: the SOL next to it pays for new token accounts (rent), it is not part of the deal
  const tokens = coins.filter((d) => !d.native)
  const one = (l: HistDelta[]) => l.filter((d) => d.delta < 0n).length === 1 && l.filter((d) => d.delta > 0n).length === 1
  const list = one(tokens) ? tokens : coins
  const outs = list.filter((d) => d.delta < 0n)
  const ins = list.filter((d) => d.delta > 0n)
  if (kind === 'bridge' && outs.length === 1 && !ins.length) return 'bridge'
  if (outs.length !== 1 || ins.length !== 1 || outs[0].id === ins[0].id) return undefined
  const [o, i] = [outs[0], ins[0]]
  if (kind === 'stake') return o.native ? 'stake' : i.native ? 'unstake' : 'swap'
  if (kind === 'launch') return o.native ? 'buy' : i.native ? 'sell' : 'swap'
  return 'swap'
}
const labelText = (name: string, actions: HistAction[]) => (actions.length ? `${name}: ${actions.map((a) => ACTION_TEXT[a]).join(' and ')}` : `Interaction with ${name}`)

/**
 * The protocol a Solana transaction went to and what it did there. Only top-level instructions count: a program
 * reached through another (a DEX inside an aggregator's route) is not the one the wallet talked to.
 */
export function labelSolana(f: TxFacts): HistLabel | undefined {
  const keys = new Set(f.accounts || [])
  const infoOf = (program: string): (SolProgram & { kind?: Kind }) | undefined => SOL_PROGRAMS[program] || SOL_POOLS.find((x) => x.program === program && keys.has(x.account))
  const first = f.top.map((t) => infoOf(t.program)).find(Boolean)
  if (!first) return undefined
  const mine = f.top.filter((t) => infoOf(t.program)?.p === first.p)
  const actions: HistAction[] = []
  for (const t of mine) for (const a of solIxActions(t.program, t.data) || []) if (!actions.includes(a)) actions.push(a)
  if (!actions.length) {
    const kind = mine.map((t) => infoOf(t.program)?.kind).find(Boolean)
    const a = byDeltas(kind, f.deltas)
    if (a) actions.push(a)
  }
  const name = NAMES[first.p]
  return { protocol: name, actions: actions.slice(0, 2), text: labelText(name, actions.slice(0, 2)) }
}
/** The name of a known Solana program («Kamino»), for the programs line of a preview. */
export const knownSolProgram = (id: string): string | undefined => (SOL_PROGRAMS[id] ? NAMES[SOL_PROGRAMS[id].p] : undefined)

/** Every id and address of the table (tests check each one's form and checksum). */
export const knownIds = () => ({ sol: [...Object.keys(SOL_PROGRAMS), ...SOL_POOLS.flatMap((x) => [x.program, x.account])], evm: EVM_LIST.map(([, a]) => a) })

/* ---------------- EVM ---------------- */
const ETH = 1
const BNB = 56
const BASE = 8453
const ARB = 42161
const POLYGON = 137
const OP = 10
const AVAX = 43114
const ALL = [ETH, BNB, BASE, ARB, POLYGON, OP, AVAX]
interface EvmContract {
  p: Proto
  kind?: Kind
  /** what the called function does, by its signature */
  fns?: Record<string, HistAction>
  /** what any call does (a contract with one purpose) */
  action?: HistAction
}
const AAVE_POOL: EvmContract = {
  p: 'aave',
  // signatures from github.com/aave-dao/aave-v3-origin src/contracts/interfaces/IPool.sol
  fns: {
    'supply(address,uint256,address,uint16)': 'deposit',
    'deposit(address,uint256,address,uint16)': 'deposit',
    'supplyWithPermit(address,uint256,address,uint16,uint256,uint8,bytes32,bytes32)': 'deposit',
    'withdraw(address,uint256,address)': 'withdraw',
    'borrow(address,uint256,uint256,uint16,address)': 'borrow',
    'repay(address,uint256,uint256,address)': 'repay',
    'repayWithATokens(address,uint256,uint256)': 'repay',
    'repayWithPermit(address,uint256,uint256,address,uint256,uint8,bytes32,bytes32)': 'repay'
  }
}
const AAVE_GATEWAY: EvmContract = {
  p: 'aave',
  // signatures from aave-v3-origin src/contracts/helpers/interfaces/IWrappedTokenGatewayV3.sol
  fns: {
    'depositETH(address,address,uint16)': 'deposit',
    'withdrawETH(address,uint256,address)': 'withdraw',
    'withdrawETHWithPermit(address,uint256,address,uint256,uint8,bytes32,bytes32)': 'withdraw',
    'repayETH(address,uint256,address)': 'repay',
    'borrowETH(address,uint256,uint16)': 'borrow'
  }
}
const UNISWAP: EvmContract = { p: 'uniswap', kind: 'dex' }
const ONEINCH: EvmContract = { p: 'oneinch', kind: 'dex' }
const LIFI: EvmContract = { p: 'lifi', kind: 'bridge' }
const EVM_LIST: [chains: number[], address: string, c: EvmContract][] = [
  // Uniswap UniversalRouter 2.1.2, 2.1.1 and 2.0: github.com/Uniswap/universal-router deploy-addresses/<chain>.json and
  // developers.uniswap.org/docs/protocols/v4/deployments; SwapRouter02: developers.uniswap.org v3 deployments per chain
  [[ETH], '0x23617e59A5925b2A4Bf75d73ff6711cD0b29De85', UNISWAP],
  [[BNB, POLYGON], '0xDc264714F68d84CF29BC605589405E78bDBE7C9f', UNISWAP],
  [[BASE], '0xd6145b2D3F379919E8CdEda7B97e37c4b2Ca9c40', UNISWAP],
  [[ARB], '0x2d01411773c8C24805306E89A41F7855C3c4Fe65', UNISWAP],
  [[OP], '0xC09255D86DB563cBc11C2fCf4a0C512e160111B4', UNISWAP],
  [[AVAX], '0x661E93cca42AfacB172121EF892830cA3b70F08d', UNISWAP],
  [[ETH], '0x4C82D1fBFe28C977cBB58D8C7FF8FCF9F70a2cCA', UNISWAP],
  [[BASE], '0xFdf682F51FE81Aa4898F0AE2163d8A55c127fbC7', UNISWAP],
  [[BNB, ARB, POLYGON, OP, AVAX], '0x8B844f885672f333Bc0042cB669255f93a4C1E6b', UNISWAP],
  [[ETH], '0x66a9893cc07d91d95644aedd05d03f95e1dba8af', UNISWAP],
  [[BNB], '0x1906c1d672b88cd1b9ac7593301ca990f94eae07', UNISWAP],
  [[BASE], '0x6fF5693b99212Da76ad316178A184AB56D299b43', UNISWAP],
  [[ARB], '0xa51afafe0263b40edaef0df8781ea9aa03e381a3', UNISWAP],
  [[POLYGON], '0x1095692A6237d83C6a72F3F5eFEdb9A670C49223', UNISWAP],
  [[OP], '0x851116d9223fabed8e56c0e6b8ad0c31d98b3507', UNISWAP],
  [[AVAX], '0x94b75331ae8d42c1b61065089b7d48fe14aa73b7', UNISWAP],
  [[ETH, ARB, POLYGON, OP], '0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45', UNISWAP],
  [[BNB], '0xB971eF87ede563556b2ED4b1C0b0019111Dd85d2', UNISWAP],
  [[BASE], '0x2626664c2603336E57B271c5C0b26F421741e481', UNISWAP],
  [[AVAX], '0xbb00FF08d01D300023C629E8fFfFcb65A5a578cE', UNISWAP],
  // Aave V3 Pool and WETH_GATEWAY: github.com/bgd-labs/aave-address-book src/AaveV3<Chain>.sol
  [[ETH], '0x87870Bca3F3fD6335C3F4ce8392D69350B4fA4E2', AAVE_POOL],
  [[BNB], '0x6807dc923806fE8Fd134338EABCA509979a7e0cB', AAVE_POOL],
  [[BASE], '0xA238Dd80C259a72e81d7e4664a9801593F98d1c5', AAVE_POOL],
  [[ARB, POLYGON, OP, AVAX], '0x794a61358D6845594F94dc1DB02A252b5b4814aD', AAVE_POOL],
  [[ETH], '0xd01607c3C5eCABa394D8be377a08590149325722', AAVE_GATEWAY],
  [[BNB], '0x0c2C95b24529664fE55D4437D7A31175CFE6c4f7', AAVE_GATEWAY],
  [[BASE], '0xa0d9C1E9E48Ca30c8d8C3B5D69FF5dc1f6DFfC24', AAVE_GATEWAY],
  [[ARB], '0x5283BEcEd7ADF6D003225C13896E536f2D4264FF', AAVE_GATEWAY],
  [[POLYGON], '0xBC302053db3aA514A3c86B9221082f162B91ad63', AAVE_GATEWAY],
  [[OP], '0x5f2508cAE9923b02316254026CD43d7902866725', AAVE_GATEWAY],
  [[AVAX], '0x2825cE5921538d17cc15Ae00a8B24fF759C6CDaE', AAVE_GATEWAY],
  // Lido stETH, wstETH and the withdrawal queue: docs.lido.fi/deployed-contracts
  [[ETH], '0xae7ab96520DE3A18E5e111B5EaAb095312D7fE84', { p: 'lido', kind: 'stake' }],
  [[ETH], '0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0', { p: 'lido', kind: 'stake' }],
  [[ETH], '0x889edC2eDab5f40e902b864aD4d7AdE8E412F9B1', { p: 'lido', action: 'unstake' }],
  // 1inch Aggregation Router v6 and v5, one address on these chains: github.com/1inch/1inch-sdk-go constants/contracts.go
  // (v6) and helpers/consts/contracts/contracts.go at v0.0.5-developer-preview (v5)
  [ALL, '0x111111125421cA6dc452d289314280a0f8842A65', ONEINCH],
  [ALL, '0x1111111254eeb25477b68fb85ed929f73a960582', ONEINCH],
  // LI.FI diamond, one address on these chains: github.com/lifinance/contracts deployments/<chain>.json
  [ALL, '0x1231DEB6f5749EF6cE6943a275A1D3E7486F4EaE', LIFI]
]
let evmTable: Map<string, EvmContract> | null = null
let selectors: Map<EvmContract, Map<string, HistAction>> | null = null
function evmContract(chainId: number, address?: string): EvmContract | undefined {
  if (!address) return undefined
  if (!evmTable) {
    evmTable = new Map()
    for (const [chains, a, c] of EVM_LIST) for (const id of chains) evmTable.set(`${id}:${a.toLowerCase()}`, c)
  }
  return evmTable.get(`${chainId}:${address.toLowerCase()}`)
}
function evmFnAction(c: EvmContract, data?: string): HistAction | undefined {
  if (!c.fns || !data || data.length < 10) return undefined
  if (!selectors) selectors = new Map()
  let m = selectors.get(c)
  if (!m) selectors.set(c, (m = new Map(Object.entries(c.fns).map(([sig, a]) => [toFunctionSelector(sig).toLowerCase(), a]))))
  return m.get(data.slice(0, 10).toLowerCase())
}

/**
 * The protocol an EVM transaction calls and what it does: by the function it calls (Aave), the one purpose of the
 * contract (Lido's withdrawal queue), or the coins that move (a DEX router swaps). A spending right for a known
 * contract says so too.
 */
export function labelEvm(o: { chainId: number; to?: string; data?: string; changes: { token: string; delta: bigint; decimals: number }[]; spenders?: string[] }): HistLabel | undefined {
  const c = evmContract(o.chainId, o.to)
  const deltas = o.changes.map((x) => ({ id: x.token.toLowerCase(), delta: x.delta, decimals: x.decimals, native: x.token === 'native' }))
  if (c) {
    const a = evmFnAction(c, o.data) || c.action || byDeltas(c.kind, deltas) || (o.spenders?.length ? 'approve' : undefined)
    const name = NAMES[c.p]
    return { protocol: name, actions: a ? [a] : [], text: labelText(name, a ? [a] : []) }
  }
  const sp = o.spenders?.map((s) => evmContract(o.chainId, s)).find(Boolean)
  if (sp) return { protocol: NAMES[sp.p], actions: ['approve'], text: labelText(NAMES[sp.p], ['approve']) }
  return undefined
}
