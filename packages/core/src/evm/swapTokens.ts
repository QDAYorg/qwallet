// Networks of the swap, LI.FI constants and the small helpers both apps and the popup use (no viem, no token
// lists: the common tokens per network are in swapList.ts).
import { EVM_CHAINS, evmChain } from './chains'

// LI.FI constants and text helpers live here, without viem, so the popup can use them and stay small
export const LIFI_API = 'https://li.quest/v1'
/** LI.FI's id for Solana (its own numbering, not an EVM chain id). */
export const LIFI_SOLANA = 1151111081099710
export const LIFI_NATIVE = '0x0000000000000000000000000000000000000000'
/** SOL as LI.FI names it on Solana. */
export const LIFI_SOL = '11111111111111111111111111111111'
/**
 * The LI.FI Diamond (the one contract its transactions call and its approvals go to), pinned per network: the API
 * answer is checked against this list, so a changed or forged answer cannot send the wallet's tokens elsewhere.
 * From li.quest/v1/chains (diamondAddress), November 2026.
 */
export const LIFI_DIAMOND: Record<number, `0x${string}`> = {
  1: '0x1231DEB6f5749EF6cE6943a275A1D3E7486F4EaE',
  10: '0x1231DEB6f5749EF6cE6943a275A1D3E7486F4EaE',
  56: '0x1231DEB6f5749EF6cE6943a275A1D3E7486F4EaE',
  137: '0x1231DEB6f5749EF6cE6943a275A1D3E7486F4EaE',
  8453: '0x1231DEB6f5749EF6cE6943a275A1D3E7486F4EaE',
  42161: '0x1231DEB6f5749EF6cE6943a275A1D3E7486F4EaE',
  43114: '0x1231DEB6f5749EF6cE6943a275A1D3E7486F4EaE',
  100: '0x1231DEB6f5749EF6cE6943a275A1D3E7486F4EaE',
  999: '0x0a0758d937d1059c356D4714e57F5df0239bce1A'
}
/** BridgeData.receiver when the money goes to a non-EVM network: the real receiver is then in the facet's own data. */
export const LIFI_NON_EVM_RECEIVER = '0x11f111f111f111F111f111f111F111f111f111F1'

/* ---------------- what the person sees ---------------- */
export const usdText = (n: number) => (n > 0 && n < 0.01 ? '< $0.01' : `$${n.toFixed(2)}`)
export function etaText(sec: number, crossChain: boolean): string {
  if (!crossChain) return 'instant'
  if (sec < 60) return `≈ ${Math.max(1, Math.round(sec))} s`
  if (sec < 5400) return `≈ ${Math.round(sec / 60)} min`
  return `≈ ${Math.round(sec / 3600)} h`
}

export interface SwapToken {
  chain: 'solana' | 'evm'
  /** EVM chain id; missing on Solana */
  chainId?: number
  /** 'native' for an EVM network's coin, 'SOL' for SOL, otherwise the token address or mint */
  id: string
  symbol: string
  decimals: number
  name?: string
  icon?: string
}

/** EVM networks where LI.FI swaps and bridges (its contract is pinned for them), in the wallet's network order. */
export const SWAP_EVM_CHAINS = EVM_CHAINS.filter((c) => !c.testnet && LIFI_DIAMOND[c.id]).map((c) => c.id)
/**
 * Networks money can leave from: Solana (Jupiter, same network only) and EVM networks whose nodes can simulate
 * the transaction; without a simulation (Avalanche) the wallet signs no foreign transaction, swaps included.
 */
export const canSwapFrom = (t: Pick<SwapToken, 'chain' | 'chainId'>) => t.chain === 'solana' || (t.chainId !== undefined && !!LIFI_DIAMOND[t.chainId] && !evmChain(t.chainId)?.noSimulate)
/** LI.FI's chain id and token address of a wallet token. */
export const lifiChainOf = (t: Pick<SwapToken, 'chain' | 'chainId'>) => (t.chain === 'solana' ? LIFI_SOLANA : t.chainId!)
export const lifiTokenOf = (t: Pick<SwapToken, 'chain' | 'id'>) => (t.chain === 'solana' ? (t.id === 'SOL' ? LIFI_SOL : t.id) : t.id === 'native' ? LIFI_NATIVE : t.id)
export const isEvmAddress = (s: string) => /^0x[0-9a-fA-F]{40}$/.test(s.trim())
/** The search in a token list: the ticker from its start, the name anywhere in it, or the exact address / mint. */
export function matchesToken(t: Pick<SwapToken, 'symbol' | 'name' | 'id'>, query: string): boolean {
  const q = query.trim().toLowerCase()
  if (!q) return false
  return t.symbol.toLowerCase().startsWith(q) || (q.length >= 3 && !!t.name && t.name.toLowerCase().includes(q)) || t.id.toLowerCase() === q
}
/** One key for a token on its network: 'solana:<mint>', 'evm:8453:native'. */
export const swapKey = (t: Pick<SwapToken, 'chain' | 'chainId' | 'id'>) => (t.chain === 'solana' ? 'solana:' + t.id : `evm:${t.chainId}:${t.id === 'native' ? 'native' : t.id.toLowerCase()}`)
