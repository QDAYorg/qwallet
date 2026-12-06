// Solana wallet: SOL, SPL + Token-2022 balances, native stake accounts. Prices and names from Jupiter.
import { isYieldToken, protocolForToken } from '../discovery'
import { jupTokens } from '../prices'
import { hasRate, redemptionRate } from '../rates'
import { num, pool } from '../net'
import { PROGRAM_NAMES, solRpc, solTokenBalances, WSOL } from '../solana'
import { llamaLogo, makePosition, proto, type Provider } from './types'
import type { Position, UnknownAsset } from '../shared/types'

const WALLET = proto('Wallet', { id: 'wallet' })
const STAKING = proto('Native staking', { id: 'solana-staking', logo: llamaLogo('solana') })
const LST = proto('Liquid staking', { id: 'liquid-staking' })
const YIELD_TOKENS = proto('Yield tokens', { id: 'yield-tokens' })
// DefiLlama's logo slug where it is not the protocol's own name
const LOGO_SLUG: Record<string, string> = { reflect: 'reflect-tranches' }

// Points that holding a token earns, at the protocol's published per-dollar daily rate.
const TOKEN_POINTS: Record<string, { program: string; perUsd: number; url?: string }> = {
  '9iq5Q33RSiz1WcupHAQKbHBZkpn92UxBG2HfPWAZhMCa': { program: 'Unitas Points', perUsd: 5 },
  HnnGv3HrSqjRpgdFmx7vQGjntNEoex1SU4e9Lxcxuihz: { program: 'Hylo XP', perUsd: 1, url: 'https://hylo.so' },
  '5YMkXAYccHSGnHn9nob9xEvv6Pvka9DZWH7nTbotTu9E': { program: 'Hylo XP', perUsd: 5, url: 'https://hylo.so' }
}

/** Find which program issued a mint (mint authority owner) to explain unknown tokens. */
async function issuer(mint: string): Promise<string | undefined> {
  try {
    const m = await solRpc<any>('getAccountInfo', [mint, { encoding: 'jsonParsed' }])
    const auth = m?.value?.data?.parsed?.info?.mintAuthority
    if (!auth) return undefined
    const a = await solRpc<any>('getAccountInfo', [auth, { encoding: 'base64', dataSlice: { offset: 0, length: 0 } }])
    const owner = a?.value?.owner
    if (!owner || owner === '11111111111111111111111111111111') return undefined
    return PROGRAM_NAMES[owner] ? `${PROGRAM_NAMES[owner]} (${owner.slice(0, 4)}…)` : `program ${owner.slice(0, 6)}…${owner.slice(-4)}`
  } catch {
    return undefined
  }
}

