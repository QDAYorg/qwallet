// Approvals manager: the spending rights the wallet has handed out on an EVM chain (ERC-20 allowances and
// ERC-721/1155 operator approvals), and the transactions that revoke them. Candidates come from the wallet's
// Approval / ApprovalForAll logs (Blockscout's keyless logs API; the chain's RPC over recent blocks as a fallback)
// and from a check of the wallet's tokens against well-known protocol contracts; the live values are read with
// multicall, so a right that was already used up or revoked is not shown.
import { erc20Abi, formatUnits, parseAbi, type Hex, type PublicClient } from 'viem'
import { getJson } from '../rpc'
import { evmChain } from './chains'
import { APPROVAL_CAP_TOKENS, client, MULTICALL3, type EvmTx } from './ops'
import { knownSpenders, spenderLabel } from './spenders'
import { BLOCKSCOUT, cleanText } from './tokens'

export { spenderLabel } from './spenders'
export const TOPIC_APPROVAL = '0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925'
export const TOPIC_APPROVAL_FOR_ALL = '0x17307eab39ab6107e8899845ad3d59bd9653f200f220920489ca2b5937696c31'
/** Blockscout instances whose logs API filters by topic1 correctly (Optimism's answers "no logs" for any owner). */
const LOGS_OK = new Set([1, 8453, 42161, 137, 11155111, 84532, 421614, 11155420, 46630])

export interface ApprovalCandidate {
  kind: 'erc20' | 'nft'
  token: `0x${string}`
  spender: `0x${string}`
  /** the last block with such an event, when known */
  block?: number
}
const topicAddr = (t: unknown) => (typeof t === 'string' && /^0x[0-9a-fA-F]{64}$/.test(t) ? (('0x' + t.slice(26)).toLowerCase() as `0x${string}`) : null)
export const ownerTopic = (owner: string) => '0x' + owner.toLowerCase().replace(/^0x/, '').padStart(64, '0')

/**
 * Candidates from Approval / ApprovalForAll logs whose owner is the wallet (Blockscout's and the RPC's log shape:
 * {address, topics, data, blockNumber}). An ERC-20 Approval has three topics; an ERC-721 Approval of one token has
 * four and is skipped (it ends with the transfer of that token).
 */
export function parseApprovalLogs(logs: unknown, owner: string): ApprovalCandidate[] {
  const me = owner.toLowerCase()
  const out = new Map<string, ApprovalCandidate>()
  for (const l of Array.isArray(logs) ? (logs as any[]) : []) {
    const topics: unknown[] = Array.isArray(l?.topics) ? l.topics.filter((t: unknown) => t !== null && t !== undefined) : []
    const token = typeof l?.address === 'string' && /^0x[0-9a-fA-F]{40}$/.test(l.address) ? (l.address.toLowerCase() as `0x${string}`) : null
    const t0 = String(topics[0] || '').toLowerCase()
    if (!token || topicAddr(topics[1]) !== me) continue
    const spender = topicAddr(topics[2])
    if (!spender || /^0x0{40}$/.test(spender)) continue
    let kind: ApprovalCandidate['kind'] | null = null
    if (t0 === TOPIC_APPROVAL && topics.length === 3) kind = 'erc20'
    else if (t0 === TOPIC_APPROVAL_FOR_ALL && topics.length === 3) kind = 'nft'
    if (!kind) continue
    const block = typeof l.blockNumber === 'string' ? parseInt(l.blockNumber, l.blockNumber.startsWith('0x') ? 16 : 10) : typeof l.blockNumber === 'bigint' ? Number(l.blockNumber) : undefined
    const k = `${kind}|${token}|${spender}`
    const prev = out.get(k)
    if (!prev || (block !== undefined && (prev.block ?? -1) < block)) out.set(k, { kind, token, spender, block: Number.isFinite(block) ? block : undefined })
  }
  return [...out.values()]
}

/** Etherscan-style getLogs on Blockscout (owner as topic1). Throws when the instance does not answer. */
async function blockscoutLogs(chainId: number, owner: string): Promise<{ list: ApprovalCandidate[]; full: boolean }> {
  const base = BLOCKSCOUT[chainId]
  const one = async (topic0: string) => {
    const j = await getJson<any>(`${base}/api?module=logs&action=getLogs&fromBlock=0&toBlock=latest&topic0=${topic0}&topic1=${ownerTopic(owner)}&topic0_1_opr=and`, { timeoutMs: 30000, retries: 1 })
    if (j?.status !== '1' && !/no logs/i.test(String(j?.message || ''))) throw new Error('Blockscout: ' + String(j?.message || 'no response').slice(0, 80))
    const result = Array.isArray(j?.result) ? j.result : []
    return { list: parseApprovalLogs(result, owner), full: result.length < 1000 }
  }
  const [a, b] = await Promise.all([one(TOPIC_APPROVAL), one(TOPIC_APPROVAL_FOR_ALL)])
  return { list: [...a.list, ...b.list], full: a.full && b.full }
}

