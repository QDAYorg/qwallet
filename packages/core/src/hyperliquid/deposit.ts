// "Deposit": how the wallet's USDC gets into its Hyperliquid account.
// Hyperliquid's bridge (Bridge2) on Arbitrum credits native USDC sent to it to the account that sent it, from 5 USDC;
// less is lost (https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/bridge2: address
// 0x2df1c51e09aecf9cacb7bc98cb1742757f163df7, "The minimum deposit amount is 5 USDC"). The docs now call this bridge
// legacy (CCTP is preferred) but still document deposits to it.
// So the deposit is always a plain USDC transfer from this wallet's own Arbitrum address: USDC elsewhere is first
// brought there by LI.FI (to this wallet's own address, never to the bridge: the bridge would credit LI.FI's
// contract, the sender), then sent on. Only native USDC (0xaf88…5831) counts: USDC.e sent to the bridge is lost.

export const HL_BRIDGE = '0x2df1c51e09aecf9cacb7bc98cb1742757f163df7' as const
export const ARB_CHAIN = 42161
export const ARB_USDC = '0xaf88d065e77c8cC2239327C5EDb3A432268e5831' as const
export const SOL_USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
export const MIN_DEPOSIT = 5
/** a routed deposit asks for this much more than the minimum: the bridge's fee and slippage come off on the way */
export const ROUTE_MIN = 6

/** A USDC balance the wallet holds (UI units). */
export interface UsdcSource {
  chain: 'evm' | 'solana'
  chainId?: number
  /** token address or mint */
  token: string
  amount: number
}
export type DepositRoute =
  | { kind: 'direct' }
  | { kind: 'route'; from: UsdcSource }
  | { kind: 'none'; reason: string }

/** networks LI.FI brings USDC from cheaply first; Ethereum's gas makes it the last resort */
const ORDER = [ARB_CHAIN, 8453, 10, 137, 56, 43114, 100, 1]
const rank = (s: UsdcSource) => (s.chain === 'solana' ? 3.5 : ((i) => (i < 0 ? 6.5 : i))(ORDER.indexOf(s.chainId!)))

/** Native USDC on Arbitrum, by its address. */
export const isArbUsdc = (s: Pick<UsdcSource, 'chain' | 'chainId' | 'token'>) => s.chain === 'evm' && s.chainId === ARB_CHAIN && s.token.toLowerCase() === ARB_USDC.toLowerCase()

/**
 * Where `amount` USDC comes from: Arbitrum's native USDC when there is enough of it, else the cheapest network that
 * holds all of it (a 1% margin for the route), else none. Below the bridge's minimum it is always none.
 */
export function depositRoute(amount: number, sources: UsdcSource[]): DepositRoute {
  if (!(amount >= MIN_DEPOSIT)) return { kind: 'none', reason: `Minimum ${MIN_DEPOSIT} USDC` }
  const arb = sources.find(isArbUsdc)
  if (arb && arb.amount >= amount) return { kind: 'direct' }
  if (amount < ROUTE_MIN) return { kind: 'none', reason: `From another network the minimum is ${ROUTE_MIN} USDC` }
  // elsewhere: Solana's USDC, or USDC of another EVM network (USDC.e on Arbitrum never)
  const usable = sources.filter((s) => (s.chain === 'solana' ? s.token === SOL_USDC : s.chainId !== ARB_CHAIN))
  const from = usable
    .filter((s) => s.amount >= amount * 1.01)
    .sort((a, b) => rank(a) - rank(b) || b.amount - a.amount)[0]
  if (from) return { kind: 'route', from }
  if (usable.some((s) => s.amount >= amount)) return { kind: 'none', reason: 'Not enough left for the transfer fee: use a slightly smaller amount' }
  const total = sources.reduce((n, s) => n + s.amount, 0)
  return { kind: 'none', reason: total >= amount ? 'No single network has this much USDC' : 'Not enough USDC' }
}
