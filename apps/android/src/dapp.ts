// Requests from websites in the app's browser. The page's provider (the extension's inpage script) sends
// { chain, method, params }; this answers them the way the extension's background does: connect, sign
// messages and typed data, and transactions after a simulation-based preview. Every signature reads the
// key with a fingerprint. Websites only see the active wallet's public addresses, and a request is signed by
// the wallet it was made for (SiteWallet), whatever wallet is active when the person confirms.
import {
  analyzeEvm,
  analyzeSolana,
  analyzeTypedData,
  b58,
  b64Capped,
  calldataCapped,
  chainsFor,
  client,
  confirmSol,
  decodeMessage,
  solMessageIsTransaction,
  SOL_MESSAGE_IS_TX,
  evmChain,
  evmSignRequest,
  evmTypedRequest,
  evmUi,
  formatUnits,
  idnFlag,
  labelEvm,
  labelSolana,
  messageText,
  parseChainId,
  parseTransaction,
  programName,
  REQUEST_LIMITS,
  sendSolKnown,
  serializeTransaction,
  signAndSendEvm,
  signEvmMessage,
  signEvmTypedData,
  siteLevel,
  siteOf,
  solFactsOfMessage,
  solSign,
  toB64,
  typedDataFlags,
  typedText,
  waitEvm,
  watchSolSigned,
  EvmSendUnknownError,
  type EvmTx,
  type Keys
} from '@qwallet/core'
import { accountsPermission, SITE_READ_METHODS, SITE_SIGN_METHODS, siteReadFailure, siteRefusal } from '@qwallet/core'
import { phishGate, phishing } from './phishing'
import { activeRow, checkTo, customRpc, evmChanges, journal, journalSet, load, movedAssets, peek, solChanges, solExplorer, solRpc, swapTitle, update, withKeys, type Change, type JournalEntry, type Level, type Store } from './wallet'

/** What the user is asked to approve, shown by the browser screen. */
export interface SiteRequest {
  kind: 'connect' | 'message' | 'tx' | 'network'
  title: string
  origin: string
  network: string
  chain: 'solana' | 'evm'
  chainId?: number
  changes: Change[]
  fee?: string
  to?: string
  /** the whole message or typed data (the size is capped when the request arrives) */
  message?: string
  /** what the signature or transaction allows, in words: spender, amount, deadline, order items */
  details?: { label: string; value: string }[]
  /** host of a node the user set by hand that the preview comes from */
  rpc?: string
  /** the wallet the request is for (its name and the address the site has): its key signs */
  wallet?: { name: string; address: string }
  flags: { level: Level; message: string; code?: string }[]
  /** 'danger': a red flag the person may override, «Confirm anyway» and the fingerprint (core/siteRisk.ts); 'block': nobody can */
  level: Level | 'danger'
}
/** The person's answer: true = «Confirm» («Confirm anyway» for a «danger» one), false = «Reject». */
export type Answer = boolean
/** Shows the request; resolves with the person's answer. */
export type Approve = (r: SiteRequest) => Promise<Answer>
/** Pushes a provider event (accountsChanged, chainChanged) into the page. */
export type Emit = (event: string, data: unknown) => void

const rpcError = (code: number, message: string) => Object.assign(new Error(message), { code })
const rejected = () => rpcError(4001, 'Request rejected')
/**
 * A hard block never goes ahead, whatever the answer; anything else, a «danger» one too, with «Confirm». A
 * signature then asks for the fingerprint as always: for a «danger» request, with its red flags on the sheet, that
 * fingerprint is the confirmation.
 */
