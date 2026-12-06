// Solana JSON-RPC helper. Uses Helius when a key is set, otherwise the public mainnet endpoint.
import { postJson } from './net'
import { count, rateLimiter } from './ratelimit'
import type { Rpc } from '../rpc'
import { SOL_PUBLIC_RPCS, rpcPlatform, rpcPool } from '../sol/pool'

// Helius free plan: stay well under its per-second limit.
const heliusSlot = rateLimiter(4)

let heliusKey: string | undefined
export function setHeliusKey(k: string | undefined) {
  heliusKey = k
}

let rpcOverride: string | undefined
/** The wallet passes its own mainnet RPC (for example a personal Helius URL). */
export function setSolanaRpc(url: string | undefined) {
  rpcOverride = url
}

export function rpcUrl() {
  if (rpcOverride) return rpcOverride
  return heliusKey ? `https://mainnet.helius-rpc.com/?api-key=${heliusKey}` : 'https://api.mainnet-beta.solana.com'
}

// no own node and no key: the wallet's public pool (api.mainnet-beta refuses browsers, publicnode refuses token lists)
let pool: Rpc | undefined
const publicPool = () => (pool ??= rpcPool(SOL_PUBLIC_RPCS[rpcPlatform()], { timeoutMs: 20_000 }))

let id = 0
export async function solRpc<T = any>(method: string, params: unknown[]): Promise<T> {
  if (!rpcOverride && !heliusKey)
    return publicPool()<T>(method, params).catch((e: Error) => {
      throw new Error(`RPC ${method}: ${e.message}`)
    })
  if (heliusKey) {
    await heliusSlot()
    count('helius')
  }
  const r = await postJson<any>(rpcUrl(), { jsonrpc: '2.0', id: ++id, method, params }, { timeoutMs: 30000, retries: 3 })
  if (r.error) throw new Error(`RPC ${method}: ${r.error.message}`)
  return r.result as T
}

/** All SPL + Token-2022 balances of an owner (ui amounts), shared between providers for 30 s. */
const balCache = new Map<string, { t: number; p: Promise<Map<string, number>> }>()
export function solTokenBalances(owner: string): Promise<Map<string, number>> {
  const c = balCache.get(owner)
  if (c && Date.now() - c.t < 30_000) return c.p
  const p = (async () => {
    const [a, b] = await Promise.all([
      solRpc<any>('getTokenAccountsByOwner', [owner, { programId: TOKEN_PROGRAM }, { encoding: 'jsonParsed' }]),
      solRpc<any>('getTokenAccountsByOwner', [owner, { programId: TOKEN_2022 }, { encoding: 'jsonParsed' }])
    ])
    const m = new Map<string, number>()
    for (const acc of [...(a?.value || []), ...(b?.value || [])]) {
      const info = acc.account?.data?.parsed?.info
      const amt = parseFloat(info?.tokenAmount?.uiAmountString || '0')
      if (amt > 0) m.set(info.mint, (m.get(info.mint) || 0) + amt)
    }
    return m
  })()
  balCache.set(owner, { t: Date.now(), p })
  p.catch(() => balCache.delete(owner))
  return p
}

export const TOKEN_PROGRAM ='TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'
export const TOKEN_2022 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'
export const WSOL = 'So11111111111111111111111111111111111111112'

/** Known Solana programs, used to explain where an unrecognised token came from. */
export const PROGRAM_NAMES: Record<string, string> = {
  KvauGMspG5k6rtzrqqn7WNn3oZdyKqLKwK2XWQ8FLjd: 'Kamino Vaults',
  KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD: 'Kamino Lend',
  '6LtLpnUFNByNXLyCoK9wA2MykKAmQNZKBdY8s47dehDc': 'Kamino Liquidity',
  MFv2hWf31Z9kbCa1snEPYctwafyhdvnV7FZnsebVacA: 'marginfi / Project 0',
  jupeiUmn818Jg1ekPURTpr4mFo29p46vygyykFJ3wZC: 'Jupiter Lend',
  '1oopBoJG58DgkUVKkEzKgyG9dvRmpgeEm1AVjoHkF78': 'Loopscale',
  whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc: 'Orca Whirlpools',
  LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo: 'Meteora DLMM',
  'Eo7WjKq67rjJQSZxS6z3YkapzY3eMj6Xy8X5EQVn5UaB': 'Meteora Pools',
  dRiftyHA39MWEi3m9aunc5MzRF1JYuBsbn6VPcn33UH: 'Drift',
  CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK: 'Raydium CLMM',
  '675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8': 'Raydium AMM',
  SPoo1Ku8WFXoNDMHPsrGSTSG1Y47rzgn41SLUNakuHy: 'SPL Stake Pool',
  SP12tWFxD9oJsVWNavTTBZvMbA6gkAmxtVgxdqvyvhY: 'Sanctum',
  ExponentnaRg3CQbW6dqQNZKXp7gtZ9DGMp1cwC4HAS7: 'Exponent',
  FarmsPZpWu9i7Kky8tPN37rs2TpmMrAZrC7S7vJa91Hr: 'Kamino Farms',
  VALT7AM76ZWfRhjVeYQRrLvNRLvqBzNs8dTsAcLW3jj: 'Unitas',
  SUSD2TSk8DJodCkPviKb2okzbeQ597kCBjLVjq3G7pp: 'Unitas Staking',
  sVau1tXvayVWfotzm9Ahcv2qfnnfRWttt78BCnNC6dD: 'Exponent Strategy Vaults',
  XPTrnchoawiUc9iYJrpfchS8vgr8Y5X2QGBdHPXukty: 'Exponent Risk-Tranching',
  onreuGhHHgVzMWSkj2oQDLDtvvGvoepBPkqyaubFcwe: 'OnRe'
}
