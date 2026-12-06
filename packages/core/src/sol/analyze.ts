// What a Solana transaction does to this wallet, found by simulating it: SOL and token changes,
// and dangerous changes of rights (owner, delegate, close authority, Assign). Works for our own
// transfers, Jupiter swaps and anything a website asks to sign, legacy or v0.
import { fromB64, toB64 } from '../bytes'
import type { Rpc } from '../rpc'
import { COMPUTE_BUDGET_PROGRAM, SYSTEM_PROGRAM, TOKEN_2022_PROGRAM, TOKEN_PROGRAM, b58, decodeMessage, formatUnits, lookupTableAddresses, readU32, readU64, resolveKeys, serializeTransaction, type Bytes } from './tx'
import { knownSolProgram } from '../known'

export type FlagLevel = 'info' | 'warn' | 'block'
export interface Flag {
  level: FlagLevel
  code: string
  message: string
}
export interface TokenChange {
  mint: string
  delta: bigint
  decimals: number
  program: string
}
export interface SolAnalysis {
  error?: string
  /** lamports the wallet's own account changes by, fee excluded */
  solDelta: bigint
  /** the network fee: what the node says, never less than the message itself asks for (staticSolFee) */
  fee: bigint
  /** the wallet pays the fee (it is the fee payer); missing = count it as paid by the wallet */
  paysFee?: boolean
  /** the wallet's SOL before the transaction, lamports (missing when the node did not say) */
  balance?: bigint
  tokens: TokenChange[]
  programs: string[]
  /** every account of the message, lookup tables resolved (the history tells pools of a shared program apart by them) */
  keys?: string[]
  flags: Flag[]
  units: number
  logs: string[]
}

export const NONCE_ADVANCE = 4
const KNOWN_PROGRAMS: Record<string, string> = {
  '11111111111111111111111111111111': 'System',
  ComputeBudget111111111111111111111111111111: 'Compute Budget',
  TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA: 'Token',
  TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb: 'Token-2022',
  ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL: 'Associated Token',
  MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr: 'Memo',
  Memo1UhkJRfHyvLMcVucJwxXeuD728EqVDDwQDxFMNo: 'Memo',
  JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4: 'Jupiter',
  KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD: 'Kamino Lend',
  KvauGMspG5k6rtzrqqn7WNn3oZdyKqLKwK2XWQ8FLjd: 'Kamino Vaults',
  MFv2hWf31Z9kbCa1snEPYctwafyhdvnV7FZnsebVacA: 'marginfi',
  '1oopBoJG58DgkUVKkEzKgyG9dvRmpgeEm1AVjoHkF78': 'Loopscale',
  ExponentnaRg3CQbW6dqQNZKXp7gtZ9DGMp1cwC4HAS7: 'Exponent',
  whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc: 'Orca',
  LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo: 'Meteora',
  CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK: 'Raydium'
}
export const programName = (id: string): string | undefined => KNOWN_PROGRAMS[id] || knownSolProgram(id)

type Acc = { lamports: number; owner: string; data: [string, string] } | null

interface TokenAcc {
  mint: string
  owner: string
  amount: bigint
  delegate?: string
  closeAuthority?: string
}
function parseTokenAccount(a: Acc): TokenAcc | null {
  if (!a || (a.owner !== TOKEN_PROGRAM && a.owner !== TOKEN_2022_PROGRAM)) return null
  const d = fromB64(a.data[0])
  if (d.length < 165 || (d.length > 165 && d[165] !== 2)) return null // not a token account (mint, or other Token-2022 type)
  const key = (o: number) => b58.encode(d.slice(o, o + 32))
  return {
    mint: key(0),
    owner: key(32),
    amount: readU64(d, 64),
    delegate: readU32(d, 72) ? key(76) : undefined,
    closeAuthority: readU32(d, 129) ? key(133) : undefined
  }
}

const MEMO_PROGRAMS = new Set(['MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr', 'Memo1UhkJRfHyvLMcVucJwxXeuD728EqVDDwQDxFMNo'])
/**
 * The wallet's exact SOL change (fee excluded) worked out from the instructions alone, when the transaction uses only
 * the System, Compute Budget and Memo programs; null when another program could move lamports too. Checks the
 * simulation of plain transfers: a lying RPC cannot show a drain as a gain.
 */
