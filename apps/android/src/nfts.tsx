// Android NFT gallery, view only, on the same core as the extension (core/src/nft.ts). The Home row reads only a
// stored count; the list and the pictures load when the gallery opens. Pictures edge to edge in three columns, small
// WebP thumbnails through the image proxy, rendered lazily by the list; spam behind «Hidden».
import AsyncStorage from '@react-native-async-storage/async-storage'
import * as Clipboard from 'expo-clipboard'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { FlatList, Image, Pressable, RefreshControl, ScrollView, View, useWindowDimensions } from 'react-native'
import { openInApp } from './links'
import { chainsFor } from '@qwallet/core/evm/chains'
import { loadNfts, nftCopies, nftCount, nftImage, nftImageDirect, nftNotes, resolveNftMeta, type Nft, type NftGallery } from '@qwallet/core/nft'
import { DEMO, DEMO_NFTS } from './demo'
import { Dim, Muted, short, useBack } from './parts'
import { Btn, C, Icon, Note, PAD, T, Toggle, chainLogo, logo, sc, st } from './ui'
import type { Store } from './wallet'

const KIND: Record<Nft['kind'], string> = { 'ERC-721': 'ERC-721', 'ERC-1155': 'ERC-1155', Solana: 'Metaplex', cNFT: 'Compressed (cNFT)', Core: 'Metaplex Core' }
const GAP = 2
const shortId = (id: string) => (id.length > 14 ? `${id.slice(0, 6)}…${id.slice(-4)}` : id)
const mainnetOf = (s: Store) => s.settings.mainnet || DEMO
/** Where the last gallery of this wallet and mode is kept; `:n` holds how many are visible, for the Home row. */
const cacheKey = (s: Store) => `nfts:${s.active ?? 0}:${mainnetOf(s) ? 'main' : 'test'}`

/** What is kept between visits: Android cannot read a stored value over ~2 MB, and inline SVG is not shown here. */
const slim = (g: NftGallery): NftGallery => ({ ...g, items: g.items.slice(0, 600).map((n) => (n.image?.startsWith('data:') && n.image.length > 4096 ? { ...n, image: undefined } : n)) })

/** The way in from Home: one row under the coins. */
export function NftEntry({ s, open }: { s: Store; open: () => void }) {
  const key = cacheKey(s) + ':n'
  const [n, setN] = useState<number | null>(null)
  useEffect(() => {
    if (DEMO) return setN(DEMO_NFTS.length)
    void AsyncStorage.getItem(key).then((v) => setN(v ? Number(v) : null), () => undefined)
  }, [key])
  if (!s.sol && !s.evm) return null
  return (
    <Pressable onPress={open} style={({ pressed }) => [{ flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 11 }, pressed && { opacity: 0.7 }]}>
      <View style={{ width: sc(40), height: sc(40), borderRadius: sc(13), backgroundColor: C.raise2, alignItems: 'center', justifyContent: 'center' }}>
        <Icon name="images" size={19} color={C.text2} />
      </View>
      <View style={{ flex: 1 }}>
        <T w="s" style={{ fontSize: 15.5 }}>
          NFT
        </T>
        <Dim>{n ? `In gallery: ${n}` : 'Solana and EVM gallery'}</Dim>
      </View>
      <Icon name="next" size={14} color={C.text3} weight="bold" />
    </Pressable>
  )
}

