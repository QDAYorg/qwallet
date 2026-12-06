// "Check address": read-only on-chain facts of a card's saved deposit address, and a plain verdict. KAST has no
// public API, so this is what the chain can say, and no more:
// - the format fits the network, and the address is not a token contract or the wallet's own (the apps add their
//   poisoning checks on top);
// - the address has received the deposit's coin, and when last;
// - deposits are forwarded onward. A custodial card (KAST) sweeps its deposit addresses to its own wallets soon after
//   money arrives, so an outgoing transfer of the same coin after an incoming one (or a balance below the last
//   deposit) means the provider still serves the address. No treasury address is hardcoded: none is published.
// Sources, keyless, few requests: Blockscout or Routescan where they answer (whole history, newest first), else the
// network's own nodes (eth_getLogs over the last blocks they allow: a window), the Solana RPC pool (the token
// account's last transactions), TronGrid's /v1 history through tronGet (paced), toncenter v3 jetton transfers.
import { Address } from '@ton/core'
import { erc20Abi } from 'viem'
import { cardNet, cardToken, depositProblem, type CardCoin, type CardDeposit, type CardToken } from './card'
import { EVM_CHAINS, evmChain } from './evm/chains'
import { client } from './evm/ops'
import { BLOCKSCOUT, ROUTESCAN } from './evm/tokens'
import { getJson, jsonRpc, type Rpc } from './rpc'
import { classify } from './sol/transfer'
import { getAta, TOKEN_PROGRAM } from './sol/tx'
import { tonCall, tonBalances, type TonNet } from './ton'
import { tronBalances, tronGet, type TronNet } from './tron'

const DAY = 86_400_000
const HOUR = 3_600_000
/** A transfer of the deposit's coin to or from the address. */
export interface Move {
  /** ms */
  t: number
  dir: 'in' | 'out'
  /** base units */
  amount: bigint
  hash?: string
}
export interface DepositFacts {
  /** how far back the history goes: 'all' (an explorer, or a short history read whole), or the ms the window covers */
  span: 'all' | number
  /** newest first */
  moves: Move[]
  /** the coin's balance at the address now */
  balance?: bigint
  /** the network knows the address: a balance, a nonce or any transfer */
  seen: boolean
  /** what the address is when it is not a plain wallet */
  kind?: 'token' | 'contract' | 'program' | 'mint' | 'token-account'
  /** the history could not be read (the rest may still be) */
  historyError?: string
}

/* ---------------- the verdict ---------------- */
export type CheckTone = 'pos' | 'wait' | 'warn' | 'neg'
export interface CheckVerdict {
  tone: CheckTone
  title: string
  lines: string[]
}
/** An outgoing transfer after an incoming one is its sweep; one not swept within a day is still waiting. */
export const SWEEP_WAIT = DAY
const ago = (now: number, t: number) => {
  const d = Math.floor((now - t) / DAY)
  return d < 1 ? 'today' : `${d} ${d === 1 ? 'day' : 'days'} ago`
}
const date = (t: number) => new Date(t).toLocaleDateString('en-US', { day: 'numeric', month: 'long', year: 'numeric' })
const spanText = (ms: number) => (ms < 2 * DAY ? `${Math.max(1, Math.round(ms / HOUR))} h` : `${Math.round(ms / DAY)} days`)

/** The token contracts the wallet knows on a card network: an address equal to one is never a deposit address. */
export function isKnownToken(dep: Pick<CardDeposit, 'net' | 'address'>): boolean {
  const a = dep.address.trim()
  const n = cardNet(dep.net)
  if (n.family === 'evm') return !!EVM_CHAINS.find((c) => c.id === n.chainId)?.tokens.some((t) => t.address.toLowerCase() === a.toLowerCase())
  const coins: CardCoin[] = ['USDC', 'USDT']
  return coins.some((c) => cardToken(dep.net, c)?.id === a)
}