/** The chain's RPC over its most recent blocks (public nodes limit eth_getLogs ranges): best effort. */
async function rpcLogs(c: PublicClient, owner: string, windows = 10, size = 10_000): Promise<{ list: ApprovalCandidate[]; blocks: number }> {
  const latest = Number(await c.getBlockNumber())
  const list: ApprovalCandidate[] = []
  let covered = 0
  const deadline = Date.now() + 20_000
  for (let i = 0; i < windows && Date.now() < deadline; i++) {
    const to = latest - i * size
    const from = Math.max(0, to - size + 1)
    try {
      const logs = await c.request({ method: 'eth_getLogs', params: [{ fromBlock: ('0x' + from.toString(16)) as Hex, toBlock: ('0x' + to.toString(16)) as Hex, topics: [[TOPIC_APPROVAL, TOPIC_APPROVAL_FOR_ALL] as Hex[], ownerTopic(owner) as Hex] }] } as any)
      list.push(...parseApprovalLogs(logs, owner))
      covered += to - from + 1
    } catch {
      break
    }
    if (from === 0) break
  }
  return { list, blocks: covered }
}

export interface ApprovalRow {
  chainId: number
  kind: 'erc20' | 'nft'
  token: `0x${string}`
  spender: `0x${string}`
  symbol?: string
  name?: string
  decimals?: number
  /** ERC-20: the allowance now, in base units */
  allowance?: bigint
  /** "unlimited", "12.5 USDC", "all tokens in the collection" */
  amount: string
  unlimited: boolean
  /** a well-known protocol, when the spender is one */
  label?: string
}

/** "unlimited" at or above 2^128 or above 10^12 whole tokens, else the amount in token units. */
export function allowanceText(allowance: bigint, decimals?: number, symbol?: string): { amount: string; unlimited: boolean } {
  if (allowance >= 2n ** 128n || (decimals !== undefined && allowance > APPROVAL_CAP_TOKENS * 10n ** BigInt(decimals))) return { amount: 'unlimited', unlimited: true }
  if (decimals === undefined) return { amount: `${allowance} (base units)`, unlimited: false }
  const ui = formatUnits(allowance, decimals).replace(/(\.\d{0,6})\d*$/, '$1').replace(/\.$/, '')
  return { amount: `${ui} ${symbol || ''}`.trim(), unlimited: false }
}

const NFT_ABI = parseAbi(['function isApprovedForAll(address owner, address operator) view returns (bool)', 'function name() view returns (string)'])