export function staticSolDelta(m: ReturnType<typeof decodeMessage>, keys: string[], wallet: string): bigint | null {
  let d = 0n
  for (const ins of m.instructions) {
    const pid = keys[ins.programIdIndex]
    if (pid === COMPUTE_BUDGET_PROGRAM || MEMO_PROGRAMS.has(pid)) continue
    if (pid !== SYSTEM_PROGRAM || ins.data.length < 4) return null
    const acc = (k: number) => keys[ins.accounts[k]]
    const lam = (off: number) => (ins.data.length >= off + 8 ? readU64(ins.data, off) : null)
    const move = (l: bigint | null, from: number, to: number) => {
      if (l === null) return false
      if (acc(from) === wallet) d -= l
      if (acc(to) === wallet) d += l
      return true
    }
    const kind = readU32(ins.data, 0)
    if (kind === 0 || kind === 2 || kind === 5) {
      // CreateAccount (from, new), Transfer (from, to), WithdrawNonceAccount (nonce, to): lamports at offset 4
      if (!move(lam(4), 0, 1)) return null
    } else if (kind === 11) {
      // TransferWithSeed (from, base, to)
      if (!move(lam(4), 0, 2)) return null
    } else if (kind === 3) {
      // CreateAccountWithSeed (from, new): base pubkey, seed (u64 length + bytes), then lamports
      if (ins.data.length < 44) return null
      const len = readU64(ins.data, 36)
      if (len > 32n || !move(lam(44 + Number(len)), 0, 1)) return null
    } else if (![1, 4, 6, 7, 8, 9, 10, 12].includes(kind)) return null // the rest move no lamports
  }
  return d
}

/**
 * The fee the message itself asks for: 5000 lamports a signature, plus the priority fee of its ComputeBudget
 * instructions (unit limit x unit price in micro-lamports; without a limit, 200 000 units an instruction, at most
 * 1.4M). The node's getFeeForMessage is used when it is higher; a node that understates the fee cannot hide a
 * priority fee a site has set.
 */
export function staticSolFee(m: ReturnType<typeof decodeMessage>, keys: string[]): bigint {
  let limit: bigint | null = null
  let price = 0n
  let other = 0
  for (const ins of m.instructions) {
    if (keys[ins.programIdIndex] !== COMPUTE_BUDGET_PROGRAM) {
      other++
      continue
    }
    const d = ins.data
    if (d[0] === 2 && d.length >= 5) limit = BigInt(readU32(d, 1))
    else if (d[0] === 3 && d.length >= 9) price = readU64(d, 1)
  }
  let units = limit ?? BigInt(200_000 * other)
  if (units > 1_400_000n) units = 1_400_000n
  return 5000n * BigInt(m.numRequiredSignatures) + (units * price + 999_999n) / 1_000_000n
}

/**
 * Fee ceilings for a Solana transaction the wallet pays for. A normal fee is 0.000005 SOL a signature plus a
 * priority fee that dApps keep well under 0.005 SOL even when the network is busy (the wallet's own transfers stay
 * under 0.0001 SOL). Whoever builds the transaction sets the priority fee (ComputeBudget), so a site could otherwise
 * take the whole balance as the "fee":
 * - above SOL_FEE_WARN (0.005 SOL): a warning with the amount;
 * - above SOL_FEE_MAX (0.05 SOL), or above 0.005 SOL and more than SOL_FEE_SHARE_PCT (5%) of the SOL balance:
 *   fee-abusive, a hard block (siteRisk.ts) that cannot be confirmed.
 */
export const SOL_FEE_WARN = 5_000_000n
export const SOL_FEE_MAX = 50_000_000n
export const SOL_FEE_SHARE_PCT = 5n
export function solFeeFlags(fee: bigint, balance?: bigint): Flag[] {
  const sol = formatUnits(fee, 9)
  if (fee > SOL_FEE_MAX || (fee > SOL_FEE_WARN && balance !== undefined && fee * 100n > balance * SOL_FEE_SHARE_PCT))
    return [{ level: 'block', code: 'fee-abusive', message: `Fee of ${sol} SOL: a normal transaction never costs this much. This is a way to drain money through the fee` }]
  if (fee > SOL_FEE_WARN) return [{ level: 'warn', code: 'fee-high', message: `The fee is higher than usual: ${sol} SOL. It is usually under 0.005 SOL` }]
  return []
}