/** What the last deposits and sweeps say. */
export function sweepsOf(f: Pick<DepositFacts, 'moves' | 'balance'>) {
  const ins = f.moves.filter((m) => m.dir === 'in').sort((a, b) => b.t - a.t)
  const outs = f.moves.filter((m) => m.dir === 'out').sort((a, b) => b.t - a.t)
  const lastIn = ins[0]
  const lastOut = outs[0]
  // swept: money left after the last deposit came, or less is there now than that deposit brought
  const swept = !!lastIn && ((!!lastOut && lastOut.t >= lastIn.t) || (f.balance !== undefined && f.balance < lastIn.amount))
  // a sweep of an earlier deposit: the provider served the address before
  const before = !!lastIn && outs.some((o) => ins.some((i) => i !== lastIn && o.t >= i.t))
  return { ins, outs, lastIn, lastOut, swept, before }
}

export interface CheckOpts {
  /** «KAST», «Gnosis Pay» or the card's name */
  provider: string
  /** the wallet's own addresses on that network */
  own?: string[]
  now?: number
  /** the address is the person's own account the card spends from (a Gnosis Pay Safe): nothing sweeps it */
  safe?: boolean
}
/** A Gnosis Pay Safe: a contract must be there; its top-ups and what left it (card payments, withdrawals). */
function safeVerdict(f: DepositFacts, now: number, done: (tone: CheckTone, title: string, lines?: string[]) => CheckVerdict): CheckVerdict {
  if (f.kind === 'token') return done('neg', 'This is a token contract address, not a Safe: do not send funds there')
  if (f.kind !== 'contract') return done('warn', 'There is no Safe at this address: check the address in Gnosis Pay', ['A Gnosis Pay account address is a Safe contract on Gnosis'])
  const s = sweepsOf({ moves: f.moves })
  const window = f.span === 'all' ? '' : spanText(f.span)
  const lines = [...(s.lastOut ? [`Last debit on ${date(s.lastOut.t)}`] : []), ...(window ? [`Checked the history for the last ${window}`] : []), ...(f.historyError ? [f.historyError] : [])]
  if (s.lastIn) return done('pos', `The Safe is in place: last top-up ${ago(now, s.lastIn.t)}`, lines)
  return done('wait', window ? `The Safe is in place, no top-ups seen in the last ${window}` : 'The Safe is in place, no top-ups yet', lines)
}
/**
 * The verdict of "Check" for a deposit address, from its facts (null: they could not be read, `error` says why).
 * `own`: the wallet's own addresses on that network. `provider`: «KAST» or the card's name.
 */
export function depositVerdict(dep: CardDeposit, f: DepositFacts | null, o: CheckOpts & { error?: string }): CheckVerdict {
  const now = o.now ?? Date.now()
  const app = o.provider === 'KAST' ? 'the KAST app' : `the ${o.provider} app`
  const last = `Only ${app} can do a full check`
  const done = (tone: CheckTone, title: string, lines: string[] = []): CheckVerdict => ({ tone, title, lines: [...lines, last] })
  const bad = depositProblem(dep.net, dep.address)
  if (bad) return done('neg', `The address is not valid: ${bad}`)
  const evm = cardNet(dep.net).family === 'evm'
  const a = dep.address.trim()
  if ((o.own || []).some((x) => (evm ? x.toLowerCase() === a.toLowerCase() : x === a))) return done('neg', 'This is your wallet address, not the card\'s', [`Get the deposit address in ${app}`])
  if (isKnownToken(dep) || f?.kind === 'token' || f?.kind === 'mint' || f?.kind === 'program') return done('neg', 'This is a contract address, not a deposit address: do not send funds there', ['Check the address in ' + app])
  if (!f) return done('warn', `Could not check${o.error ? `: ${o.error}` : ''}. Try again later`)
  if (o.safe) return safeVerdict(f, now, done)
  const extra: string[] = []
  if (f.kind === 'token-account') extra.push('This is a token account, not a wallet address: a card usually gives a wallet address. Check it in ' + app)
  if (f.kind === 'contract') extra.push('There is a contract at this address: deposit addresses can be like that, but check it in ' + app)
  const s = sweepsOf(f)
  const window = f.span === 'all' ? '' : spanText(f.span)
  if (!s.lastIn) {
    if (f.historyError) return done('warn', 'Could not read the address history: try again later', [...extra, f.historyError])
    if (window && (f.span as number) < 30 * DAY) return done('wait', `No top-ups seen in the last ${window}`, [...extra, `Without an explorer key the wallet cannot see older ${cardNet(dep.net).name} history`, ...(f.seen ? ['The address already exists on the network'] : [])])
    return done('wait', 'No top-ups to this address yet', [...extra, ...(window ? [`Checked the history for the last ${window}`] : [])])
  }
  const info = [`Top-ups seen: ${s.ins.length}, last on ${date(s.lastIn.t)}`, ...(s.lastOut ? [`Funds last moved on from here on ${date(s.lastOut.t)}`] : []), ...(window ? [`Checked the history for the last ${window}`] : [])]
  if (s.swept) return done('pos', `The address is active: last top-up ${ago(now, s.lastIn.t)}, the funds reached ${o.provider}`, [...extra, ...info])
  if (now - s.lastIn.t < SWEEP_WAIT) return done('wait', `The top-up from ${Math.max(1, Math.round((now - s.lastIn.t) / HOUR))} h ago has not been collected yet: check later`, [...extra, ...(s.before ? [`${o.provider} has collected top-ups from this address before`] : []), ...info])
  return done('warn', `There are top-ups, but none have been collected for a while: check the address in ${app}`, [...extra, ...info])
}

