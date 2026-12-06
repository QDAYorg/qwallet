// The small pieces of EVM swaps the popup needs before the swap screen itself is loaded (EvmSwap.tsx loads lazily):
// which coins can be swapped, the key a token opens the swap with, and the bridge line in the history.
import { canSwapFrom, swapKey } from '@qwallet/core/evm/swapTokens'
import type { Asset, JournalEntry } from '../shared'

const ref = (a: Pick<Asset, 'chain' | 'chainId' | 'id'>) => ({ chain: a.chain as 'solana' | 'evm', chainId: a.chainId, id: a.id })
/** Coins the swap can give: Solana and the EVM networks LI.FI serves whose nodes can simulate (not Avalanche). */
export const swappable = (a: Pick<Asset, 'chain' | 'chainId'>) => (a.chain === 'solana' || a.chain === 'evm') && canSwapFrom({ chain: a.chain, chainId: a.chainId })
/** The key the token screen opens the swap with: 'solana:<mint>', 'evm:8453:native'. */
export const swapFromKey = (a: Pick<Asset, 'chain' | 'chainId' | 'id'>) => swapKey(ref(a))

/** In the history: where a bridge transfer is, and the receiving transaction once the bridge has sent it. */
export function BridgeNote({ j }: { j: JournalEntry }) {
  if (!j.bridge) return null
  if (j.dest?.explorer)
    return (
      <>
        {', '}
        <a href={j.dest.explorer} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()} style={{ color: 'var(--text-2)', textDecoration: 'none', borderBottom: '1px solid var(--line-2)' }}>
          received on {j.bridge.toNetwork}
        </a>
      </>
    )
  return <>{j.status === 'sent' ? `, bridging to ${j.bridge.toNetwork}` : ''}</>
}