export function NftScreen({ s, back }: { s: Store; back: () => void }) {
  const [g, setG] = useState<NftGallery | null>(null)
  const [busy, setBusy] = useState(false)
  const [pulling, setPulling] = useState(false)
  const [showSpam, setShowSpam] = useState(false)
  const [net, setNet] = useState('all')
  const [open, setOpen] = useState<Nft | null>(null)
  const [meta, setMeta] = useState<Record<string, Partial<Nft>>>({})
  const fromCache = useRef(false)
  const { width } = useWindowDimensions()
  // not rounded down: a whole-dp tile left a strip on the right edge only; layout snaps to pixels itself
  const tile = (width - GAP * 2) / 3
  useBack(open ? undefined : back)
  const key = cacheKey(s)
  const load = (fresh = false) => {
    if (DEMO) return setPulling(false), setG({ items: DEMO_NFTS, sources: [], at: Date.now() })
    setBusy(true)
    const mainnet = mainnetOf(s)
    loadNfts({
      sol: s.settings.hiddenFamilies.includes('solana') ? undefined : s.sol,
      evm: s.evm,
      mainnet,
      chains: chainsFor(mainnet),
      solRpc: s.settings.solMainRpc,
      fresh,
      // networks fill in as they answer, unless the last gallery is already on screen
      onPart: (p) => !fromCache.current && setG(p)
    })
      .then((r) => {
        setG(r)
        void AsyncStorage.multiSet([
          [key, JSON.stringify(slim(r))],
          [key + ':n', String(r.items.filter((x) => !x.spam).length)]
        ]).catch(() => undefined)
      })
      .catch(() => undefined)
      .finally(() => (setBusy(false), setPulling(false)))
  }
  useEffect(() => {
    let live = true
    if (!DEMO)
      void AsyncStorage.getItem(key)
        .then((raw) => {
          const c = raw ? (JSON.parse(raw) as NftGallery) : null
          if (!live || !c?.items) return
          fromCache.current = true
          setG((cur) => cur || c)
        })
        .catch(() => undefined)
    load()
    return () => void (live = false)
  }, [key])
  const all = (g?.items || []).map((n) => (meta[n.key] ? { ...n, ...meta[n.key] } : n))
  const spam = all.filter((n) => n.spam).length
  const visible = all.filter((n) => showSpam || !n.spam)
  const nets = [...new Set(visible.map((n) => n.network))]
  const shown = net === 'all' || !nets.includes(net) ? visible : visible.filter((n) => n.network === net)
  const notes = g ? nftNotes(g.sources) : []
  if (open) return <NftDetail n={meta[open.key] ? { ...open, ...meta[open.key] } : open} back={() => setOpen(null)} />
  const header = nets.length > 1 ? (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 18, paddingHorizontal: PAD, paddingBottom: 12 }}>
      {['all', ...nets].map((k) => {
        const on = net === k || (k === 'all' && !nets.includes(net))
        return (
          <Pressable key={k} onPress={() => setNet(k)} hitSlop={8} style={{ paddingVertical: 6, borderBottomWidth: 1.5, borderColor: on ? C.text : 'transparent' }}>
            <T w="s" style={{ fontSize: 14, color: on ? C.text : C.text3 }}>
              {k === 'all' ? 'All' : k}
            </T>
          </Pressable>
        )
      })}
    </ScrollView>
  ) : null
  const footer = (
    <View style={{ paddingHorizontal: PAD, paddingTop: 14, paddingBottom: 28, gap: 12 }}>
      {g && !shown.length ? (
        <View style={{ alignItems: 'center', gap: 12, paddingVertical: 26 }}>
          <Icon name="images" size={26} color={C.text3} />
          <T style={{ color: C.text2, textAlign: 'center' }}>{busy ? 'Looking for NFTs…' : spam ? 'No visible NFTs, only hidden ones.' : 'No NFTs yet.'}</T>
        </View>
      ) : null}
      {spam > 0 ? (
        <Pressable onPress={() => setShowSpam(!showSpam)} style={({ pressed }) => [{ flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 4 }, pressed && { opacity: 0.7 }]}>
          <View style={{ width: sc(40), height: sc(40), borderRadius: sc(20), backgroundColor: C.raise2, alignItems: 'center', justifyContent: 'center' }}>
            <Icon name="eyeOff" size={17} color={C.text2} />
          </View>
          <View style={{ flex: 1 }}>
            <T w="m" style={{ color: C.text2 }}>
              Hidden: {spam}
            </T>
            <Dim>Look like spam: site ads, "rewards" and amounts in the name</Dim>
          </View>
          <Toggle on={showSpam} onPress={() => setShowSpam(!showSpam)} />
        </Pressable>
      ) : null}
      {notes.map((t) => (
        <Dim key={t} style={{ lineHeight: 18 }}>
          {t}
        </Dim>
      ))}
    </View>
  )
  return (
    <View style={{ flex: 1 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: PAD - 8, height: 56 }}>
        <Pressable onPress={back} hitSlop={10} style={{ width: 40, height: 40, alignItems: 'center', justifyContent: 'center' }}>
          <Icon name="back" size={22} color={C.text2} />
        </Pressable>
        <T w="dot" numberOfLines={1} style={{ flex: 1, fontSize: 23 }}>
          NFT{' '}
          {g && visible.length ? (
            <T w="mono" style={{ fontSize: 14, color: C.text3 }}>
              {visible.length}
            </T>
          ) : null}
        </T>
      </View>
      {!g ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: GAP }}>
          {Array.from({ length: 9 }, (_, i) => (
            <View key={i} style={{ width: tile, height: tile, backgroundColor: C.raise }} />
          ))}
        </View>
      ) : (
        <FlatList
          data={shown}
          key="grid3"
          numColumns={3}
          keyExtractor={(n) => n.key}
          columnWrapperStyle={{ gap: GAP }}
          ItemSeparatorComponent={() => <View style={{ height: GAP }} />}
          ListHeaderComponent={header ?? undefined}
          ListFooterComponent={footer}
          initialNumToRender={12}
          maxToRenderPerBatch={9}
          windowSize={5}
          removeClippedSubviews
          refreshControl={<RefreshControl refreshing={pulling} onRefresh={() => (setPulling(true), load(true))} tintColor={C.text} colors={[C.text]} progressBackgroundColor={C.raise} />}
          renderItem={({ item }) => <Tile n={item} size={tile} onOpen={() => setOpen(item)} onMeta={(m) => setMeta((x) => ({ ...x, [item.key]: m }))} />}
        />
      )}
    </View>
  )
}