/* ---------------- parsing what the sources answer ---------------- */
const lc = (s: unknown) => String(s ?? '').toLowerCase()
const big = (v: unknown): bigint | null => {
  try {
    return typeof v === 'string' && /^\d+$/.test(v) ? BigInt(v) : typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? BigInt(v) : null
  } catch {
    return null
  }
}
const newest = (l: Move[]) => l.sort((a, b) => b.t - a.t)

/** Blockscout v2 /addresses/{a}/token-transfers?type=ERC-20&token=…: the address's transfers of that token. */
export function parseBlockscoutTransfers(j: any, address: string, token: string): Move[] {
  if (!Array.isArray(j?.items)) throw new Error('Blockscout: unexpected response')
  const out: Move[] = []
  for (const x of j.items) {
    const tok = x?.token?.address_hash ?? x?.token?.address
    const from = lc(x?.from?.hash)
    const to = lc(x?.to?.hash)
    const amount = big(x?.total?.value)
    const t = Date.parse(String(x?.timestamp))
    if (lc(tok) !== lc(token) || amount === null || !Number.isFinite(t)) continue
    if (to === lc(address)) out.push({ t, dir: 'in', amount, hash: x?.transaction_hash })
    else if (from === lc(address)) out.push({ t, dir: 'out', amount, hash: x?.transaction_hash })
  }
  return newest(out)
}
/** Etherscan-style `tokentx` (Routescan): `result` of transfers, timeStamp in seconds. */
export function parseTokenTx(j: any, address: string, token: string): Move[] {
  // «No transactions found» comes as status 0 with an empty result
  if (j?.status === '0' && Array.isArray(j?.result) && !j.result.length) return []
  if (!Array.isArray(j?.result)) throw new Error('Explorer: unexpected response')
  const out: Move[] = []
  for (const x of j.result) {
    const amount = big(x?.value)
    const t = Number(x?.timeStamp) * 1000
    if (lc(x?.contractAddress) !== lc(token) || amount === null || !Number.isFinite(t)) continue
    if (lc(x?.to) === lc(address)) out.push({ t, dir: 'in', amount, hash: x?.hash })
    else if (lc(x?.from) === lc(address)) out.push({ t, dir: 'out', amount, hash: x?.hash })
  }
  return newest(out)
}
const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'
const topicOf = (a: string) => '0x' + '0'.repeat(24) + a.toLowerCase().replace(/^0x/, '')
/** eth_getLogs answers (Transfer of `token`, in: to the address, out: from it) with the time of each log. */
export function parseTransferLogs(logs: any[], address: string, token: string, timeOf: (block: number, log: any) => number): Move[] {
  const out: Move[] = []
  for (const l of logs || []) {
    if (lc(l?.address) !== lc(token) || lc(l?.topics?.[0]) !== TRANSFER || l?.removed) continue
    const from = lc(l.topics[1])
    const to = lc(l.topics[2])
    let amount: bigint
    try {
      amount = BigInt(l.data === '0x' ? 0 : l.data)
    } catch {
      continue
    }
    const t = timeOf(parseInt(l.blockNumber, 16), l)
    if (!Number.isFinite(t)) continue
    if (to === topicOf(address)) out.push({ t, dir: 'in', amount, hash: l.transactionHash })
    else if (from === topicOf(address)) out.push({ t, dir: 'out', amount, hash: l.transactionHash })
  }
  return newest(out)
}
/** TronGrid /v1/accounts/{a}/transactions/trc20: `data` of transfers, block_timestamp in ms. */
export function parseTrc20(j: any, address: string, token: string): Move[] {
  if (!Array.isArray(j?.data)) throw new Error('TronGrid: unexpected response')
  const out: Move[] = []
  for (const x of j.data) {
    const amount = big(x?.value)
    const t = Number(x?.block_timestamp)
    if (x?.token_info?.address !== token || amount === null || !Number.isFinite(t) || (x?.type && x.type !== 'Transfer')) continue
    if (x.to === address) out.push({ t, dir: 'in', amount, hash: x.transaction_id })
    else if (x.from === address) out.push({ t, dir: 'out', amount, hash: x.transaction_id })
  }
  return newest(out)
}
const tonRaw = (a: string): string | null => {
  try {
    return Address.parse(a).toRawString().toUpperCase()
  } catch {
    return null
  }
}
/** toncenter v3 /jetton/transfers: source and destination are the owners (raw form), transaction_now in seconds. */
export function parseJettonTransfers(j: any, address: string, master: string): Move[] {
  if (!Array.isArray(j?.jetton_transfers)) throw new Error('toncenter: unexpected response')
  const me = tonRaw(address)
  const want = tonRaw(master)
  const out: Move[] = []
  for (const x of j.jetton_transfers) {
    const amount = big(x?.amount)
    const t = Number(x?.transaction_now) * 1000
    if (x?.transaction_aborted || amount === null || !Number.isFinite(t) || tonRaw(String(x?.jetton_master)) !== want) continue
    if (tonRaw(String(x?.destination)) === me) out.push({ t, dir: 'in', amount, hash: x?.transaction_hash })
    else if (tonRaw(String(x?.source)) === me) out.push({ t, dir: 'out', amount, hash: x?.transaction_hash })
  }
  return newest(out)
}
/** A Solana transaction (jsonParsed): the change of `owner`'s balance of `mint`, as a move (none when it did not change). */
export function solMoveOf(tx: any, owner: string, mint: string, signature?: string): Move | null {
  const sum = (l: any[]) => (l || []).filter((b) => b?.owner === owner && b?.mint === mint).reduce((s: bigint, b) => s + (big(b?.uiTokenAmount?.amount) ?? 0n), 0n)
  if (!tx?.meta || tx.meta.err) return null
  const delta = sum(tx.meta.postTokenBalances) - sum(tx.meta.preTokenBalances)
  const t = Number(tx.blockTime) * 1000
  if (!delta || !Number.isFinite(t)) return null
  return { t, dir: delta > 0n ? 'in' : 'out', amount: delta > 0n ? delta : -delta, hash: signature }
}

