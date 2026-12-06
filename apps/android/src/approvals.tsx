// Settings → «Approvals» on Android: the active wallet's ERC-20 allowances and NFT operator approvals per EVM
// network, and «Revoke»: approve(spender, 0) / setApprovalForAll(operator, false) through the usual preview
// (simulation, fee, flags) and the fingerprint.
import { useEffect, useState } from 'react'
import { ActivityIndicator, Pressable, View } from 'react-native'
import { openInApp } from './links'
import { analyzeEvm, evmChain, evmUi, EvmSendUnknownError, revokeTx, scanApprovals, signAndSendEvm, signRefusal, waitEvm, type ApprovalRow, type ApprovalScan } from '@qwallet/core'
import { ChainRow, Dim, firstChain, SubScreen } from './tokens-ui'
import { Btn, C, Groups, Icon, Note, T, TokenIcon, st } from './ui'
import { activeRow, cachedBalances, confirm, customRpc, evmChanges, journal, journalSet, keepPreview, levelOf, withKeys, type JournalEntry, type Preview, type Store } from './wallet'

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`
// a fingerprint prompt the person closed is not an error ("отмен": the cancel message of an Android set to Russian)
const errText = (e: unknown) => {
  const m = String((e as Error)?.message || e)
  return /cancel|отмен|negative button|user_cancel/i.test(m) ? '' : m
}

/** The preview of a revoke, kept for confirm(): the fingerprint signs it. */
async function prepareRevoke(s: Store, row: ApprovalRow): Promise<Preview> {
  const refusal = signRefusal(activeRow(s), 'evm') // a watched wallet, or a Solana-only key
  if (refusal) throw new Error(refusal)
  const c = evmChain(row.chainId)!
  const tx = revokeTx(s.evm as `0x${string}`, row)
  const an = await analyzeEvm(tx)
  const flags: Preview['flags'] = [...an.flags]
  const host = customRpc(s.settings, 'evm', c.id)
  if (host) flags.push({ level: 'info', message: `This preview is built from the reply of node ${host}, which was set by hand in settings. If you did not add it, cancel` })
  const id = Math.random().toString(36).slice(2) + Date.now().toString(36)
  const what = row.kind === 'nft' ? row.name || short(row.token) : row.symbol || short(row.token)
  const title = `Revoke ${what} for ${row.label || short(row.spender)}`
  const preview: Preview = { id, kind: 'send', title: 'Revoke approval', network: c.name, changes: evmChanges(an), fee: `up to ${evmUi(an.feeWei, 18)} ${c.native}`, flags, level: levelOf(flags), rpc: host, expiresAt: Date.now() + 90_000 }
  keepPreview(preview, () =>
    withKeys('Revoke approval', async (k) => {
      const entry = (hash: string, error?: string): JournalEntry => ({ id, t: Date.now(), account: k.account, kind: 'send', chain: 'evm', assets: [{ symbol: row.symbol || what, chain: 'evm', chainId: c.id }], network: c.name, title, status: 'sent', hash, error, explorer: c.explorer ? `${c.explorer}/tx/${hash}` : undefined })
      let hash: `0x${string}`
      try {
        hash = await signAndSendEvm(k.evm.key, tx, an)
      } catch (e) {
        // the answer was lost: the transaction may land, so it is recorded and watched
        if (e instanceof EvmSendUnknownError) {
          await journal(entry(e.hash, 'The network reply was lost: check the explorer'))
          void waitEvm(c.id, e.hash).then((x) => journalSet(id, { status: x, error: undefined }), () => undefined)
        }
        throw e
      }
      const e = entry(hash)
      await journal(e)
      void waitEvm(c.id, hash).then((x) => journalSet(id, { status: x }), () => undefined)
      return e
    })
  )
  return preview
}

function RevokeConfirm({ row, p, done }: { row: ApprovalRow; p: Preview; done: (sent: boolean) => void }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [sent, setSent] = useState<JournalEntry | null>(null)
  const blocked = p.level === 'block'
  const go = async () => {
    setBusy(true)
    setError('')
    try {
      setSent(await confirm(p.id))
    } catch (e) {
      setError(errText(e))
    } finally {
      setBusy(false)
    }
  }
  if (sent)
    return (
      <View style={{ gap: 14, paddingTop: 30, alignItems: 'center' }}>
        <View style={{ width: 64, height: 64, borderRadius: 32, backgroundColor: 'rgba(19,138,74,0.1)', alignItems: 'center', justifyContent: 'center' }}>
          <Icon name="check" size={30} color={C.text} weight="bold" />
        </View>
        <T w="s" style={{ fontSize: 22 }}>
          Revoke sent
        </T>
        <T style={{ color: C.text2, textAlign: 'center' }}>The network will confirm it in a few seconds. You can see the status in your history.</T>
        {sent.explorer ? <Btn small icon="external" title="Open in explorer" onPress={() => openInApp(sent.explorer)} /> : null}
        <Btn title="Done" onPress={() => done(true)} />
      </View>
    )
  const kv = (k: string, v: string) => (
    <View style={{ flexDirection: 'row', gap: 12 }}>
      <Dim style={{ fontSize: 14 }}>{k}</Dim>
      <T style={{ flex: 1, fontSize: 14.5, textAlign: 'right' }}>{v}</T>
    </View>
  )
  return (
    <SubScreen title={blocked ? 'Action blocked' : 'Revoke approval'} back={() => done(false)}>
      <View style={[st.well, { paddingVertical: 15, gap: 12 }]}>
        {kv('Network', p.network)}
        {kv(row.kind === 'nft' ? 'Collection' : 'Token', row.kind === 'nft' ? row.name || short(row.token) : row.symbol || short(row.token))}
        <View style={{ flexDirection: 'row', gap: 12 }}>
          <Dim style={{ fontSize: 14 }}>Spender</Dim>
          <View style={{ flex: 1, gap: 2, alignItems: 'flex-end' }}>
            {row.label ? <T w="s">{row.label}</T> : null}
            <Groups a={row.spender} right />
          </View>
        </View>
        {kv('Current', row.kind === 'nft' ? 'all tokens in the collection' : row.amount)}
        {p.fee ? kv('Fee', p.fee) : null}
        {p.rpc ? kv('Node (RPC)', p.rpc) : null}
      </View>
      {p.flags.map((f, i) => (
        <Note key={i} level={f.level} text={f.message} />
      ))}
      {error ? <Note level="block" text={error} /> : null}
      <View style={{ flexDirection: 'row', gap: 10 }}>
        <View style={{ flex: 1 }}>
          <Btn title={blocked ? 'Close' : 'Cancel'} onPress={() => done(false)} />
        </View>
        {!blocked ? (
          <View style={{ flex: 1.4 }}>
            <Btn primary icon="finger" title={busy ? 'Signing…' : 'Revoke'} disabled={busy} onPress={go} />
          </View>
        ) : null}
      </View>
    </SubScreen>
  )
}

/** Settings → «Approvals». */
export function ApprovalsScreen({ s, back }: { s: Store; back: () => void }) {
  const [chainId, setChainId] = useState(firstChain(s))
  const [scan, setScan] = useState<ApprovalScan | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [revoking, setRevoking] = useState<{ row: ApprovalRow; p: Preview } | null>(null)
  const [preparing, setPreparing] = useState('')
  const load = async () => {
    setBusy(true)
    setError('')
    setScan(null)
    try {
      const tokens = ((await cachedBalances(s)) || []).filter((a) => a.chain === 'evm' && a.chainId === chainId && a.id.startsWith('0x')).map((a) => a.id)
      setScan(await scanApprovals(chainId, s.evm as `0x${string}`, tokens))
    } catch (e) {
      setError(errText(e))
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => void load(), [chainId])
  if (revoking) return <RevokeConfirm row={revoking.row} p={revoking.p} done={(sent) => (setRevoking(null), sent && void load())} />
  const revoke = async (row: ApprovalRow) => {
    setPreparing(row.token + row.spender)
    setError('')
    try {
      setRevoking({ row, p: await prepareRevoke(s, row) })
    } catch (e) {
      setError(errText(e))
    } finally {
      setPreparing('')
    }
  }
  return (
    <SubScreen title="Approvals" back={back}>
      <T style={{ color: C.text2, fontSize: 14.5, lineHeight: 21 }}>Contracts this wallet has allowed to spend its tokens. An unknown contract with an unlimited approval is the most common way wallets get drained: revoke what you don't use.</T>
      <ChainRow s={s} value={chainId} onChange={setChainId} />
      {busy ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 6 }}>
          <ActivityIndicator size="small" color={C.text2} />
          <Dim>Looking for approvals…</Dim>
        </View>
      ) : null}
      {error ? <Note level="block" text={error} /> : null}
      {scan && !scan.rows.length ? <Dim style={{ paddingVertical: 10 }}>No active approvals found.</Dim> : null}
      {scan?.rows.length ? (
        <View>
          {scan.rows.map((r, i) => (
            <View key={r.kind + r.token + r.spender} style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 14, paddingVertical: 12, borderTopWidth: i ? 1 : 0, borderColor: C.line }}>
              <TokenIcon symbol={r.symbol || r.name || '?'} chain="evm" chainId={r.chainId} size={34} />
              <View style={{ flex: 1, gap: 2 }}>
                <T w="s" numberOfLines={1}>
                  {r.kind === 'nft' ? r.name || short(r.token) : r.symbol || short(r.token)}
                </T>
                <T style={{ fontSize: 13, color: r.label ? C.text2 : C.warn }} numberOfLines={1}>
                  {r.label || 'Unknown contract'} · {short(r.spender)}
                </T>
                <T style={{ fontSize: 13, color: r.unlimited && !r.label ? C.neg : C.text3 }}>{r.kind === 'nft' ? 'All tokens in the collection' : r.unlimited ? 'Unlimited' : r.amount}</T>
              </View>
              <Btn small title={preparing === r.token + r.spender ? 'Preparing…' : 'Revoke'} disabled={!!preparing} onPress={() => void revoke(r)} />
            </View>
          ))}
        </View>
      ) : null}
      {scan ? (
        <Dim style={{ fontSize: 12 }}>
          Source: {scan.source}.{scan.partial ? ' The search is incomplete: old approvals to unknown contracts may be missing.' : ''}
        </Dim>
      ) : null}
      {scan && !busy ? (
        <Pressable onPress={() => void load()} style={{ flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start' }}>
          <Icon name="refresh" size={15} color={C.text2} />
          <T w="m" style={{ color: C.text2, fontSize: 13.5 }}>
            Refresh
          </T>
        </Pressable>
      ) : null}
    </SubScreen>
  )
}