/** Live values of the candidates (one multicall): what is still granted, with the token's symbol and decimals. */
export async function readApprovals(chainId: number, owner: `0x${string}`, cands: ApprovalCandidate[]): Promise<ApprovalRow[]> {
  if (!cands.length) return []
  const c = client(chainId)
  const erc = cands.filter((x) => x.kind === 'erc20')
  const nft = cands.filter((x) => x.kind === 'nft')
  const ercTokens = [...new Set(erc.map((x) => x.token))]
  const nftTokens = [...new Set(nft.map((x) => x.token))]
  const contracts: any[] = [
    ...erc.map((x) => ({ address: x.token, abi: erc20Abi, functionName: 'allowance', args: [owner, x.spender] })),
    ...nft.map((x) => ({ address: x.token, abi: NFT_ABI, functionName: 'isApprovedForAll', args: [owner, x.spender] })),
    ...ercTokens.flatMap((t) => [
      { address: t, abi: erc20Abi, functionName: 'symbol' },
      { address: t, abi: erc20Abi, functionName: 'decimals' }
    ]),
    ...nftTokens.map((t) => ({ address: t, abi: NFT_ABI, functionName: 'name' }))
  ]
  const res: { status: string; result?: unknown }[] = []
  for (let i = 0; i < contracts.length; i += 300) {
    const part = contracts.slice(i, i + 300)
    const one = () => Promise.all(part.map((x) => c.readContract(x).then((result) => ({ status: 'success', result }), () => ({ status: 'failure' }))))
    // viem reports a failed aggregate call (no Multicall3 on the chain) as every call failing: read one by one then
    const got = await c.multicall({ contracts: part, allowFailure: true, multicallAddress: MULTICALL3 }).catch(() => null)
    res.push(...(got && got.some((r) => r.status === 'success') ? got : await one()))
  }
  const val = (i: number) => (res[i]?.status === 'success' ? res[i].result : undefined)
  let i = erc.length + nft.length
  const ercMeta = new Map<string, { symbol?: string; decimals?: number }>()
  for (const t of ercTokens) {
    const sym = val(i++)
    const d = Number(val(i++))
    ercMeta.set(t, { symbol: cleanText(sym, 16) || undefined, decimals: Number.isInteger(d) && d >= 0 && d <= 36 ? d : undefined })
  }
  const nftName = new Map<string, string | undefined>()
  for (const t of nftTokens) nftName.set(t, cleanText(val(i++), 40) || undefined)
  const rows: ApprovalRow[] = []
  erc.forEach((x, j) => {
    const a = val(j)
    if (typeof a !== 'bigint' || a === 0n) return
    const m = ercMeta.get(x.token) || {}
    rows.push({ chainId, kind: 'erc20', token: x.token, spender: x.spender, symbol: m.symbol, decimals: m.decimals, allowance: a, ...allowanceText(a, m.decimals, m.symbol), label: spenderLabel(chainId, x.spender) })
  })
  nft.forEach((x, j) => {
    if (val(erc.length + j) !== true) return
    rows.push({ chainId, kind: 'nft', token: x.token, spender: x.spender, name: nftName.get(x.token), amount: 'all tokens in the collection', unlimited: true, label: spenderLabel(chainId, x.spender) })
  })
  // the riskiest first: unlimited rights to unknown contracts
  return rows.sort((a, b) => Number(b.unlimited) - Number(a.unlimited) || Number(!!a.label) - Number(!!b.label))
}

export interface ApprovalScan {
  rows: ApprovalRow[]
  /** where the candidates came from, in words for the screen */
  source: string
  /** the search could miss rights: only recent blocks or only known protocols were checked */
  partial: boolean
}

/**
 * All live approvals of `owner` on `chainId`. `tokens` are the wallet's tokens on that chain (from the balance list):
 * they are also checked against the well-known protocols, which finds the usual rights even when no log source answers.
 */
export async function scanApprovals(chainId: number, owner: `0x${string}`, tokens: string[] = []): Promise<ApprovalScan> {
  const chain = evmChain(chainId)
  if (!chain) throw new Error('Unknown network ' + chainId)
  const c = client(chainId)
  let cands: ApprovalCandidate[] = []
  let source = ''
  let partial = false
  const logs = LOGS_OK.has(chainId) ? await blockscoutLogs(chainId, owner).catch(() => null) : null
  if (logs) {
    cands = logs.list
    source = 'Blockscout event log'
    partial = !logs.full
  } else {
    const r = await rpcLogs(c, owner).catch(() => ({ list: [] as ApprovalCandidate[], blocks: 0 }))
    cands = r.list
    partial = true
    source = r.blocks ? `last ${r.blocks.toLocaleString('en-US')} blocks and known protocols` : 'known protocols (event log unavailable)'
  }
  // the wallet's tokens × well-known spenders: cheap, and it catches the common rights a log source missed
  const tokenSet = [...new Set([...tokens, ...chain.tokens.map((t) => t.address)].map((t) => t.toLowerCase()))].filter((t) => /^0x[0-9a-f]{40}$/.test(t)).slice(0, 30) as `0x${string}`[]
  const seen = new Set(cands.map((x) => `${x.kind}|${x.token}|${x.spender}`))
  for (const t of tokenSet) for (const s of knownSpenders(chainId)) if (!seen.has(`erc20|${t}|${s}`)) cands.push({ kind: 'erc20', token: t, spender: s })
  return { rows: await readApprovals(chainId, owner, cands), source, partial }
}

/** The transaction that revokes one right: approve(spender, 0) or setApprovalForAll(operator, false). */
export function revokeTx(owner: `0x${string}`, row: Pick<ApprovalRow, 'chainId' | 'kind' | 'token' | 'spender'>): EvmTx {
  const pad = (a: string) => a.toLowerCase().replace(/^0x/, '').padStart(64, '0')
  const data = ((row.kind === 'erc20' ? '0x095ea7b3' : '0xa22cb465') + pad(row.spender) + pad('0')) as Hex
  return { chainId: row.chainId, from: owner, to: row.token, value: 0n, data }
}