/* ---------------- reading the network ---------------- */
export interface CheckEnv {
  sol: Rpc
  tron: TronNet
  ton: TonNet
}
/** Blocks one eth_getLogs may cover, per network: what its public nodes allowed in November 2026. */
export const LOG_SPAN: Record<number, number> = { 100: 600_000, 42161: 1_000_000, 137: 9_000 }
const SPANS = (chainId: number) => [...new Set([LOG_SPAN[chainId] ?? 45_000, 45_000, 9_000])].sort((a, b) => b - a)
const rangeError = (e: unknown) => /range|limit|too large|too many|blocks/i.test(String((e as Error)?.message ?? e))

/**
 * Transfers of `token` to and from `address` in the last blocks the network's nodes allow in one request each (two
 * requests: in and out), and the time the window covers. Exported for Gnosis Pay's history (gnosispay.ts).
 */
export async function logMoves(chainId: number, token: string, address: string, o: { span?: number; rpcs?: string[] } = {}): Promise<{ moves: Move[]; span: number }> {
  const chain = evmChain(chainId)
  const urls = (o.rpcs || chain?.rpcs || []).slice(0, 3)
  let last: unknown = new Error('No network node')
  for (const url of urls) {
    const rpc = jsonRpc(url)
    try {
      const head = parseInt(await rpc<string>('eth_blockNumber'), 16)
      for (const span of o.span ? [o.span] : SPANS(chainId)) {
        const from = Math.max(0, head - span)
        const q = (topics: (string | null)[]) => rpc<any[]>('eth_getLogs', [{ address: token, fromBlock: '0x' + from.toString(16), toBlock: '0x' + head.toString(16), topics }])
        let logs: any[]
        try {
          const [ins, outs] = await Promise.all([q([TRANSFER, null, topicOf(address)]), q([TRANSFER, topicOf(address)])])
          logs = [...ins, ...outs]
        } catch (e) {
          last = e
          if (rangeError(e)) continue
          throw e
        }
        // the log's own time where the node gives it, else a straight line between the window's two ends
        const stamp = async (n: number) => Number((await rpc<any>('eth_getBlockByNumber', ['0x' + n.toString(16), false]))?.timestamp) * 1000
        const [t0, t1] = await Promise.all([stamp(from), stamp(head)])
        const timeOf = (n: number, l: any) => (l?.blockTimestamp ? parseInt(l.blockTimestamp, 16) * 1000 : t0 + ((t1 - t0) * (n - from)) / Math.max(1, head - from))
        return { moves: parseTransferLogs(logs, address, token, timeOf), span: t1 - t0 }
      }
    } catch (e) {
      last = e
    }
  }
  throw last instanceof Error ? last : new Error(String(last))
}