async function accounts(rpc: Rpc, keys: string[]): Promise<Acc[]> {
  const out: Acc[] = []
  for (let i = 0; i < keys.length; i += 100) {
    const r = await rpc<any>('getMultipleAccounts', [keys.slice(i, i + 100), { encoding: 'base64', commitment: 'confirmed' }])
    out.push(...(r.value as Acc[]))
  }
  return out
}

export async function analyzeSolana(rpc: Rpc, wallet: string, message: Bytes): Promise<SolAnalysis> {
  const m = decodeMessage(message)
  const me = m.accountKeys.indexOf(wallet)
  const flags: Flag[] = []
  if (me < 0 || !m.isSigner(me)) flags.push({ level: 'block', code: 'not-signer', message: 'This transaction is not signed by this wallet' })

  const tables = new Map<string, string[]>()
  if (m.lookups.length) {
    const t = await accounts(rpc, m.lookups.map((l) => l.account))
    m.lookups.forEach((l, i) => {
      if (!t[i]) throw new Error('The address lookup table of the transaction was not found')
      tables.set(l.account, lookupTableAddresses(fromB64(t[i]!.data[0])))
    })
  }
  const { keys, writable } = resolveKeys(m, tables)
  const programs = [...new Set(m.instructions.map((i) => keys[i.programIdIndex]))]

  // instruction-level red flags (before the simulation can hide anything)
  for (const ins of m.instructions) {
    const pid = keys[ins.programIdIndex]
    const acc = (k: number) => keys[ins.accounts[k]]
    if (pid === SYSTEM_PROGRAM && ins.data.length >= 4) {
      const kind = readU32(ins.data, 0)
      if ((kind === 1 || kind === 10) && acc(0) === wallet) flags.push({ level: 'block', code: 'assign', message: 'The transaction changes the owner of the wallet itself (Assign): this is how wallets are stolen' })
      if (kind === NONCE_ADVANCE && ins.accounts.length) flags.push({ level: 'warn', code: 'durable-nonce', message: 'Delayed transaction (durable nonce): it can be executed at any time later' })
    }
    if ((pid === TOKEN_PROGRAM || pid === TOKEN_2022_PROGRAM) && ins.data.length) {
      if (ins.data[0] === 6) flags.push({ level: 'block', code: 'set-authority', message: 'The transaction changes the authority over a token account (SetAuthority)' })
      if (ins.data[0] === 4 || ins.data[0] === 13) flags.push({ level: 'warn', code: 'approve', message: 'The transaction lets someone spend your tokens (Approve)' })
    }
  }

  const watch = keys.filter((_, i) => writable[i])
  const pre = await accounts(rpc, watch)
  const sim = async (replace: boolean) =>
    (
      await rpc<any>('simulateTransaction', [
        toB64(serializeTransaction(Array.from({ length: m.numRequiredSignatures }, () => new Uint8Array(64)), message)),
        { encoding: 'base64', sigVerify: false, replaceRecentBlockhash: replace, commitment: 'confirmed', accounts: { encoding: 'base64', addresses: watch } }
      ])
    ).value
  let s = await sim(false)
  if (s.err && /BlockhashNotFound/.test(JSON.stringify(s.err))) s = await sim(true)

  const asked = staticSolFee(m, keys)
  const quoted = await rpc<any>('getFeeForMessage', [toB64(message), { commitment: 'confirmed' }]).then(
    (r) => BigInt(r?.value ?? 0),
    () => 0n
  )
  const fee = quoted > asked ? quoted : asked
  // the fee leaves the wallet like any transfer: a ceiling, since whoever built the transaction chose it
  const paysFee = m.accountKeys[0] === wallet
  const mine = watch.indexOf(wallet)
  const balance = mine >= 0 && pre[mine] ? BigInt(pre[mine]!.lamports) : undefined
  if (paysFee) flags.push(...solFeeFlags(fee, balance))
  const result: SolAnalysis = { solDelta: 0n, fee, paysFee, balance, tokens: [], programs, keys, flags, units: s.unitsConsumed || 0, logs: s.logs || [] }
  if (s.err) {
    result.error = explainSimError(s.err, s.logs || [])
    flags.push({ level: 'block', code: 'sim-failed', message: result.error })
    return result
  }

  const post: Acc[] = s.accounts || []
  const deltas = new Map<string, { delta: bigint; program: string }>()
  watch.forEach((k, i) => {
    const a = pre[i]
    const b = post[i]
    if (k === wallet) {
      // the simulated balance already has the fee taken off when this wallet pays it (the fee the node quoted);
      // report it separately: `fee` is counted on top, so a node that understates it still has the real fee counted
      result.solDelta = BigInt(b?.lamports ?? 0) - BigInt(a?.lamports ?? 0) + (paysFee ? (quoted > 0n ? quoted : asked) : 0n)
      if (b && b.owner !== SYSTEM_PROGRAM) flags.push({ level: 'block', code: 'assign', message: 'After this transaction the wallet belongs to a program, not to you' })
      return
    }
    const ta = parseTokenAccount(a)
    const tb = parseTokenAccount(b)
    if (ta?.owner === wallet || tb?.owner === wallet) {
      const mint = (tb || ta)!.mint
      const program = (b || a)!.owner
      const d = (tb?.owner === wallet ? tb.amount : 0n) - (ta?.owner === wallet ? ta.amount : 0n)
      const cur = deltas.get(mint) || { delta: 0n, program }
      cur.delta += d
      deltas.set(mint, cur)
      if (ta?.owner === wallet && tb && tb.owner !== wallet) flags.push({ level: 'block', code: 'owner-change', message: 'Your token account goes to another owner' })
      if (tb?.owner === wallet && tb.delegate && tb.delegate !== ta?.delegate) flags.push({ level: 'warn', code: 'delegate', message: `Someone gets the right to spend your tokens: ${tb.delegate.slice(0, 4)}…${tb.delegate.slice(-4)}` })
      if (tb?.owner === wallet && tb.closeAuthority && tb.closeAuthority !== wallet && tb.closeAuthority !== ta?.closeAuthority) flags.push({ level: 'block', code: 'close-authority', message: 'Someone gets the right to close your token account' })
    }
  })
  // plain System transfers: the instructions say exactly what leaves the wallet, whatever the RPC simulated
  const expected = me >= 0 ? staticSolDelta(m, keys, wallet) : null
  if (expected !== null && (result.solDelta - expected > fee || expected - result.solDelta > fee)) {
    const abs = expected < 0n ? -expected : expected
    flags.push({ level: 'block', code: 'sim-mismatch', message: `The node simulation does not match the transaction itself: by its instructions ${formatUnits(abs, 9)} SOL ${expected < 0n ? 'goes out' : 'comes in'}. The node is wrong or lying` })
    if (expected < result.solDelta) result.solDelta = expected // show the worse of the two
  }
  const mints = [...deltas.keys()]
  const dec = mints.length ? await accounts(rpc, mints) : []
  result.tokens = mints
    .map((mint, i) => ({ mint, delta: deltas.get(mint)!.delta, program: deltas.get(mint)!.program, decimals: dec[i] ? fromB64(dec[i]!.data[0])[44] : 0 }))
    .filter((t) => t.delta !== 0n)
  return result
}

/** Turn a simulation error into something a person can act on. */
export function explainSimError(err: unknown, logs: string[] = []): string {
  const s = JSON.stringify(err)
  const log = logs.join('\n')
  if (/InsufficientFundsForRent/.test(s)) {
    const idx = (err as any)?.InsufficientFundsForRent?.account_index
    return idx === 0 ? 'After the transfer the wallet must keep at least 0.00089 SOL (or exactly zero)' : 'Send at least 0.00089 SOL to a new address: this is the minimum for a new Solana account'
  }
  if (/AccountNotFound/.test(s)) return 'The wallet has no SOL to pay the fee'
  if (/insufficient lamports/i.test(log)) return 'Not enough SOL'
  if (/insufficient funds/i.test(log)) return 'Not enough tokens'
  if (/slippage|0x1771|SlippageToleranceExceeded/i.test(log)) return 'The price moved past the allowed slippage: refresh the quote'
  if (/BlockhashNotFound/.test(s)) return 'The network did not recognize the recent block. Try again'
  return 'Simulation failed: ' + s.slice(0, 200)
}
