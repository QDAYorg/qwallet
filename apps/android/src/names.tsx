// Send by name on Android: a .eth / .sol / .ton name in the recipient field is resolved, its address shown under
// the field and checked like a typed one; the preview carries both the name and the address.
import { useEffect, useState } from 'react'
import { View } from 'react-native'
import { jsonRpc, nameKind, nameMismatch, resolveName, type ResolvedName } from '@qwallet/core'
import { C, Icon, T } from './ui'
import { prepareSend, type Asset, type Preview, type Store } from './wallet'

const opts = (s: Store) => ({ solRpc: jsonRpc(s.settings.solMainRpc || 'https://solana-rpc.publicnode.com'), testnet: !s.settings.mainnet })

async function resolveFor(s: Store, chain: string, input: string): Promise<ResolvedName> {
  const wrong = nameMismatch(input, chain)
  if (wrong) throw new Error(wrong)
  return resolveName(input, opts(s))
}

export interface NameState {
  busy: boolean
  r?: ResolvedName
  error?: string
}
/** Resolves a name typed into the recipient field (after a short pause); plain addresses pass through. */
export function useRecipientName(s: Store, chain: string | undefined, input: string): NameState {
  const [st, setSt] = useState<NameState>({ busy: false })
  useEffect(() => {
    const v = input.trim()
    if (!chain || !nameKind(v)) return setSt({ busy: false })
    setSt({ busy: true })
    let live = true
    const t = setTimeout(
      () =>
        resolveFor(s, chain, v).then(
          (r) => live && setSt({ busy: false, r }),
          (e) => live && setSt({ busy: false, error: String(e?.message || e) })
        ),
      350
    )
    return () => ((live = false), clearTimeout(t))
  }, [chain, input])
  return st
}

/** Under the field: the address the name points to, or why it did not resolve. */
export function NameLine({ n }: { n: NameState }) {
  if (!n.busy && !n.r && !n.error) return null
  const color = n.error ? C.neg : C.text2
  return (
    <View style={[{ flexDirection: 'row', gap: 9, alignItems: 'flex-start' }, n.error ? { backgroundColor: C.negBg, padding: 12, borderRadius: 14 } : null]}>
      <View style={{ marginTop: 1 }}>
        <Icon name={n.error ? 'alert' : n.busy ? 'refresh' : 'check'} size={17} color={n.error ? C.neg : n.busy ? C.text3 : C.text} />
      </View>
      <T style={{ color, fontSize: 13.5, lineHeight: 19, flex: 1 }}>
        {n.busy ? 'Looking up the name…' : n.error ? n.error : `${n.r!.name}: `}
        {n.r ? <T style={{ color: C.text, fontSize: 13.5 }}>{n.r.address}</T> : null}
        {n.r ? <T style={{ color: C.text3, fontSize: 13 }}>{` · ${n.r.via}`}</T> : null}
      </T>
    </View>
  )
}

/** prepareSend that also takes a name: the name is resolved again here (cached for a minute), never taken from the screen. */
export async function prepareSendNamed(s: Store, a: Asset, amount: string, to: string, max = false): Promise<Preview> {
  const input = to.trim()
  if (!nameKind(input)) return prepareSend(s, a, amount, input, max)
  const r = await resolveFor(s, a.chain, input)
  const p = await prepareSend(s, a, amount, r.address, max)
  // the same object is kept for confirm(): the name goes into both
  if (p.to) p.to.name = r.name
  p.flags.push({ level: 'info', message: `The name ${r.name} (${r.via}) points to ${r.address}` })
  if (r.note) p.flags.push({ level: 'info', message: r.note })
  return p
}