async function evmFacts(chainId: number, t: CardToken, address: `0x${string}`): Promise<DepositFacts> {
  const c = client(chainId)
  const [code, nonce, balance] = await Promise.all([
    c.getCode({ address }).catch(() => undefined),
    c.getTransactionCount({ address }).catch(() => undefined),
    c.readContract({ address: t.id as `0x${string}`, abi: erc20Abi, functionName: 'balanceOf', args: [address] }).then((v) => v as bigint, () => undefined)
  ])
  let kind: DepositFacts['kind']
  if (code && code !== '0x') {
    // a contract that answers totalSupply() is a token: nobody's deposit address
    const supply = await c.readContract({ address, abi: erc20Abi, functionName: 'totalSupply' }).then(() => true, () => false)
    kind = supply ? 'token' : 'contract'
  }
  let moves: Move[] | null = null
  let span: DepositFacts['span'] = 'all'
  let historyError: string | undefined
  // one page of the explorer, newest first: a full page means older transfers exist, so it is a window
  const page = (l: Move[], more: boolean) => ((span = more && l.length ? Date.now() - l[l.length - 1].t : 'all'), l)
  if (BLOCKSCOUT[chainId]) moves = await getJson(`${BLOCKSCOUT[chainId]}/api/v2/addresses/${address}/token-transfers?type=ERC-20&token=${t.id}`, { timeoutMs: 10_000, retries: 0 }).then((j) => page(parseBlockscoutTransfers(j, address, t.id), !!j?.next_page_params), () => null)
  if (!moves && ROUTESCAN[chainId])
    moves = await getJson(`https://api.routescan.io/v2/network/${ROUTESCAN[chainId]}/evm/${chainId}/etherscan/api?module=account&action=tokentx&address=${address}&contractaddress=${t.id}&page=1&offset=50&sort=desc`, { timeoutMs: 10_000, retries: 0 }).then((j) => page(parseTokenTx(j, address, t.id), (j?.result?.length ?? 0) >= 50), () => null)
  if (!moves) {
    const r = await logMoves(chainId, t.id, address).catch((e) => ((historyError = 'The network nodes did not return the history'), void e, null))
    moves = r?.moves || []
    span = r ? r.span : 0
  }
  return { span, moves, balance, seen: !!nonce || !!balance || moves.length > 0 || kind !== undefined, kind, historyError }
}