export const agreed = (r: Pick<SiteRequest, 'level'>, a: Answer) => r.level !== 'block' && a === true
const solChain = (s: Store) => (s.settings.mainnet ? 'solana:mainnet' : 'solana:devnet')
/** The EVM chain websites talk to: the chosen one if it is switched on, else the first of the mode. */
export function currentEvmChain(s: Store) {
  const list = chainsFor(s.settings.mainnet)
  return list.find((c) => c.id === s.settings.evmChainId) || list[0]
}
/** reads go to the wallet's node, connected or not; a failure keeps the node's code and revert data, never its URL */
const READ = SITE_READ_METHODS
const readOn = (chainId: number, method: string, params: any) => client(chainId).request({ method: method as any, params }).catch((e) => Promise.reject(siteReadFailure(e)))

/** The host of a node the user set by hand, shown with the preview it built. */
function withRpc(s: Store, r: SiteRequest): SiteRequest {
  const host = customRpc(s.settings, r.chain, r.chainId)
  if (!host) return r
  return { ...r, rpc: host, flags: [...r.flags, { level: 'info', message: `This preview comes from the node ${host}, which was added by hand in settings. If you did not add it, reject` }] }
}

/** What the history keeps about a site's transaction: the site, what the transaction was and every coin it moved. */
function siteEntry(origin: string, changes: Change[], label?: { text: string; protocol: string }): Pick<JournalEntry, 'kind' | 'origin' | 'siteName' | 'label' | 'protocol' | 'changes' | 'title'> {
  return { kind: 'dapp', origin, siteName: siteOf(origin).name, label: label?.text, protocol: label?.protocol, changes: changes.map((c) => ({ symbol: c.symbol, amount: c.amount, icon: c.icon })), title: swapTitle(changes) || 'Site request' }
}

/* ---------------- the wallet a request is for ---------------- */
/**
 * The wallet a website request is for: the active one when the request came, whose address the site has. The sheet
 * names it and its own key signs, whatever wallet is active when the person confirms; if it is gone or no longer
 * holds that address by then, the request is refused before the fingerprint.
 */
interface SiteWallet {
  index: number
  name: string
  sol: string
  evm: string
}
type SiteChain = 'solana' | 'evm'
function siteWallet(s: Store): SiteWallet {
  const row = activeRow(s)
  return row ? { index: row.index, name: row.name, sol: row.sol, evm: row.evm } : { index: s.active ?? 0, name: 'Wallet 1', sol: s.sol || '', evm: s.evm || '' }
}
const addressOf = (w: { sol?: string; evm?: string }, chain: SiteChain) => (chain === 'solana' ? w.sol : w.evm) || ''
const sameAddress = (a: string, b: string) => !!a && !!b && (a.startsWith('0x') ? a.toLowerCase() === b.toLowerCase() : a === b)
const walletGone = (w: SiteWallet) => rpcError(4100, `The wallet "${w.name}" this request was for is gone or has a different address. Request cancelled: try again on the site`)
/** Before the fingerprint: the wallet is still in the list and still holds the address the site was given. */
async function checkSiteWallet(w: SiteWallet, chain: SiteChain) {
  const row = (await load()).accounts?.find((a) => a.index === w.index)
  if (!row || !sameAddress(addressOf(row, chain), addressOf(w, chain))) throw walletGone(w)
}
/** Connecting: the site will talk to the active wallet, so the one the sheet named must still be the active one. */
async function checkStillActive(w: SiteWallet, chain: SiteChain) {
  await checkSiteWallet(w, chain)
  if (((await load()).active ?? 0) !== w.index) throw rpcError(4100, `You switched away from the wallet "${w.name}" while the site was waiting. Connection cancelled: try again on the site`)
}
/** The fingerprint, then `fn` with that wallet's own keys (never the active wallet's), checked against its address. */
async function withSiteKeys<T>(w: SiteWallet, chain: SiteChain, prompt: string, fn: (k: Keys) => Promise<T>): Promise<T> {
  await checkSiteWallet(w, chain)
  return withKeys(
    prompt,
    async (k) => {
      if (!sameAddress(chain === 'solana' ? k.sol.address : k.evm.address, addressOf(w, chain))) throw walletGone(w)
      return fn(k)
    },
    w.index
  )
}