/** Proxy first, then the original (6 s: dead IPFS links never answer), then the letter. SVG inline is skipped. */
function usePicture(n: Nft, px: number, full = false) {
  const [stage, setStage] = useState(0)
  const [loaded, setLoaded] = useState(false)
  useEffect(() => (setStage(0), setLoaded(false)), [n.image, n.thumb])
  useEffect(() => {
    if (stage !== 1 || loaded) return
    const t = setTimeout(() => setStage(2), 6000)
    return () => clearTimeout(t)
  }, [stage, loaded])
  // a bundled picture (demo build) has no http address and goes straight to the Image
  const local = !!n.image && !/^(https?|ipfs|ar|data):/i.test(n.image)
  const src = local ? (stage === 0 ? n.image : undefined) : stage === 0 ? nftImage(n, px, { full, svg: false }) : stage === 1 ? nftImageDirect(n) : undefined
  return { src, loaded, onLoad: () => setLoaded(true), onError: () => (setLoaded(false), setStage((x) => x + 1)) }
}

function Letter({ n, big }: { n: Nft; big?: boolean }) {
  return (
    <View style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, alignItems: 'center', justifyContent: 'center', gap: 4, padding: 8 }}>
      {big ? (
        <Icon name="images" size={34} color={C.text3} />
      ) : (
        <T w="s" style={{ fontSize: 20, color: C.text2 }}>
          {(n.collection || n.name).slice(0, 1).toUpperCase()}
        </T>
      )}
      <T numberOfLines={2} style={{ fontSize: big ? 13 : 11, color: C.text3, textAlign: 'center' }}>
        {big ? 'No image' : n.name}
      </T>
    </View>
  )
}

/** One square; the list mounts it near the screen only, so its picture and metadata load then. */
function Tile({ n, size, onOpen, onMeta }: { n: Nft; size: number; onOpen: () => void; onMeta: (m: Partial<Nft>) => void }) {
  const pic = usePicture(n, Math.min(320, Math.round(size * 2)))
  useEffect(() => {
    if (!n.needsMeta || n.image) return
    let live = true
    void resolveNftMeta(n).then((m) => live && Object.keys(m).length && onMeta(m))
    return () => void (live = false)
  }, [n.key, n.needsMeta, !!n.image])
  return (
    <Pressable onPress={onOpen} style={({ pressed }) => [{ width: size, height: size, backgroundColor: C.raise, overflow: 'hidden' }, n.spam && { opacity: 0.5 }, pressed && { opacity: 0.75 }]}>
      {!pic.loaded ? <Letter n={n} /> : null}
      {pic.src ? <Image source={{ uri: pic.src }} onLoad={pic.onLoad} onError={pic.onError} resizeMode="cover" fadeDuration={150} style={{ position: 'absolute', width: size, height: size }} /> : null}
      {n.amount ? (
        <View style={{ position: 'absolute', right: 5, bottom: 5, paddingHorizontal: 6, paddingVertical: 1, borderRadius: 8, backgroundColor: 'rgba(17,18,20,0.78)' }}>
          <T w="s" style={{ fontSize: 11 }}>
            {nftCopies(n.amount)}
          </T>
        </View>
      ) : null}
    </Pressable>
  )
}

