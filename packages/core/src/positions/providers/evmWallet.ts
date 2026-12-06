// Native coin + well-known token balances on every supported EVM chain via public RPC.
// Used when no aggregator key is set (aggregators list all tokens themselves).
import { formatUnits, getAddress, type Address } from 'viem'
import { ERC20_ABI, EVM_CHAINS, evmClient } from '../evmChains'
import { pool } from '../net'
import { llamaPrices, priceKey } from '../prices'
import { invalidate } from '../ratelimit'
import { makePosition, proto, type Provider } from './types'
import type { Position } from '../shared/types'

const WALLET = proto('Wallet', { id: 'wallet' })
const lastFingerprint = new Map<string, string>()

// Token logos from the public Trust Wallet assets repository.
const TW: Record<string, string> = {
  ethereum: 'ethereum', arbitrum: 'arbitrum', base: 'base', optimism: 'optimism', polygon: 'polygon', bsc: 'smartchain',
  avalanche: 'avalanchec', linea: 'linea', scroll: 'scroll', zksync: 'zksync', gnosis: 'xdai', sonic: 'sonic', mantle: 'mantle'
}
// Yield-bearing ERC-20s are positions in the protocol that issued them.
const EVM_YIELD: Record<string, [string, string]> = {
  '0xdbdc1ef57537e34680b898e1febd3d68c7389bcb': ['infiniFi', 'infinifi'],
  '0x9d39a5de30e57443bff2a8307a4256c8797a3497': ['Ethena', 'ethena'],
  '0x7f39c581f595b53c5cb19bd0b3f8da6c935e2ca0': ['Lido', 'lido'],
  '0xae7ab96520de3a18e5e111b5eaab095312d7fe84': ['Lido', 'lido'],
  '0xcd5fe23c85820f7b72d0926fc9b05b43e359b7ee': ['ether.fi', 'ether.fi'],
  '0xa3931d71877c0e7a3148cb7eb4463524fec27fbd': ['Sky', 'sky']
}
const TW_BASE = 'https://raw.githubusercontent.com/trustwallet/assets/master/blockchains'
const NATIVE_LOGO: Record<string, string> = {
  ETH: `${TW_BASE}/ethereum/info/logo.png`, BNB: `${TW_BASE}/smartchain/info/logo.png`, POL: `${TW_BASE}/polygon/info/logo.png`,
  AVAX: `${TW_BASE}/avalanchec/info/logo.png`, xDAI: `${TW_BASE}/xdai/info/logo.png`, MNT: `${TW_BASE}/mantle/info/logo.png`
}
const tokenLogo = (chain: string, address?: string, symbol?: string) =>
  address ? (TW[chain] ? `${TW_BASE}/${TW[chain]}/assets/${getAddress(address)}/logo.png` : undefined) : symbol ? NATIVE_LOGO[symbol] : undefined

export const evmWallet: Provider = {
  id: 'evm-wallet',
  name: 'EVM wallet (RPC)',
  tier: 'wallet',
  skip: (ctx) => (!ctx.wallet.evm ? 'no EVM address' : null),
  async run(ctx) {
    const user = ctx.wallet.evm as Address
    const raw: { chain: string; symbol: string; amount: number; priceId: string; address?: string }[] = []
    const failed: string[] = []
    const covered: string[] = []
    await pool(EVM_CHAINS, 6, async (ch) => {
      try {
        const client = evmClient(ch.key)
        const native = await client.getBalance({ address: user })
        covered.push(`${ch.key}|native`)
        if (native > 0n) raw.push({ chain: ch.key, symbol: ch.nativeSymbol, amount: Number(formatUnits(native, 18)), priceId: ch.nativePriceId })
        if (!ch.tokens.length) return
        const res = await client.multicall({
          allowFailure: true,
          contracts: ch.tokens.flatMap((t) => [
            { address: t, abi: ERC20_ABI, functionName: 'balanceOf', args: [user] } as const,
            { address: t, abi: ERC20_ABI, functionName: 'decimals' } as const,
            { address: t, abi: ERC20_ABI, functionName: 'symbol' } as const
          ])
        })
        ch.tokens.forEach((t, i) => {
          const b = res[3 * i]
          if (b.status === 'success') covered.push(`${ch.key}|${t.toLowerCase()}`)
          if (b.status !== 'success' || (b.result as bigint) === 0n) return
          const dec = res[3 * i + 1].status === 'success' ? Number(res[3 * i + 1].result) : 18
          const sym = res[3 * i + 2].status === 'success' ? String(res[3 * i + 2].result) : '?'
          raw.push({ chain: ch.key, symbol: sym, amount: Number(formatUnits(b.result as bigint, dec)), priceId: `${ch.llama}:${t}`, address: t })
        })
      } catch {
        failed.push(ch.key)
      }
    })
    const prices = await llamaPrices(raw.map((r) => r.priceId))
    const out: Position[] = raw.map((r) => {
      const price = prices.get(priceKey(r.priceId))?.price ?? 0
      return makePosition({
        walletId: ctx.wallet.id,
        source: 'evm-wallet',
        chain: r.chain,
        kind: r.address && EVM_YIELD[r.address.toLowerCase()] ? 'vault' : 'wallet',
        protocol: r.address && EVM_YIELD[r.address.toLowerCase()] ? proto(EVM_YIELD[r.address.toLowerCase()][0], { logo: `https://icons.llamao.fi/icons/protocols/${EVM_YIELD[r.address.toLowerCase()][1]}?w=64&h=64` }) : WALLET,
        tokens: [{ symbol: r.symbol, amount: r.amount, price, usd: r.amount * price, address: r.address, logo: tokenLogo(r.chain, r.address, r.symbol) }]
      })
    })
    // balances moved since last time: make Zerion refetch instead of serving its cached positions
    const fp = raw.map((r) => `${r.chain}:${r.address || 'n'}:${r.amount.toPrecision(6)}`).sort().join('|')
    const prev = lastFingerprint.get(user)
    if (prev !== undefined && prev !== fp) invalidate(`zerion:pos:${user}`)
    lastFingerprint.set(user, fp)
    return { positions: out, covered, note: failed.length ? `RPC nodes did not respond: ${failed.join(', ')}` : undefined }
  }
}