async function solFacts(rpc: Rpc, mint: string, owner: string): Promise<DepositFacts> {
  const k = await classify(rpc, owner).catch(() => undefined)
  const kind: DepositFacts['kind'] = k === 'mint' ? 'mint' : k === 'program' ? 'program' : k === 'token-account' ? 'token-account' : undefined
  const ata = getAta(owner, mint, TOKEN_PROGRAM)
  const [bal, sigs] = await Promise.all([
    rpc<any>('getTokenAccountBalance', [ata, { commitment: 'confirmed' }]).then((r) => big(r?.value?.amount) ?? undefined, () => undefined),
    rpc<any[]>('getSignaturesForAddress', [ata, { limit: 20, commitment: 'confirmed' }]).catch(() => null)
  ])
  if (!sigs) return { span: 0, moves: [], balance: bal, seen: k !== undefined && k !== 'missing', kind, historyError: 'The Solana node did not return the history' }
  // the newest few transactions say what came and what left; older ones only count the window
  const take = sigs.filter((x) => !x?.err).slice(0, 8)
  const txs = await Promise.all(take.map((x) => rpc<any>('getTransaction', [x.signature, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 0, commitment: 'confirmed' }]).catch(() => null)))
  const moves = newest(txs.map((tx, i) => solMoveOf(tx, owner, mint, take[i].signature)).filter((m): m is Move => !!m))
  const oldest = Number(take[take.length - 1]?.blockTime) * 1000
  const span = sigs.length <= take.length || !Number.isFinite(oldest) ? 'all' : Date.now() - oldest
  return { span, moves, balance: bal, seen: (k !== undefined && k !== 'missing') || sigs.length > 0, kind }
}

async function tronFacts(net: TronNet, token: string, address: string): Promise<DepositFacts> {
  const [bal, hist] = await Promise.all([
    tronBalances(net, address).then((l) => l.find((x) => x.id === token)?.amount, () => undefined),
    tronGet<any>(net, `/v1/accounts/${address}/transactions/trc20?limit=50&only_confirmed=true&contract_address=${token}`).then((j) => ({ moves: parseTrc20(j, address, token), more: !!j?.meta?.fingerprint }), (e: Error) => e)
  ])
  if (hist instanceof Error) return { span: 0, moves: [], balance: bal, seen: !!bal, historyError: 'TronGrid did not return the history' }
  const span = hist.more && hist.moves.length ? Date.now() - hist.moves[hist.moves.length - 1].t : 'all'
  return { span, moves: hist.moves, balance: bal, seen: !!bal || hist.moves.length > 0 }
}

async function tonFacts(net: TonNet, master: string, address: string): Promise<DepositFacts> {
  const bal = await tonBalances(net, address).then((l) => l.find((x) => x.id === master)?.amount, () => undefined)
  const hist = await tonCall<any>(net, '/v3/jetton/transfers', { owner_address: address, jetton_master: master, limit: 30, sort: 'desc' }).then((j) => parseJettonTransfers(j, address, master), (e: Error) => e)
  if (hist instanceof Error) return { span: 0, moves: [], balance: bal, seen: !!bal, historyError: 'toncenter did not return the history' }
  const span = hist.length >= 30 ? Date.now() - hist[hist.length - 1].t : 'all'
  return { span, moves: hist, balance: bal, seen: !!bal || hist.length > 0 }
}

/** The on-chain facts of a deposit address (read-only). Throws when nothing could be read at all. */
export async function depositFacts(dep: CardDeposit, env: CheckEnv): Promise<DepositFacts> {
  const t = cardToken(dep.net, dep.coin)
  if (!t) throw new Error('The wallet does not know this coin on this network')
  const a = dep.address.trim()
  const n = cardNet(dep.net)
  if (n.family === 'evm') return evmFacts(n.chainId!, t, a as `0x${string}`)
  if (n.family === 'solana') return solFacts(env.sol, t.id, a)
  if (n.family === 'tron') return tronFacts(env.tron, t.id, a)
  return tonFacts(env.ton, t.id, a)
}
/** "Check": the facts and the verdict; a failed read is a verdict too. */
export async function checkDeposit(dep: CardDeposit, env: CheckEnv, o: CheckOpts): Promise<CheckVerdict & { facts: DepositFacts | null }> {
  if (depositProblem(dep.net, dep.address) || isKnownToken(dep)) return { ...depositVerdict(dep, null, o), facts: null }
  try {
    const facts = await depositFacts(dep, env)
    return { ...depositVerdict(dep, facts, o), facts }
  } catch (e) {
    return { ...depositVerdict(dep, null, { ...o, error: (e as Error)?.message }), facts: null }
  }
}