export async function disconnectSite(origin: string) {
  await update((x) => {
    if (x.sites) delete x.sites[origin]
  })
}

export async function dappRequest(origin: string, chain: 'solana' | 'evm', method: string, params: any, approve: Approve, emit: Emit): Promise<unknown> {
  // the hot path: chain id, accounts and plain reads come many times a second from busy dApps (PancakeSwap):
  // they answer from the state in memory instead of reading the whole store from disk each time
  if (chain === 'evm' && (READ.has(method) || method === 'eth_chainId' || method === 'net_version' || method === 'eth_accounts')) {
    const s0 = await peek()
    const c0 = currentEvmChain(s0)
    if (method === 'eth_chainId') return '0x' + c0.id.toString(16)
    if (method === 'net_version') return String(c0.id)
    if (method === 'eth_accounts') return s0.sites?.[origin]?.evm && !phishing.check(origin).listed && !siteRefusal(activeRow(s0), 'evm') ? [s0.evm] : []
    return readOn(c0.id, method, params)
  }
  // a site on the phishing list gets no connection and no signature (the lookup is in memory)
  await phishGate(origin, chain, method, approve)
  const s = await load()
  // a watched wallet, or a key of the other family, is never connected or asked to sign
  const refusal = siteRefusal(activeRow(s), chain)
  if (refusal && (method === 'eth_accounts' || method === 'wallet_getPermissions')) return []
  if (refusal && SITE_SIGN_METHODS.has(method)) throw rpcError(4100, refusal)
  const site = s.sites?.[origin] || { at: 0 }
  const c = currentEvmChain(s)
  const solNet = s.settings.mainnet ? 'Solana' : 'Solana Devnet'
  // the wallet this request is for: the sheet names it, its key signs
  const w = siteWallet(s)

  /**
   * Shows the request for wallet `w` (a site address in other alphabets gets a warning) and waits. «Reject» or a
   * hard block throw 4001; then `check` runs, before any fingerprint.
   */
  const ask = async (ch: SiteChain, r: SiteRequest, check: () => Promise<void> = () => checkSiteWallet(w, ch)) => {
    const idn = idnFlag(origin)
    const req: SiteRequest = { ...r, wallet: { name: w.name, address: addressOf(w, ch) } }
    if (idn) {
      req.flags = [idn, ...req.flags]
      if (req.level === 'ok' || req.level === 'info') req.level = 'warn'
    }
    if (!agreed(req, await approve(req))) throw rejected()
    await check()
  }
  /** A site's request with core's verdict on its flags. */
  const verdict = (flags: SiteRequest['flags']): Pick<SiteRequest, 'level'> => ({ level: siteLevel(flags) })

  /** Connection: once per site and network family; the site then sees the active wallet's address. */
  const connect = async (ch: SiteChain, silent = false) => {
    if (site[ch]) return
    if (silent) throw rpcError(4100, 'Site not connected')
    await ask(
      ch,
      {
        kind: 'connect',
        title: 'Connect site',
        origin,
        network: ch === 'solana' ? solNet : c.name,
        chain: ch,
        chainId: ch === 'evm' ? c.id : undefined,
        changes: [],
        flags: [{ level: 'info', message: `The site will see your ${ch === 'solana' ? 'Solana' : 'EVM'} address and can ask for signatures. You confirm each signature separately` }],
        level: 'ok'
      },
      () => checkStillActive(w, ch)
    )
    await update((x) => void (x.sites = { ...(x.sites || {}), [origin]: { ...(x.sites?.[origin] || { at: 0 }), [ch]: true, at: Date.now() } }))
    site[ch] = true
  }

  if (chain === 'solana') {
    if (method === 'connect') {
      await connect('solana', !!params?.silent)
      return { address: w.sol, publicKey: toB64(b58.decode(w.sol)) }
    }
    if (method === 'disconnect') {
      await update((x) => void (x.sites?.[origin] && delete x.sites[origin].solana))
      return null
    }
    if (!site.solana) throw rpcError(4100, 'Site not connected')
    if (method === 'signMessage') {
      // the whole message is shown (at most 64 KB): what is signed is what the person sees
      const msg = b64Capped(params?.message, REQUEST_LIMITS.message, 'Message')
      // a transaction passed off as a message: its signature would send the transaction (no fee, limit or biometrics)
      if (solMessageIsTransaction(msg, w.sol)) throw rpcError(4100, SOL_MESSAGE_IS_TX)
      await ask('solana', { kind: 'message', title: 'Sign message', origin, network: solNet, chain, changes: [], message: messageText(msg), flags: [{ level: 'info', message: 'Signing a message costs nothing, but it proves the address is yours' }], level: 'ok' })
      return withSiteKeys(w, 'solana', 'Sign message', async (k) => ({ signature: toB64(solSign(msg, k.sol.key)) }))
    }
    if (method === 'signTransaction' || method === 'signAndSendTransaction') {
      if (params?.chain && params.chain !== solChain(s)) throw rpcError(4900, `The wallet is on ${solChain(s)}, the site asks for ${params.chain}`)
      const txBytes = b64Capped(params?.transaction, REQUEST_LIMITS.solTransaction, 'Transaction')
      const { message } = parseTransaction(txBytes)
      const rpc = solRpc(s.settings)
      const an = await analyzeSolana(rpc, w.sol, message)
      // the fee ceiling is in the flags (core solFeeFlags): a warning above a normal fee, a hard block above the abusive one
      const flags: SiteRequest['flags'] = [...an.flags]
      if (an.programs.some((p) => !programName(p))) flags.push({ level: 'info', message: `Programs: ${an.programs.map((p) => programName(p) || p.slice(0, 4) + '…' + p.slice(-4)).join(', ')}` })
      const changes = await solChanges(s.settings, an)
      const label = labelSolana(solFactsOfMessage(message, an))
      await ask('solana', withRpc(s, { kind: 'tx', title: 'Site request', origin, network: solNet, chain, changes, fee: formatUnits(an.fee, 9) + ' SOL', flags, ...verdict(flags) }))
      return withSiteKeys(w, 'solana', 'Confirm site request', async (k) => {
        const { signatures, message: msg } = parseTransaction(txBytes)
        const m = decodeMessage(msg)
        const idx = m.accountKeys.indexOf(k.sol.address)
        if (idx < 0 || idx >= m.numRequiredSignatures) throw rpcError(4100, 'This wallet is not a signer of this transaction')
        const sigs = Array.from({ length: m.numRequiredSignatures }, (_, i) => signatures[i] || new Uint8Array(64))
        sigs[idx] = solSign(msg, k.sol.key)
        const wire = toB64(serializeTransaction(sigs, msg))
        if (method === 'signTransaction') {
          // the site sends it itself: it goes into the history once it lands
          const account = k.account
          const ours = b58.encode(sigs[idx])
          void watchSolSigned(rpc, w.sol, ours, idx === 0).then((r) =>
            r ? journal({ id: Math.random().toString(36).slice(2), t: Date.now(), account, ...siteEntry(origin, changes, label), chain: 'solana', network: solNet, assets: movedAssets(changes), status: r.status, error: r.error, hash: r.id, explorer: solExplorer(s.settings, r.id) }) : undefined
          )
          return { signedTransaction: wire }
        }
        // the site's options.skipPreflight is ignored; a lost answer still gives the signature (confirmSol re-sends)
        const { signature: sig } = await sendSolKnown(rpc, wire, b58.encode(sigs[0]))
        const id = Math.random().toString(36).slice(2)
        await journal({ id, t: Date.now(), account: k.account, ...siteEntry(origin, changes, label), chain: 'solana', network: solNet, assets: movedAssets(changes), status: 'sent', hash: sig, explorer: solExplorer(s.settings, sig) })
        void confirmSol(rpc, wire, sig).then((r) => journalSet(id, { status: r.status, error: r.error }))
        return { signature: sig }
      })
    }
    throw rpcError(4200, 'Method not supported: ' + method)
  }

  // EVM (EIP-1193)
  const hexId = '0x' + c.id.toString(16)
  switch (method) {
    case 'eth_chainId':
      return hexId
    case 'net_version':
      return String(c.id)
    case 'eth_accounts':
      return site.evm ? [s.evm] : []
    case 'eth_requestAccounts':
      await connect('evm')
      return [w.evm]
    case 'wallet_requestPermissions':
      await connect('evm')
      return [accountsPermission(origin, w.evm)]
    case 'wallet_getPermissions':
      return site.evm ? [accountsPermission(origin, s.evm || '')] : []
    case 'wallet_revokePermissions':
      // the site's own «Disconnect» (wagmi sends it): the wallet forgets this site's EVM connection
      await update((x) => void (x.sites?.[origin] && delete x.sites[origin].evm))
      // the page's provider asks eth_accounts again and tells the site the account is gone
      emit('accountsChanged', [])
      return null
    case 'wallet_switchEthereumChain':
    case 'wallet_addEthereumChain': {
      // a network the wallet already has (sites send addEthereumChain before switching): switch to it once the person
      // agrees in the sheet, and only for a connected site; other networks are added in Settings. The id is a 0x-hex
      // string (EIP-3326) or a number; anything else is refused, never guessed
      const want = parseChainId(params?.[0]?.chainId)
      if (want === c.id) return null
      const next = chainsFor(s.settings.mainnet).find((x) => x.id === want)
      if (!next) {
        if (method === 'wallet_addEthereumChain') throw rpcError(4200, 'You can add the network in Settings, under Networks')
        throw rpcError(4902, evmChain(want) ? 'This network is turned off or belongs to the other mode (mainnet or testnet)' : 'Network not supported. You can add it in Settings, under Networks')
      }
      if (!site.evm) throw rpcError(4100, 'Site not connected')
      // no key is used: the network is the wallet's, whichever wallet is active
      await ask('evm', { kind: 'network', title: 'Switch network', origin, network: next.name, chain: 'evm', chainId: next.id, changes: [], details: [{ label: 'Current', value: c.name }, { label: 'New', value: next.name }], flags: [{ level: 'info', message: 'The site\'s next requests will use the new network' }], level: 'ok' }, async () => undefined)
      await update((x) => void (x.settings.evmChainId = want))
      emit('chainChanged', '0x' + want.toString(16))
      return null
    }
    case 'web3_clientVersion':
      return 'QWallet/0.2'
    case 'wallet_getCapabilities':
      return {}
    case 'wallet_watchAsset':
      // the wallet does not add tokens on a site's word (they show up once it holds them, or by address in Settings):
      // the honest answer is "not added"
      return false
  }
  if (READ.has(method)) return readOn(c.id, method, params)
  if (!site.evm) throw rpcError(4100, 'Site not connected')
  if (method === 'personal_sign' || method === 'eth_sign') {
    // the address must be this wallet's, a lone address is not a message, and the whole text (at most 64 KB) is shown
    const { message, text } = evmSignRequest(method, params, w.evm)
    await ask('evm', { kind: 'message', title: 'Sign message', origin, network: c.name, chain: 'evm', chainId: c.id, changes: [], message: text, flags: [{ level: 'info', message: 'Signing a message costs nothing, but it proves the address is yours' }], level: 'ok' })
    return withSiteKeys(w, 'evm', 'Sign message', async (k) => signEvmMessage(k.evm.key, message))
  }
  if (method === 'eth_signTypedData_v4' || method === 'eth_signTypedData_v3') {
    const typed = evmTypedRequest(params, w.evm)
    // permits, Permit2 and marketplace orders in words: spender, amount in token units, deadline
    const ta = await analyzeTypedData(typed, c.id, w.evm as `0x${string}`)
    const flags = (ta.flags.length ? ta.flags : typedDataFlags(typed)) as SiteRequest['flags']
    await ask('evm', withRpc(s, { kind: 'message', title: 'Sign data', origin, network: c.name, chain: 'evm', chainId: c.id, changes: [], message: typedText(typed), details: ta.details, flags, ...verdict(flags) }))
    return withSiteKeys(w, 'evm', 'Sign data', async (k) => signEvmTypedData(k.evm.key, typed))
  }
  if (method === 'eth_sendTransaction') {
    const p = params?.[0] || {}
    if (p.from && String(p.from).toLowerCase() !== w.evm.toLowerCase()) throw rpcError(4100, 'The sender is not this wallet')
    if (p.type === '0x4' || p.authorizationList) throw rpcError(4200, 'Wallet delegation (EIP-7702) is not allowed')
    if (!p.to) throw rpcError(4200, 'Contract creation is not supported')
    let value: bigint
    try {
      value = BigInt(p.value || 0)
    } catch {
      throw rpcError(-32602, 'Invalid transaction amount')
    }
    const tx: EvmTx = { chainId: c.id, from: w.evm as `0x${string}`, to: p.to, value, data: calldataCapped(p.data || p.input) }
    const an = await analyzeEvm(tx)
    // a plain transfer the site asks for gets the same recipient check as the wallet's own Send (lookalikes, poisoners)
    if (!tx.data || tx.data === '0x') {
      const v = await checkTo(s, 'evm', tx.to).catch(() => undefined)
      if (v && v.level !== 'ok' && v.code !== 'new' && v.code !== 'known') an.flags.push({ level: 'warn', code: 'recipient', message: v.message })
    }
    const changes = evmChanges(an)
    const label = labelEvm({ chainId: c.id, to: tx.to, data: tx.data, changes: an.changes, spenders: an.approvals.map((x) => x.spender) })
    const details = an.approvals.map((x) => ({ label: x.kind === 'nft' ? 'NFT approval' : 'Approval', value: `${x.amount} for ${x.spender}${x.expires ? `, expires: ${x.expires}` : ''}` }))
    await ask('evm', withRpc(s, { kind: 'tx', title: 'Site request', origin, network: c.name, chain: 'evm', chainId: c.id, changes, fee: `up to ${evmUi(an.feeWei, 18)} ${c.native}`, to: tx.to, details, flags: an.flags, ...verdict(an.flags) }))
    return withSiteKeys(w, 'evm', 'Confirm site request', async (k) => {
      const id = Math.random().toString(36).slice(2)
      const entry = (hash: string, error?: string) => journal({ id, t: Date.now(), account: k.account, ...siteEntry(origin, changes, label), chain: 'evm', network: c.name, assets: movedAssets(changes, 'evm', c.id), status: 'sent', hash, error, explorer: c.explorer ? `${c.explorer}/tx/${hash}` : undefined })
      let hash: `0x${string}`
      try {
        hash = await signAndSendEvm(k.evm.key, tx, an)
      } catch (e) {
        // the answer was lost: the transaction may land, so it is recorded and watched (a retry would pay twice)
        if (e instanceof EvmSendUnknownError) {
          await entry(e.hash, 'Lost the network response: check the explorer')
          void waitEvm(c.id, e.hash).then((st) => journalSet(id, { status: st, error: undefined }), () => undefined)
        }
        throw e
      }
      await entry(hash)
      void waitEvm(c.id, hash).then((st) => journalSet(id, { status: st }), () => undefined)
      return hash
    })
  }
  throw rpcError(4200, 'Method not supported: ' + method)
}
