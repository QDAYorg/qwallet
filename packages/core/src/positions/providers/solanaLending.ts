// marginfi / Project 0 (read on-chain) and Jupiter Lend Earn (public API).
import { getJson, num } from '../net'
import { jupTokens } from '../prices'
import { solRpc } from '../solana'
import { llamaLogo, makePosition, proto, type Provider } from './types'
import type { Position } from '../shared/types'

const MARGINFI = 'MFv2hWf31Z9kbCa1snEPYctwafyhdvnV7FZnsebVacA'
const MF = proto('marginfi', { id: 'marginfi', logo: llamaLogo('marginfi-lending'), url: 'https://app.0.xyz' })
const P0_POINTS = [{ program: 'Project 0 Points', url: 'https://app.0.xyz', note: 'earned on deposits; the balance shows on the Project 0 site' }]

// I80F48 fixed point: signed little-endian i128 with 48 fractional bits.
function i80f48(buf: Buffer, off: number): number {
  let v = 0n
  for (let i = 15; i >= 0; i--) v = (v << 8n) | BigInt(buf[off + i])
  if (v & (1n << 127n)) v -= 1n << 128n
  return Number(v) / 2 ** 48
}

const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
function b58(bytes: Buffer): string {
  let n = BigInt('0x' + (bytes.toString('hex') || '0'))
  let s = ''
  while (n > 0n) {
    s = BASE58[Number(n % 58n)] + s
    n /= 58n
  }
  for (const b of bytes) {
    if (b !== 0) break
    s = '1' + s
  }
  return s
}

// MarginfiAccount: 8 disc | group 32 | authority 32 | balances[16] x 104 bytes
const BAL_OFF = 72
const BAL_SIZE = 104

export const marginfi: Provider = {
  id: 'marginfi',
  name: 'marginfi (on-chain)',
  tier: 'native',
  skip: (ctx) => (!ctx.wallet.sol ? 'no Solana address' : null),
  async run(ctx) {
    const owner = ctx.wallet.sol!
    const accts = await solRpc<any[]>('getProgramAccounts', [MARGINFI, { encoding: 'base64', filters: [{ memcmp: { offset: 40, bytes: owner } }] }])
    const balances: { bank: string; asset: number; liab: number }[] = []
    for (const a of accts || []) {
      const data = Buffer.from(a.account.data[0], 'base64')
      for (let i = 0; i < 16; i++) {
        const o = BAL_OFF + i * BAL_SIZE
        if (o + BAL_SIZE > data.length) break
        if (data[o] !== 1) continue
        const bank = b58(data.subarray(o + 1, o + 33))
        balances.push({ bank, asset: i80f48(data, o + 40), liab: i80f48(data, o + 56) })
      }
    }
    if (!balances.length) return { positions: [] }
    const banks = [...new Set(balances.map((b) => b.bank))]
    const info = await solRpc<any>('getMultipleAccounts', [banks, { encoding: 'base64' }])
    // Bank: 8 disc | mint 32 | decimals u8 | group 32 | pad 7 | asset_share_value I80F48 | liability_share_value I80F48
    const bankData = new Map<string, { mint: string; dec: number; assetSv: number; liabSv: number }>()
    banks.forEach((b, i) => {
      const v = info?.value?.[i]
      if (!v) return
      const d = Buffer.from(v.data[0], 'base64')
      bankData.set(b, { mint: b58(d.subarray(8, 40)), dec: d[40], assetSv: i80f48(d, 80), liabSv: i80f48(d, 96) })
    })
    const tokens = await jupTokens([...bankData.values()].map((b) => b.mint))
    const out: Position[] = []
    for (const bal of balances) {
      const bk = bankData.get(bal.bank)
      if (!bk) continue
      const t = tokens.get(bk.mint)
      const price = t?.usdPrice ?? 0
      const sym = t?.symbol || bk.mint.slice(0, 4)
      const supply = (bal.asset * bk.assetSv) / 10 ** bk.dec
      const debt = (bal.liab * bk.liabSv) / 10 ** bk.dec
      if (supply * (price || 1) > 0.001)
        out.push(makePosition({ walletId: ctx.wallet.id, source: 'marginfi', chain: 'solana', protocol: MF, kind: 'supply', tokens: [{ symbol: sym, amount: supply, price, usd: supply * price, logo: t?.icon, address: bk.mint }], points: P0_POINTS }))
      if (debt * (price || 1) > 0.001)
        out.push(makePosition({ walletId: ctx.wallet.id, source: 'marginfi', chain: 'solana', protocol: MF, kind: 'borrow', tokens: [{ symbol: sym, amount: debt, price, usd: debt * price, logo: t?.icon, address: bk.mint }] }))
    }
    return { positions: out }
  }
}

const JUP = proto('Jupiter Lend', { id: 'jupiter', logo: llamaLogo('jupiter-lend'), url: 'https://jup.ag/lend' })

export const jupiterLend: Provider = {
  id: 'jupiter-lend',
  name: 'Jupiter Lend',
  tier: 'native',
  skip: (ctx) => (!ctx.wallet.sol ? 'no Solana address' : null),
  async run(ctx) {
    const list = await getJson<any[]>(`https://lite-api.jup.ag/lend/v1/earn/positions?users=${ctx.wallet.sol}`)
    const out: Position[] = []
    for (const p of list || []) {
      const a = p.token?.asset || {}
      const dec = num(a.decimals) || num(p.token?.decimals) || 6
      const amount = num(p.underlyingAssets) / 10 ** dec
      if (amount <= 0) continue
      const price = num(a.price)
      out.push(
        makePosition({
          walletId: ctx.wallet.id,
          source: 'jupiter-lend',
          chain: 'solana',
          protocol: JUP,
          kind: 'supply',
          label: 'Earn',
          tokens: [{ symbol: a.symbol || '?', amount, price, usd: amount * price, logo: a.logoUrl, address: a.address }],
          apy: num(p.token?.totalRate) / 10000 || undefined
        })
      )
    }
    return { positions: out }
  }
}