function Line({ k, children, onPress }: { k: string; children: ReactNode; onPress?: () => void }) {
  return (
    <Pressable onPress={onPress} disabled={!onPress} style={{ flexDirection: 'row', gap: 12, alignItems: 'center' }}>
      <T w="mono" style={{ fontSize: 12, letterSpacing: 0.6, textTransform: 'uppercase', color: C.text3, flex: 1 }}>{k}</T>
      {children}
    </Pressable>
  )
}

function NftDetail({ n, back }: { n: Nft; back: () => void }) {
  useBack(back)
  const { width } = useWindowDimensions()
  const pic = usePicture(n, 720, true)
  const [copied, setCopied] = useState('')
  const copy = (k: string, v: string) => Clipboard.setStringAsync(v).then(() => (setCopied(k), setTimeout(() => setCopied(''), 1500)))
  const net = logo(chainLogo(n.chain, n.chainId))
  return (
    <View style={{ flex: 1 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: PAD - 8, height: 56 }}>
        <Pressable onPress={back} hitSlop={10} style={{ width: 40, height: 40, alignItems: 'center', justifyContent: 'center' }}>
          <Icon name="back" size={22} color={C.text2} />
        </Pressable>
        <T w="dot" numberOfLines={1} style={{ flex: 1, fontSize: 23 }}>
          {n.collection || 'NFT'}
        </T>
      </View>
      <ScrollView contentContainerStyle={{ paddingBottom: 28, gap: 16 }}>
        <View style={{ width, height: width, backgroundColor: C.well }}>
          {!pic.loaded ? <Letter n={n} big /> : null}
          {pic.src ? <Image source={{ uri: pic.src }} onLoad={pic.onLoad} onError={pic.onError} resizeMode="contain" style={{ position: 'absolute', width, height: width }} /> : null}
        </View>
        <View style={{ paddingHorizontal: PAD, gap: 16 }}>
          <View style={{ gap: 4 }}>
            <T w="dot" style={{ fontSize: 30, lineHeight: 36 }}>
              {n.name}
            </T>
            {n.collection ? <Muted>{n.collection}</Muted> : null}
          </View>
          {n.spam ? <Note level="warn" text="Looks like spam: NFTs like this are sent to lure you to a site. Don't open links from the name or description, and don't sign anything there." /> : null}
          <View style={[st.well, { paddingVertical: 15, gap: 12 }]}>
            <Line k="Network">
              {net ? <Image source={net} style={{ width: 16, height: 16, borderRadius: 8 }} /> : null}
              <T style={{ fontSize: 14.5 }}>{n.network}</T>
            </Line>
            <Line k="Standard">
              <T style={{ fontSize: 14.5 }}>{KIND[n.kind]}</T>
            </Line>
            {n.amount ? (
              <Line k="Copies">
                <T style={{ fontSize: 14.5 }}>{nftCount(n.amount)}</T>
              </Line>
            ) : null}
            {/^0x0{40}$/.test(n.address) ? null : <Line k={n.chain === 'evm' ? 'Contract' : 'Address'} onPress={() => copy('addr', n.address)}>
              <T style={{ fontSize: 14.5 }}>{short(n.address)}</T>
              <Icon name={copied === 'addr' ? 'check' : 'copy'} size={15} color={copied === 'addr' ? C.text : C.text2} />
            </Line>}
            {n.tokenId !== undefined ? (
              <Line k="ID" onPress={() => copy('id', n.tokenId!)}>
                <T style={{ fontSize: 14.5 }}>{shortId(n.tokenId)}</T>
                <Icon name={copied === 'id' ? 'check' : 'copy'} size={15} color={copied === 'id' ? C.text : C.text2} />
              </Line>
            ) : null}
          </View>
          {n.description ? <T style={{ color: C.text2, fontSize: 13.5, lineHeight: 20 }}>{n.description}</T> : null}
          {n.explorer ? <Btn icon="external" title="Open in explorer" onPress={() => openInApp(n.explorer)} /> : null}
        </View>
      </ScrollView>
    </View>
  )
}
