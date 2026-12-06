// Android screens for tokens: «Hidden tokens» at the end of the coin list, Settings → «Custom tokens» (add a token
// by its contract address per network), and the network dropdown both this and «Approvals» use.
import { useEffect, useState, type ReactNode } from 'react'
import { ActivityIndicator, Pressable, View } from 'react-native'
import { chainsFor, evmChain } from '@qwallet/core/evm/chains'
import { addCustomToken, customTokenMap, removeCustomToken, type TokenMap } from './tokens'
import { Btn, C, chainLogo, Dropdown, Icon, Input, logo, Note, T, Toggle, TokenIcon, sc } from './ui'
import type { Store } from './wallet'

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`
export const Dim = ({ children, style }: { children: ReactNode; style?: any }) => <T style={[{ color: C.text3, fontSize: 13 }, style]}>{children}</T>

/** The switch at the end of the coin list: spam tokens stay out of the list and the total until it is on. */
export function HiddenTokensRow({ count, on, toggle }: { count: number; on: boolean; toggle: () => void }) {
  if (!count) return null
  return (
    <Pressable onPress={toggle} style={({ pressed }) => [{ flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 11 }, pressed && { opacity: 0.7 }]}>
      <View style={{ width: sc(40), height: sc(40), borderRadius: sc(20), backgroundColor: C.raise2, alignItems: 'center', justifyContent: 'center' }}>
        <Icon name="eyeOff" size={17} color={C.text2} />
      </View>
      <View style={{ flex: 1 }}>
        <T w="m" style={{ color: C.text2 }}>Hidden tokens: {count}</T>
        <Dim>Look like spam: no price, a site ad in the name</Dim>
      </View>
      <Toggle on={on} onPress={toggle} />
    </Pressable>
  )
}

/** The shared dropdown under the name this file uses. */
export const Pick = Dropdown

/** A sub-screen of Settings: the back row with its title, then the content. */
export function SubScreen({ title, back, children }: { title: string; back: () => void; children: ReactNode }) {
  return (
    <View style={{ gap: 14, paddingTop: 4 }}>
      <Pressable onPress={back} style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        <Icon name="back" size={20} />
        <T w="s" style={{ fontSize: 17 }}>
          {title}
        </T>
      </Pressable>
      {children}
    </View>
  )
}
/** The network row with its dropdown (EVM networks of the current mode). */
export function ChainRow({ s, value, onChange }: { s: Store; value: number; onChange: (id: number) => void }) {
  const chains = chainsFor(s.settings.mainnet)
  return (
    <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 14, paddingVertical: 4, zIndex: 5 }}>
      <View style={{ height: sc(38), justifyContent: 'center' }}>
        <Icon name="network" size={20} color={C.text3} />
      </View>
      <View style={{ flex: 1, height: sc(38), justifyContent: 'center' }}>
        <T w="m">Network</T>
      </View>
      <Pick value={value} options={chains.map((c) => ({ value: c.id, label: c.name, icon: logo(chainLogo('evm', c.id)) }))} onChange={onChange} />
    </View>
  )
}
export const firstChain = (s: Store) => {
  const list = chainsFor(s.settings.mainnet)
  return (list.find((c) => c.id === s.settings.evmChainId) || list[0])?.id ?? 1
}

/** Settings → «Custom tokens»: add a token by its contract address in one network, or remove one. */
export function TokensScreen({ s, back }: { s: Store; back: () => void }) {
  const [chainId, setChainId] = useState(firstChain(s))
  const [map, setMap] = useState<TokenMap>({})
  const [address, setAddress] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [ok, setOk] = useState('')
  useEffect(() => void customTokenMap().then(setMap), [])
  const add = async () => {
    setBusy(true)
    setError('')
    setOk('')
    try {
      const t = await addCustomToken(chainId, address.trim())
      setMap({ ...(await customTokenMap()) })
      setOk(`Added ${t.symbol}${t.name ? ` (${t.name})` : ''}. It will show on the home screen once the wallet holds a balance`)
      setAddress('')
    } catch (e) {
      setError(String((e as Error)?.message || e))
    } finally {
      setBusy(false)
    }
  }
  const list = map[chainId] || []
  return (
    <SubScreen title="Custom tokens" back={back}>
      <T style={{ color: C.text2, fontSize: 14.5, lineHeight: 21 }}>The wallet finds tokens on its own through network explorers. If a token is missing, add it by its contract address: take the address from the project's website, not from a chat.</T>
      <ChainRow s={s} value={chainId} onChange={(v) => (setChainId(v), setError(''), setOk(''))} />
      <Input placeholder="Token address 0x…" value={address} onChangeText={setAddress} />
      <Btn primary title={busy ? 'Checking…' : 'Add token by address'} disabled={busy || !/^0x[0-9a-fA-F]{40}$/.test(address.trim())} onPress={add} />
      {busy ? <ActivityIndicator color={C.text2} /> : null}
      {error ? <Note level="block" text={error} /> : null}
      {ok ? <Note level="ok" text={ok} /> : null}
      {list.length ? (
        <View>
          <Dim style={{ marginBottom: 2 }}>Added on {evmChain(chainId)?.name}</Dim>
          {list.map((t, i) => (
            <View key={t.address} style={{ flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 11, borderTopWidth: i ? 1 : 0, borderColor: C.line }}>
              <TokenIcon symbol={t.symbol} chain="evm" chainId={chainId} size={34} />
              <View style={{ flex: 1 }}>
                <T w="m">{t.symbol}</T>
                <Dim>{short(t.address)}</Dim>
              </View>
              <Pressable hitSlop={10} onPress={() => void removeCustomToken(chainId, t.address).then(customTokenMap).then((m) => setMap({ ...m }))}>
                <Icon name="x" size={18} color={C.text3} />
              </Pressable>
            </View>
          ))}
        </View>
      ) : null}
    </SubScreen>
  )
}