export const solanaWallet: Provider = {
  id: 'solana-wallet',
  name: 'Solana wallet (RPC + Jupiter)',
  tier: 'wallet',
  skip: (ctx) => (!ctx.wallet.sol ? 'no Solana address' : null),
  async run(ctx) {
    const owner = ctx.wallet.sol!
    const [bal, balances, stakeW, stakeS] = await Promise.all([
      solRpc<any>('getBalance', [owner]),
      solTokenBalances(owner),
      solRpc<any[]>('getProgramAccounts', ['Stake11111111111111111111111111111111111111', { encoding: 'jsonParsed', filters: [{ memcmp: { offset: 44, bytes: owner } }] }]).catch(() => []),
      solRpc<any[]>('getProgramAccounts', ['Stake11111111111111111111111111111111111111', { encoding: 'jsonParsed', filters: [{ memcmp: { offset: 12, bytes: owner } }] }]).catch(() => [])
    ])
    const sol = num(bal?.value) / 1e9
    const meta = await jupTokens([WSOL, ...balances.keys()])
    // Exact redemption rates beat thin-liquidity DEX prices for yield tokens.
    for (const mint of balances.keys()) {
      const t = meta.get(mint)
      if (!hasRate(mint, t)) continue
      const rr = await redemptionRate(mint, t)
      if (rr && t) {
        // a share of another yield token is worth nothing known until that token has a price (never a guessed $1)
        const under = rr.stable ? 1 : (await jupTokens([rr.underlying])).get(rr.underlying)?.usdPrice
        if (under) t.usdPrice = rr.rate * under
        else if (rr.usd) t.usdPrice = rr.usd
      }
    }
    const solPrice = meta.get(WSOL)?.usdPrice ?? 0
    const out: Position[] = []
    const unknown: UnknownAsset[] = []
    const w = ctx.wallet.id
    if (sol > 0) out.push(makePosition({ walletId: w, source: 'solana-wallet', chain: 'solana', kind: 'wallet', protocol: WALLET, tokens: [{ symbol: 'SOL', amount: sol, price: solPrice, usd: sol * solPrice, logo: meta.get(WSOL)?.icon, address: WSOL }] }))
    const unknownMints: { mint: string; amount: number }[] = []
    for (const [mint, amount] of balances) {
      const t = meta.get(mint)
      const price = t?.usdPrice ?? 0
      if (!t || (!t.symbol && !price)) {
        unknownMints.push({ mint, amount })
        continue
      }
      const tags = t.tags || []
      const isLst = tags.includes('lst')
      const usdVal = amount * price
      // Yield-bearing tokens are positions in the protocol that issued them, not plain balances.
      const yieldTok = isYieldToken(t, mint)
      const issuer = yieldTok ? await protocolForToken(mint, t) : null
      // Wallet only: a yield token whose issuer is not known is still DeFi (the tracker lists it with the wallet)
      const protocol = issuer
        ? proto(issuer.name, { logo: llamaLogo(LOGO_SLUG[issuer.name.toLowerCase()] || issuer.name.toLowerCase()), url: issuer.url || (issuer.name === 'Reflect' ? 'https://reflect.money' : undefined) })
        : isLst
          ? LST
          : yieldTok
            ? YIELD_TOKENS
            : WALLET
      out.push(
        makePosition({
          walletId: w,
          source: 'solana-wallet',
          chain: 'solana',
          kind: isLst ? 'stake' : issuer || yieldTok ? 'vault' : 'wallet',
          protocol,
          label: issuer || isLst || yieldTok ? t.name : tags.includes('yb') ? 'Yield token' : undefined,
          tokens: [{ symbol: t.symbol || mint.slice(0, 4), name: t.name, amount, price, usd: usdVal, logo: t.icon, address: mint }],
          points: TOKEN_POINTS[mint] && usdVal >= 1 ? [{ program: TOKEN_POINTS[mint].program, perDay: usdVal * TOKEN_POINTS[mint].perUsd, url: TOKEN_POINTS[mint].url, note: 'estimate from the published protocol rate' }] : undefined
        })
      )
    }
    await pool(unknownMints, 3, async ({ mint, amount }) => {
      unknown.push({ walletId: w, chain: 'solana', address: mint, amount, hint: await issuer(mint) })
    })
    const seen = new Set<string>()
    for (const s of [...(stakeW || []), ...(stakeS || [])]) {
      if (seen.has(s.pubkey)) continue
      seen.add(s.pubkey)
      const lamports = num(s.account?.lamports) / 1e9
      const voter = s.account?.data?.parsed?.info?.stake?.delegation?.voter
      out.push(
        makePosition({
          walletId: w,
          source: 'solana-wallet',
          chain: 'solana',
          kind: 'stake',
          protocol: STAKING,
          label: voter ? `Validator ${voter.slice(0, 4)}…${voter.slice(-4)}` : 'Stake account',
          tokens: [{ symbol: 'SOL', amount: lamports, price: solPrice, usd: lamports * solPrice, logo: meta.get(WSOL)?.icon }]
        })
      )
    }
    return { positions: out, unknown }
  }
}
