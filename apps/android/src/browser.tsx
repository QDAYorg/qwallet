// The app's own browser for dApps, with tabs. Every page gets the wallet's provider (the extension's inpage
// script): EIP-1193 + EIP-6963 for EVM (also as window.ethereum) and a Wallet Standard wallet for Solana.
// Requests reach the app through a relay that signs them with a per-tab secret, so frames inside the page
// cannot speak for it; the page's origin comes from the browser itself, never from the request.
// The address bar suggests from well-known dApps and ~1900 DeFi protocols (src/suggest.ts), so finding an app
// needs no search engine.
import AsyncStorage from '@react-native-async-storage/async-storage'
import React, { useEffect, useMemo, useRef, useState, type MutableRefObject, type ReactNode } from 'react'
import { ActivityIndicator, Image, Pressable, ScrollView, TextInput, View } from 'react-native'
import { WebView, type WebViewMessageEvent, type WebViewNavigation } from 'react-native-webview'
import { dappRequest, type Answer, type Approve, type SiteRequest } from './dapp'
import { PhishingWall, usePhishingWall } from './phishing-ui'
import { INPAGE } from './inpage.generated'
import { pageIcon, saveIcon, useSiteIcons } from './site-icons'
import { protocolOf, resolve, suggest } from './suggest'
import { Btn, C, F, Groups, Icon, Note, PAD, T, TokenIcon, Toggle, chainLogo, logo, sc, st } from './ui'
import { activeRow, update, type Fav, type Store } from './wallet'
import { dappOf, siteRefusal } from '@qwallet/core'

export const DEFAULT_FAVS: Fav[] = [
  { name: 'Jupiter', url: 'https://jup.ag', slug: 'jupiter', net: 'Solana' },
  { name: 'Raydium', url: 'https://raydium.io/swap/', slug: 'raydium', net: 'Solana' },
  { name: 'Kamino', url: 'https://app.kamino.finance', slug: 'kamino', net: 'Solana' },
  { name: 'Drift', url: 'https://app.drift.trade', slug: 'drift', net: 'Solana' },
  { name: 'Meteora', url: 'https://app.meteora.ag', slug: 'meteora', net: 'Solana' },
  { name: 'Orca', url: 'https://www.orca.so', slug: 'orca', net: 'Solana' },
  { name: 'Uniswap', url: 'https://app.uniswap.org', slug: 'uniswap', net: 'EVM' },
  { name: 'Aave', url: 'https://app.aave.com', slug: 'aave-v3', net: 'EVM' },
  { name: 'Hyperliquid', url: 'https://app.hyperliquid.xyz', slug: 'hyperliquid', net: 'HyperEVM' },
  { name: 'PancakeSwap', url: 'https://pancakeswap.finance', slug: 'pancakeswap', net: 'BNB' },
  { name: 'Pendle', url: 'https://app.pendle.finance', slug: 'pendle', net: 'EVM' },
  { name: 'Morpho', url: 'https://app.morpho.org', slug: 'morpho', net: 'EVM' }
]
const MAX_TABS = 8
const llamaIcon = (slug: string) => `https://icons.llamao.fi/icons/protocols/${slug}?w=96&h=96`
const hostOf = (u: string) => {
  try {
    return new URL(u).host
  } catch {
    return u
  }
}
const originOf = (u: string) => {
  try {
    return new URL(u).origin
  } catch {
    return ''
  }
}
/** dApps whose wallet list is fixed and has no QWallet; their MetaMask item works with this wallet. */
const PICK_METAMASK = ['pancakeswap.finance', 'venus.io', 'thena.fi', 'biswap.org']
const pickMetaMaskHost = (u: string) => {
  const h = hostOf(u).toLowerCase()
  return PICK_METAMASK.find((d) => h === d || h.endsWith('.' + d))
}
const HINTS = 'qwallet.browser.hintsHidden'
const hintHidden = (host: string) =>
  AsyncStorage.getItem(HINTS)
    .then((v) => (JSON.parse(v || '[]') as string[]).includes(host))
    .catch(() => false)
const hideHint = (host: string) =>
  AsyncStorage.getItem(HINTS)
    .then((v) => AsyncStorage.setItem(HINTS, JSON.stringify([...new Set([...(JSON.parse(v || '[]') as string[]), host])])))
    .catch(() => undefined)
const randomHex = (n: number) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => b.toString(16).padStart(2, '0')).join('')
/** A JS literal for injectJavaScript: JSON plus the two line separators JSON leaves raw. */
const LS = new RegExp(String.fromCharCode(0x2028), 'g')
const PS = new RegExp(String.fromCharCode(0x2029), 'g')
const lit = (v: unknown) => JSON.stringify(v).replace(LS, '\\u2028').replace(PS, '\\u2029')

// react-native-webview's prop types collapse to `never` under React 19.3's types; the component itself works
const WV = WebView as unknown as React.ComponentType<any>

const Dim = ({ children, style, numberOfLines }: { children: ReactNode; style?: any; numberOfLines?: number }) => (
  <T numberOfLines={numberOfLines} style={[{ color: C.text3, fontSize: 13 }, style]}>
    {children}
  </T>
)

/* ---------------- icons ---------------- */
/**
 * A neutral mark for a site: the first letter of its host, or a globe. Nothing is loaded from the site: its icon would
 * be a picture the site chooses, and fetching it would tell the site the wallet is open. The request sheet uses only
 * this one.
 */
export function Favicon({ origin, size = 32 }: { origin: string; size?: number }) {
  const host = hostOf(origin).replace(/^www\./, '')
  const letter = /^[a-z0-9]/i.test(host) && !host.startsWith('xn--') ? host[0].toUpperCase() : ''
  return (
    <View style={{ width: sc(size), height: sc(size), borderRadius: sc(size * 0.3), backgroundColor: C.raise2, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' }}>
      {letter ? (
        <T w="s" style={{ fontSize: Math.round(size * 0.42), color: C.text2 }}>
          {letter}
        </T>
      ) : (
        <Icon name="globe" size={Math.round(size / 2)} />
      )}
    </View>
  )
}
/**
 * A site's logo in the browser's own lists (tabs, start page, suggestions) and in connected sites: DefiLlama's when
 * the protocol is known, else the icon the page drew for itself while it was open here (src/site-icons.ts, nothing is
 * fetched from the site for it), else the neutral mark.
 */
export function SiteIcon({ site, size = 32 }: { site: Fav; size?: number }) {
  useSiteIcons()
  const slug = site.slug || dappOf(site.url)?.slug || protocolOf(site.url)?.slug
  const own = pageIcon(site.url)
  // which pictures failed to load: the logo, then the page's own
  const [bad, setBad] = useState<{ logo?: boolean; own?: string }>({})
  const uri = slug && !bad.logo ? llamaIcon(slug) : own && bad.own !== own ? own : null
  if (!uri) return <Favicon origin={originOf(site.url)} size={size} />
  return (
    <Image
      source={{ uri }}
      onError={() => setBad((b) => (uri === own ? { ...b, own } : { ...b, logo: true }))}
      style={{ width: sc(size), height: sc(size), borderRadius: sc(size * 0.3), backgroundColor: C.raise2 }}
    />
  )
}

function SuggestList({ items, onPick, action = 'open' }: { items: Fav[]; onPick: (f: Fav) => void; action?: 'open' | 'add' }) {
  if (!items.length) return <Dim style={{ paddingVertical: 14 }}>Nothing found. Press Enter to search the web.</Dim>
  return (
    <View>
      {items.map((f, i) => (
        <Pressable key={f.url} onPress={() => onPick(f)} style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 10, borderTopWidth: i ? 1 : 0, borderColor: C.line, opacity: pressed ? 0.7 : 1 })}>
          <SiteIcon site={f} size={34} />
          <View style={{ flex: 1 }}>
            <T w="m" numberOfLines={1}>
              {f.name}
            </T>
            <Dim>{f.url.replace(/^https:\/\/(www\.)?/, '').replace(/\/+$/, '')}</Dim>
          </View>
          {f.net ? <Dim style={{ fontSize: 12 }}>{f.net}</Dim> : null}
          <Icon name={action === 'add' ? 'plus' : 'next'} size={16} color={C.text3} />
        </Pressable>
      ))}
    </View>
  )
}

/* ---------------- the browser ---------------- */
interface Tab {
  id: string
  /** the page shown now (saved, shown in the tab list) */
  url: string
  title: string
  /** what the address bar asked to load; changes only when the user goes somewhere */
  src: string
  n: number
}
interface PageApi {
  post: (msg: Record<string, unknown>) => void
  /** the page's back: the same for the arrow at the top left and for Android's back */
  back: () => void
}

/** An explorer link from another screen (src/links.ts): the page to open, and the way back to that screen. */
export interface BrowserLink {
  url: string
  back: () => void
}

export function Browser({ s, reload, visible, attention, backRef, rootRef, link, linkTaken }: { s: Store; reload: () => void; visible: boolean; attention: () => void; backRef: MutableRefObject<(() => boolean) | null>; rootRef?: MutableRefObject<(() => void) | null>; link?: BrowserLink | null; linkTaken?: () => void }) {
  const [tabs, setTabs] = useState<Tab[]>(() => (s.tabs || []).map((t) => ({ ...t, src: t.url, n: 0 })))
  const [active, setActive] = useState<string | null>(null)
  const [overview, setOverview] = useState(false)
  const [req, setReq] = useState<{ r: SiteRequest; resolve: (a: Answer) => void } | null>(null)
  const pages = useRef(new Map<string, PageApi>())
  const shown = useRef(visible)
  shown.current = visible
  const favs = s.favorites || DEFAULT_FAVS

  // tabs survive a restart
  const first = useRef(true)
  useEffect(() => {
    if (first.current) return void (first.current = false)
    // once things settle: single-page dApps change the address many times while you use them
    const t = setTimeout(() => void update((x) => void (x.tabs = tabs.map(({ id, url, title }) => ({ id, url, title })))), 2000)
    return () => clearTimeout(t)
  }, [tabs])
  // only the tab on screen (or the last one, while the start page or the tab list is open) keeps a live page:
  // a busy dApp in a background tab would keep polling and slow everything down; it reloads when picked again
  const lastActive = useRef<string | null>(null)
  if (active) lastActive.current = active
  const live = active ?? lastActive.current
  const pick = (id: string) => {
    // a tab that was not live opens where it was left
    if (id !== live) setTabs((l) => l.map((x) => (x.id === id ? { ...x, src: x.url, n: x.n + 1 } : x)))
    setActive(id)
    setOverview(false)
  }

  const openTab = (url: string) => {
    const id = randomHex(6)
    setTabs((l) => [...l, { id, url, title: hostOf(url), src: url, n: 0 }].slice(-MAX_TABS))
    setActive(id)
    setOverview(false)
  }
  // the address bar or a suggestion: the same page goes there, so back returns to where it was. Only the tab's own
  // first address asked for again (the page has moved on from it) starts the page afresh: the same address would
  // not load again by itself
  const go = (id: string, url: string) => setTabs((l) => l.map((t) => (t.id === id ? { ...t, src: url, url, n: url === t.src ? t.n + 1 : t.n } : t)))
  const closeTab = (id: string) => {
    setTabs((l) => l.filter((t) => t.id !== id))
    if (active === id) setActive(null)
  }
  const setFavs = (f: (l: Fav[]) => Fav[]) => void update((x) => void (x.favorites = f(x.favorites || DEFAULT_FAVS))).then(reload)
  const isFav = (url: string) => favs.some((f) => hostOf(f.url) === hostOf(url))
  const toggleFav = (url: string) =>
    setFavs((l) => {
      if (l.some((f) => hostOf(f.url) === hostOf(url))) return l.filter((f) => hostOf(f.url) !== hostOf(url))
      const p = protocolOf(url)
      // the protocol's name when known, else the bare domain: page titles are too long for a tile
      return [...l, { name: p?.name || hostOf(url).replace(/^www\./, ''), url: originOf(url), slug: p?.slug, net: p?.net }]
    })

  /**
   * A site's request: its tab comes to the front (and the browser, if the user is elsewhere in the app). One sheet at a
   * time: while one waits, further requests are refused at once (4001), so a page cannot stack them or replace the
   * sheet the person is reading.
   */
  const waiting = useRef(false)
  const ask =
    (id: string): Approve =>
    (r) => {
      if (waiting.current) return Promise.reject(Object.assign(new Error('The site is already waiting for a reply to another request: answer that one first'), { code: 4001 }))
      waiting.current = true
      return new Promise((done) => {
        setActive(id)
        setOverview(false)
        if (!shown.current) attention()
        setReq({
          r,
          resolve: (ok) => {
            waiting.current = false
            done(ok)
          }
        })
      })
    }

  /**
   * An explorer link opens in its own tab, the same one each time, so links never push the person's tabs out. It is an
   * ordinary tab (the same phishing check, no connection until the site asks and the person approves), except that back
   * from its first page closes it and returns to the screen the link was on, with the tab shown before it.
   */
  const linkTab = useRef<{ id: string; back?: () => void; prev: string | null } | null>(null)
  useEffect(() => {
    if (!link) return
    linkTaken?.()
    const old = linkTab.current && tabs.some((t) => t.id === linkTab.current!.id) ? linkTab.current : null
    const id = old?.id ?? randomHex(6)
    if (old) setTabs((l) => l.map((t) => (t.id === id ? { ...t, url: link.url, src: link.url, title: hostOf(link.url), n: t.n + 1 } : t)))
    else setTabs((l) => [...l, { id, url: link.url, title: hostOf(link.url), src: link.url, n: 0 }])
    linkTab.current = { id, back: link.back, prev: active && active !== id ? active : (old?.prev ?? null) }
    setActive(id)
    setOverview(false)
  }, [link])
  // the person went elsewhere in the app themselves: the explorer tab stays, as an ordinary tab
  useEffect(() => void (!visible && linkTab.current && (linkTab.current.back = undefined)), [visible])
  /** Back past a tab's first page: the explorer tab closes and the app returns to its screen; another tab shows the start page. */
  const leave = (id: string) => {
    const l = linkTab.current
    if (l?.id !== id || !l.back) return setActive(null)
    linkTab.current = null
    const prev = l.prev && tabs.some((t) => t.id === l.prev) ? l.prev : null
    // the tab shown before the link opens where it was left (it was not live while the explorer was)
    setTabs((list) => list.filter((t) => t.id !== id).map((t) => (t.id === prev ? { ...t, src: t.url, n: t.n + 1 } : t)))
    setActive(prev)
    // saved now: when the link came from a screen, the browser closes at once and its delayed save would not run
    void update((x) => void (x.tabs = x.tabs?.filter((t) => t.id !== id))).then(reload)
    l.back()
  }

  // Android back: the request sheet, the tab list, then the page's own back (the arrow at the top left does the same:
  // the page's history, then the start page or the explorer link's screen)
  backRef.current = () => {
    if (req) return req.resolve(false), setReq(null), true
    if (overview) return setOverview(false), true
    if (active) {
      const p = pages.current.get(active)
      if (p) p.back()
      else leave(active)
      return true
    }
    return false
  }
  // the Browser tab pressed again: its start page; every tab stays open (an explorer tab becomes an ordinary one),
  // and a site's request on screen keeps waiting for its answer
  if (rootRef)
    rootRef.current = () => {
      if (req) return
      if (linkTab.current) linkTab.current.back = undefined
      setOverview(false)
      setActive(null)
    }

  return (
    <View style={{ flex: 1 }}>
      {tabs.filter((t) => t.id === live).map((t) => (
        <Page
          key={t.id}
          tab={t}
          s={s}
          shown={!overview && active === t.id}
          count={tabs.length}
          favs={favs}
          ask={ask(t.id)}
          reload={reload}
          api={(a) => (a ? pages.current.set(t.id, a) : pages.current.delete(t.id))}
          onNav={(url, title) => setTabs((l) => l.map((x) => (x.id === t.id ? { ...x, url, title: title || hostOf(url) } : x)))}
          go={(url) => go(t.id, url)}
          home={() => leave(t.id)}
          tabsView={() => setOverview(true)}
          fav={isFav(t.url)}
          toggleFav={() => toggleFav(t.url)}
        />
      ))}
      {overview ? (
        <TabsView tabs={tabs} active={active} pick={pick} close={closeTab} closeAll={() => (setTabs([]), setActive(null), setOverview(false))} add={() => (setActive(null), setOverview(false))} />
      ) : active === null ? (
        <BrowserHome s={s} favs={favs} count={tabs.length} open={openTab} tabsView={() => setOverview(true)} setFavs={setFavs} />
      ) : null}
      {req ? <ApproveSheet r={req.r} done={(a) => (req.resolve(a), setReq(null))} /> : null}
    </View>
  )
}

function TabsButton({ count, onPress }: { count: number; onPress: () => void }) {
  return (
    <Pressable hitSlop={8} onPress={onPress} style={[bar.button, { alignItems: 'flex-end' }]}>
      <View style={{ minWidth: 22, height: 22, borderRadius: 7, borderWidth: 1.6, borderColor: C.text2, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 3 }}>
        <T w="s" style={{ fontSize: 11.5, color: C.text2 }}>
          {count}
        </T>
      </View>
    </Pressable>
  )
}

/**
 * Runs in each page's main frame inside the relay's closure (T is the tab's secret), through the relay's own way out:
 * - nav: the page's own word on whether it has a page to go back to (the Navigation API), on every history move,
 *   pushState of a single-page app included, and when a page is shown;
 * - icon: once the page has loaded, its own icon (apple-touch-icon, link rel=icon, /favicon.ico) read by the page
 *   itself and drawn as a 96 px PNG, for the tab list and the start page. Only readable pictures of the page's own
 *   origin or a CORS host are read; nothing is loaded for it outside the page.
 */
const PAGE_EXTRAS = String.raw`
function S(o){try{o.t=T;o.o=location.origin;window.ReactNativeWebView.postMessage(JSON.stringify(o))}catch(x){}}
function N(){var n=window.navigation;S({nav:1,back:!!(n&&n.canGoBack)})}
if(window.navigation&&navigation.addEventListener)navigation.addEventListener('currententrychange',N);else{addEventListener('popstate',N);addEventListener('hashchange',N)}
addEventListener('pageshow',N);
var D=0;
function P(im,w,h,z){if(!w||!h)return null;var c=document.createElement('canvas');c.width=c.height=z;var x=c.getContext('2d');if(!x)return null;var s=Math.min(z/w,z/h),dw=w*s,dh=h*s;x.imageSmoothingQuality='high';x.drawImage(im,(z-dw)/2,(z-dh)/2,dw,dh);var d=c.toDataURL('image/png');return d.length<46000?d:z>48?P(im,w,h,48):null}
function G(b){if(/svg/i.test(b.type))return new Promise(function(ok){var r=new FileReader();r.onload=function(){var im=new Image();im.onload=function(){ok(P(im,im.naturalWidth||96,im.naturalHeight||96,96))};im.onerror=function(){ok(null)};im.src=r.result};r.onerror=function(){ok(null)};r.readAsDataURL(b)});return createImageBitmap(b).then(function(im){return P(im,im.width,im.height,96)})}
function I(){if(D||location.protocol!=='https:')return;D=1;var c=[],seen={};
function A(h,r){if(h&&!seen[h]&&/^(https:|data:image\/)/i.test(h)){seen[h]=1;c.push({h:h,r:r})}}
var ls=document.querySelectorAll('link[rel][href]');
for(var i=0;i<ls.length;i++){var l=ls[i],rel=' '+String(l.getAttribute('rel')).toLowerCase()+' ';if(!/\s(icon|apple-touch-icon|apple-touch-icon-precomposed)\s/.test(rel))continue;var m=/(\d+)x\d+/.exec(l.getAttribute('sizes')||''),z=m?+m[1]:/apple-touch/.test(rel)?180:/svg/i.test(l.type||'')||/\.svg([?#]|$)/i.test(l.href)?256:32;A(l.href,z>512?40:z)}
c.sort(function(a,b){return b.r-a.r});A(location.origin+'/apple-touch-icon.png',1);A(location.origin+'/favicon.ico',0);
var k=0;(function next(){if(k>=c.length||k>=5)return;fetch(c[k++].h,{credentials:'omit',cache:'force-cache'}).then(function(r){if(!r.ok)throw 0;return r.blob()}).then(function(b){if(!b.size||b.size>1048576||(/^text\/|html|json/i.test(b.type)&&!/svg/i.test(b.type)))throw 0;return G(b)}).then(function(d){d?S({icon:d}):next()},next)})()}
if(document.readyState==='complete')setTimeout(I,800);else addEventListener('load',function(){setTimeout(I,800)});
`
/** No movement this long after «back» means the page had nothing to go back to after all. */
const BACK_WAIT = 900

/** One tab: its address bar and page. Hidden tabs stay loaded. */
function Page(p: {
  tab: Tab
  s: Store
  shown: boolean
  count: number
  favs: Fav[]
  ask: Approve
  reload: () => void
  api: (a: PageApi | null) => void
  onNav: (url: string, title: string) => void
  go: (url: string) => void
  home: () => void
  tabsView: () => void
  fav: boolean
  toggleFav: () => void
}) {
  const { tab, s } = p
  const web = useRef<any>(null)
  // `n`: the WebView the state came from (tab.n is its key): a page started afresh has no history yet
  const [nav, setNav] = useState({ url: tab.src, canGoBack: false, loading: true, n: tab.n })
  // the page's own word that it can go back (a single-page app's pushState), for the same WebView
  const [pageBack, setPageBack] = useState({ back: false, n: tab.n })
  const [editing, setEditing] = useState(false)
  const [pageConnected, setPageConnected] = useState(false)
  const [input, setInput] = useState('')
  const navRef = useRef(nav)
  navRef.current = nav
  // phishing list: a listed site gets a red page instead (the lookup is in memory)
  const ph = usePhishingWall(tab.src, tab.n, () => navRef.current.url, () => web.current?.stopLoading())
  const token = useMemo(() => randomHex(16), [])
  const injected = useMemo(
    () =>
      // the relay stamps each request with the page's origin at the moment it posts it (location cannot be faked by the page)
      `window.__qdayInApp=true;(function(){var T=${lit(token)};window.addEventListener('message',function(e){if(e.source!==window||!e.data||e.data.target!=='qday-wallet-cs')return;try{window.ReactNativeWebView.postMessage(JSON.stringify({t:T,o:location.origin,id:e.data.id,chain:e.data.chain,method:e.data.method,params:e.data.params}))}catch(x){}});${PAGE_EXTRAS}})();\n${INPAGE}\ntrue;`,
    [token]
  )
  const post = (msg: Record<string, unknown>) => web.current?.injectJavaScript(`window.postMessage(${lit({ target: 'qday-wallet-page', ...msg })}, '*');true;`)

  /**
   * Back, for the arrow and for Android's back alike: the address list closes, a phishing page is left the way its own
   * button leaves it, then the page goes back in its history if it has one (what the WebView says, or the page itself
   * after a pushState), else the start page or the screen an explorer link came from. If the WebView turns out to
   * have nothing to go back to (no movement at all after «back»), it is the start page after all.
   */
  const moves = useRef(0)
  const moved = () => void moves.current++
  const waiting = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => void (waiting.current && clearTimeout(waiting.current)), [])
  const canBack = nav.n === tab.n && (nav.canGoBack || (pageBack.n === tab.n && pageBack.back))
  const latest = useRef(p)
  latest.current = p
  const back = () => {
    if (editing) return setEditing(false)
    if (ph.wall) return ph.fromSrc ? p.home() : ph.clear()
    if (!canBack) return p.home()
    const at = moves.current
    const n = tab.n
    web.current?.goBack()
    if (waiting.current) clearTimeout(waiting.current)
    waiting.current = setTimeout(() => {
      waiting.current = null
      if (moves.current !== at) return
      setNav((x) => ({ ...x, canGoBack: false }))
      setPageBack({ back: false, n })
      // only while this page is still the one on screen (the person may have opened the tab list or another tab)
      if (latest.current.shown) latest.current.home()
    }, BACK_WAIT)
  }
  const backFn = useRef(back)
  backFn.current = back
  useEffect(() => {
    p.api({ post, back: () => backFn.current() })
    return () => p.api(null)
  }, [])

  // the page learns about a wallet or network switch the way it would from a browser extension
  const firstRun = useRef(true)
  useEffect(() => {
    if (firstRun.current) return void (firstRun.current = false)
    post({ event: 'accountsChanged', data: siteRefusal(activeRow(s), 'evm') ? [] : [s.evm] })
  }, [s.active, s.settings.mainnet])

  const iconTaken = useRef(new Set<string>())
  const onMessage = async (e: WebViewMessageEvent) => {
    let m: any
    try {
      m = JSON.parse(e.nativeEvent.data)
    } catch {
      return
    }
    if (!m || m.t !== token) return
    const origin = originOf(e.nativeEvent.url)
    // the page's own icon and history state: taken only from the page that is on screen, the icon once per site
    // while this tab lives (a page cannot keep the app busy with pictures)
    if (m.icon !== undefined) {
      if (m.o !== origin || iconTaken.current.has(origin)) return
      iconTaken.current.add(origin)
      return void saveIcon(origin, m.icon)
    }
    if (m.nav === 1) {
      if (m.o !== origin) return
      moved()
      const b = m.back === true
      const n = tab.n
      return setPageBack((x) => (x.back === b && x.n === n ? x : { back: b, n }))
    }
    if (typeof m.id !== 'string' || typeof m.method !== 'string') return
    // the request is bound to the page that posted it: if the WebView is already on another origin (a redirect raced the
    // message), the request is refused instead of being answered in the new site's name
    if (typeof m.o !== 'string' || m.o !== origin) return post({ id: m.id, ok: false, error: 'The page changed during the request: try again', code: 4100 })
    if (!/^https:\/\//.test(origin) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) return post({ id: m.id, ok: false, error: 'The wallet only works with https sites', code: 4100 })
    try {
      const result = await dappRequest(origin, m.chain === 'solana' ? 'solana' : 'evm', m.method, m.params, p.ask, (event, data) => post({ event, data }))
      post({ id: m.id, ok: true, result })
      // the page itself got the wallet's address: the "pick MetaMask" hint is no longer needed here
      if (/^(eth_requestAccounts|eth_accounts|connect)$/.test(m.method) && (Array.isArray(result) ? result.length > 0 : !!result)) setPageConnected(true)
      if (/connect|requestAccounts|requestPermissions/.test(m.method)) p.reload()
    } catch (err: any) {
      // `data`: a failed read's revert data (siteReadFailure), which dApps decode into their own error text
      post({ id: m.id, ok: false, error: String(err?.message || err), code: err?.code ?? 4001, data: typeof err?.data === 'string' && /^0x[0-9a-fA-F]*$/.test(err.data) ? err.data : undefined })
    }
  }
  // "recent sites" is written once per site, not on every address change inside a single-page dApp
  const lastHost = useRef('')
  const onNav = (n: WebViewNavigation) => {
    moved()
    setNav({ url: n.url, canGoBack: n.canGoBack, loading: n.loading, n: tab.n })
    // a new document: the old one's word on its history no longer holds (the new one tells its own when shown)
    if (n.loading) setPageBack((x) => (!x.back && x.n === tab.n ? x : { back: false, n: tab.n }))
    if (n.loading || !/^https:\/\//.test(n.url)) return
    p.onNav(n.url, n.title || '')
    const host = hostOf(n.url)
    if (host === lastHost.current) return
    lastHost.current = host
    void update((x) => void (x.recentSites = [{ url: n.url, title: n.title || host, at: Date.now() }, ...(x.recentSites || []).filter((r) => hostOf(r.url) !== host)].slice(0, 12)))
  }
  // the page that is open, asked for again: it reloads (its history stays)
  const open = (u: string) => (u === nav.url ? web.current?.reload() : p.go(u))
  const submit = (v: string) => {
    const u = resolve(v, p.favs)
    setEditing(false)
    if (u) open(u)
  }
  const secure = nav.url.startsWith('https://')
  // sites with a fixed wallet list that does not include QWallet: their "MetaMask" item connects this wallet
  const pickHost = pickMetaMaskHost(nav.url || tab.src)
  const [hintClosed, setHintClosed] = useState(false)
  useEffect(() => void (pickHost && hintHidden(pickHost).then(setHintClosed)), [pickHost])
  // shown until this page has the wallet connected (an earlier connection may be forgotten by the site)
  const hint = pickHost && !pageConnected && !hintClosed
  return (
    <View style={{ flex: 1, display: p.shown ? 'flex' : 'none' }}>
      <View style={bar.row}>
        <Pressable hitSlop={8} onPress={back} style={[bar.button, { alignItems: 'flex-start' }]}>
          <Icon name="back" size={20} color={C.text2} />
        </Pressable>
        {editing ? (
          <TextInput
            autoFocus
            value={input}
            onChangeText={setInput}
            onSubmitEditing={() => submit(input)}
            onBlur={() => setEditing(false)}
            placeholder="App or site address"
            placeholderTextColor={C.text3}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            returnKeyType="go"
            selectTextOnFocus
            style={[st.input, bar.field(), { paddingHorizontal: 14, fontSize: sc(15), fontFamily: F.r }]}
          />
        ) : (
          <Pressable onPress={() => (setInput(nav.url), setEditing(true))} style={[bar.field(), { flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: 14 }]}>
            <Icon name={secure ? 'lock' : 'alert'} size={15} color={secure ? C.text2 : C.warn} />
            <T numberOfLines={1} style={{ flex: 1, fontSize: 15, color: C.text2 }}>
              {hostOf(nav.url || tab.src)}
            </T>
            {nav.loading ? (
              <View style={{ width: 40, alignItems: 'center' }}>
                <ActivityIndicator size="small" color={C.text3} />
              </View>
            ) : (
              <Pressable hitSlop={6} onPress={() => web.current?.reload()} style={{ width: 40, height: sc(bar.H), alignItems: 'center', justifyContent: 'center' }}>
                <Icon name="refresh" size={16} color={C.text3} />
              </Pressable>
            )}
          </Pressable>
        )}
        <Pressable hitSlop={8} onPress={p.toggleFav} style={bar.button}>
          <Icon name="star" size={20} color={p.fav ? C.text : C.text2} weight={p.fav ? 'fill' : 'regular'} />
        </Pressable>
        <TabsButton count={p.count} onPress={p.tabsView} />
      </View>
      {hint ? (
        <View style={[st.well, { marginHorizontal: PAD, marginBottom: 10, paddingVertical: 9, flexDirection: 'row', alignItems: 'flex-start', gap: 10 }]}>
          <Icon name="info" size={16} color={C.text2} />
          <T style={{ flex: 1, fontSize: 12.5, lineHeight: 17, color: C.text2 }}>QWallet isn't listed on this site: choose "MetaMask" in Connect Wallet and QWallet will connect. You can close the site's window after connecting.</T>
          <Pressable hitSlop={10} onPress={() => (setHintClosed(true), void hideHint(pickHost!))}>
            <Icon name="x" size={15} color={C.text3} />
          </Pressable>
        </View>
      ) : null}
      <View style={{ flex: 1 }}>
        <WV
          ref={web}
          key={tab.n}
          source={ph.fromSrc ? { html: '' } : { uri: tab.src }}
          onShouldStartLoadWithRequest={ph.guard}
          injectedJavaScriptBeforeContentLoaded={injected}
          injectedJavaScriptForMainFrameOnly
          injectedJavaScriptBeforeContentLoadedForMainFrameOnly
          onMessage={onMessage}
          onNavigationStateChange={onNav}
          onLoadProgress={moved}
          setSupportMultipleWindows={false}
          javaScriptEnabled
          domStorageEnabled
          mixedContentMode="never"
          allowsInlineMediaPlayback
          originWhitelist={['https://*', 'http://*']}
          style={{ flex: 1, backgroundColor: C.bg }}
        />
        {ph.wall ? (
          <View style={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 }}>
            <PhishingWall wall={ph.wall} back={() => (ph.fromSrc ? p.home() : ph.clear())} proceed={() => (ph.clear(), !ph.fromSrc && p.go(ph.wall!.url))} />
          </View>
        ) : null}
        {editing ? (
          <ScrollView style={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, backgroundColor: C.bg }} contentContainerStyle={{ paddingHorizontal: PAD }} keyboardShouldPersistTaps="handled">
            {input.trim() && input !== nav.url ? <SuggestList items={suggest(input, p.favs)} onPick={(f) => (setEditing(false), open(f.url))} /> : <Dim style={{ paddingVertical: 14 }}>Type an app name or what you're looking for: jupiter, aave, bridge, swap</Dim>}
          </ScrollView>
        ) : null}
      </View>
    </View>
  )
}

/** Open tabs: tap to switch, cross to close; «New tab» at the bottom, under the thumb. */
function TabsView({ tabs, active, pick, close, closeAll, add }: { tabs: Tab[]; active: string | null; pick: (id: string) => void; close: (id: string) => void; closeAll: () => void; add: () => void }) {
  return (
    <View style={{ flex: 1 }}>
      <View style={bar.row}>
        <View style={{ flex: 1, height: sc(bar.H), justifyContent: 'center' }}>
          <T w="s" style={{ fontSize: 17 }}>
            Tabs
          </T>
        </View>
        {tabs.length > 1 ? (
          <Pressable hitSlop={10} onPress={closeAll}>
            <T w="m" style={{ fontSize: 13.5, color: C.text2 }}>
              Close all
            </T>
          </Pressable>
        ) : null}
      </View>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingHorizontal: PAD, paddingBottom: 12 }}>
      {tabs.length ? (
        <View>
          {tabs.map((t, i) => (
            <Pressable key={t.id} onPress={() => pick(t.id)} style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 11, borderTopWidth: i ? 1 : 0, borderColor: C.line, opacity: pressed ? 0.7 : 1 })}>
              <SiteIcon site={{ name: t.title, url: t.url }} size={34} />
              <View style={{ flex: 1 }}>
                <T w={t.id === active ? 's' : 'm'} numberOfLines={1}>
                  {t.title}
                </T>
                <Dim>{hostOf(t.url)}</Dim>
              </View>
              <Pressable hitSlop={10} onPress={() => close(t.id)} style={{ width: 32, height: 32, alignItems: 'center', justifyContent: 'center' }}>
                <Icon name="x" size={18} color={C.text3} />
              </Pressable>
            </Pressable>
          ))}
        </View>
      ) : (
        <Dim style={{ paddingVertical: 10 }}>No open tabs</Dim>
      )}
      </ScrollView>
      <View style={{ paddingHorizontal: PAD, paddingTop: 8, paddingBottom: 16 }}>
        <Btn primary icon="plus" title="New tab" onPress={add} />
      </View>
    </View>
  )
}

/** The start page: search with app suggestions, the favourites grid (editable) and recent sites. */
function BrowserHome({ s, favs, count, open, tabsView, setFavs }: { s: Store; favs: Fav[]; count: number; open: (url: string) => void; tabsView: () => void; setFavs: (f: (l: Fav[]) => Fav[]) => void }) {
  const [input, setInput] = useState('')
  const [edit, setEdit] = useState(false)
  const [adding, setAdding] = useState(false)
  const field = useRef<any>(null)
  // middle columns may use the free space between icons for their labels; the outer ones stay within the icon
  const [gridW, setGridW] = useState(0)
  const spare = gridW ? Math.max(0, (gridW - 4 * sc(ICON)) / 3 - 10) : 0
  const lab = (c: number) => (c === 0 || c === 3 || !spare ? label() : { ...label(), width: sc(ICON) + spare, marginHorizontal: -spare / 2 })
  const typed = input.trim()
  const add = (f: Fav) => (setFavs((l) => (l.some((x) => x.url === f.url) ? l : [...l, f])), setInput(''), setAdding(false))
  // in edit mode a tap moves the app one place to the left
  const moveLeft = (i: number) => i > 0 && setFavs((l) => l.map((x, j) => (j === i - 1 ? l[i] : j === i ? l[i - 1] : x)))
  const rows: (Fav | null)[][] = []
  const cells: (Fav | 'add')[] = edit ? [...favs, 'add'] : favs
  for (let i = 0; i < cells.length; i += 4) rows.push(cells.slice(i, i + 4).map((c) => (c === 'add' ? null : c)))
  return (
    <View style={{ flex: 1 }}>
      <View style={bar.row}>
        <TextInput
          ref={field}
          value={input}
          onChangeText={setInput}
          onSubmitEditing={() => {
            if (adding) return void (suggest(input, [])[0] && add(suggest(input, [])[0]))
            const u = resolve(input, favs)
            if (u) open(u), setInput('')
          }}
          placeholder={adding ? 'Find an app to add' : 'App or site address'}
          placeholderTextColor={C.text3}
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="url"
          returnKeyType="go"
          style={[st.input, bar.field(), { paddingHorizontal: 14, fontSize: sc(15), fontFamily: F.r }]}
        />
        {count ? <TabsButton count={count} onPress={tabsView} /> : null}
      </View>
      <ScrollView contentContainerStyle={{ paddingHorizontal: PAD, paddingTop: 6, paddingBottom: 30, gap: 20 }} keyboardShouldPersistTaps="handled">
      {typed ? (
        <SuggestList items={suggest(input, adding ? [] : favs)} action={adding ? 'add' : 'open'} onPick={(f) => (adding ? add(f) : (open(f.url), setInput('')))} />
      ) : (
        <>
          <View style={{ gap: 16 }} onLayout={(e) => setGridW(e.nativeEvent.layout.width)}>
            <View style={{ flexDirection: 'row', alignItems: 'center' }}>
              <Dim style={{ flex: 1 }}>Favorites</Dim>
              <Pressable hitSlop={10} onPress={() => (setEdit(!edit), setAdding(false))}>
                <T w="m" style={{ fontSize: 13.5, color: C.text2 }}>
                  {edit ? 'Done' : 'Edit'}
                </T>
              </Pressable>
            </View>
            {rows.map((row, r) => (
              // four icons spread over the full width, the outer ones on the content edges; a label is never wider
              // than its icon (long names shrink a little), so nothing sticks out past the edge
              <View key={r} style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                {[0, 1, 2, 3].map((c) => {
                  const i = r * 4 + c
                  if (c >= row.length) return <View key={c} style={{ width: sc(ICON) }} />
                  const f = row[c]
                  if (!f)
                    return (
                      <Pressable key="add" onPress={() => (setAdding(true), setTimeout(() => field.current?.focus(), 50))} style={({ pressed }) => [cell(), { opacity: pressed ? 0.7 : 1 }]}>
                        <View style={{ width: sc(ICON), height: sc(ICON), borderRadius: sc(ICON * 0.3), borderWidth: 1.5, borderStyle: 'dashed', borderColor: C.line2, alignItems: 'center', justifyContent: 'center' }}>
                          <Icon name="plus" size={22} color={C.text2} />
                        </View>
                        <T w="m" numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75} style={lab(c)}>
                          Add
                        </T>
                      </Pressable>
                    )
                  return (
                    <Pressable key={f.url} onPress={() => (edit ? moveLeft(i) : open(f.url))} style={({ pressed }) => [cell(), { opacity: pressed ? 0.7 : 1 }]}>
                      <View>
                        <SiteIcon site={f} size={ICON} />
                        {edit ? (
                          <Pressable hitSlop={10} onPress={() => setFavs((l) => l.filter((x) => x.url !== f.url))} style={{ position: 'absolute', top: -6, right: -6, width: 22, height: 22, borderRadius: 11, backgroundColor: C.raise2, borderWidth: 2, borderColor: C.bg, alignItems: 'center', justifyContent: 'center' }}>
                            <Icon name="x" size={11} color={C.text} weight="bold" />
                          </Pressable>
                        ) : null}
                      </View>
                      <T w="m" numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75} style={lab(c)}>
                        {f.name}
                      </T>
                      {f.net ? (
                        <T numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8} style={[lab(c), { marginTop: -3, fontSize: 11, color: C.text3 }]}>
                          {f.net}
                        </T>
                      ) : null}
                    </Pressable>
                  )
                })}
              </View>
            ))}
            {edit ? <Dim style={{ fontSize: 12 }}>The cross removes an app, a tap moves it to the left.</Dim> : null}
          </View>
          {s.recentSites?.length ? (
            <View>
              <Dim style={{ marginBottom: 2 }}>Recent</Dim>
              {s.recentSites.slice(0, 5).map((r, i) => (
                <Pressable key={r.url} onPress={() => open(r.url)} style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 11, borderTopWidth: i ? 1 : 0, borderColor: C.line, opacity: pressed ? 0.7 : 1 })}>
                  <SiteIcon site={{ name: r.title, url: r.url }} size={32} />
                  <View style={{ flex: 1 }}>
                    <T w="m" numberOfLines={1}>
                      {r.title}
                    </T>
                    <Dim>{hostOf(r.url)}</Dim>
                  </View>
                </Pressable>
              ))}
            </View>
          ) : null}
          <Dim style={{ textAlign: 'center' }}>Sites only see the address of the selected wallet. You confirm every signature here and with your fingerprint.</Dim>
        </>
      )}
      </ScrollView>
    </View>
  )
}
/** One top bar for the start page and for sites: the same height, gaps and edges (on the content edges),
 *  and room under the status bar. */
const bar = {
  H: 46,
  row: { flexDirection: 'row' as const, alignItems: 'center' as const, gap: 8, paddingHorizontal: PAD, paddingTop: 12, paddingBottom: 10 },
  field: () => ({ flex: 1, height: sc(46), minHeight: sc(46), borderRadius: 15, backgroundColor: C.well, borderWidth: 1, borderColor: C.wellLine }),
  button: { width: 30, height: 40, alignItems: 'center' as const, justifyContent: 'center' as const }
}
const ICON = 56
// functions: the scale setting is known only after the store loads
const cell = () => ({ width: sc(ICON), alignItems: 'center' as const, gap: 7 })
const label = () => ({ fontSize: 12.5, width: sc(ICON), textAlign: 'center' as const })

/**
 * The whole message or typed data in a scroll box, with its length. When it does not fit, the person has to scroll
 * to its end before confirming: the end of a long payload is where a blind-signing trick would hide.
 */
function MessageBox({ text, onRead }: { text: string; onRead: () => void }) {
  const [state, setState] = useState<'new' | 'long' | 'read'>('new')
  const size = useRef({ box: 0, content: 0, done: false })
  const read = () => {
    if (size.current.done) return
    size.current.done = true
    setState('read')
    onRead()
  }
  const measure = () => {
    const { box, content, done } = size.current
    if (!box || !content || done) return
    if (content <= box + 4) read()
    else setState('long')
  }
  return (
    <View style={{ gap: 6 }}>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 8 }}>
        <Dim>Full text to sign</Dim>
        <Dim>{text.length.toLocaleString('en-US')} {text.length === 1 ? 'character' : 'characters'}</Dim>
      </View>
      <ScrollView
        style={[st.well, { maxHeight: 220 }]}
        contentContainerStyle={{ paddingVertical: 12 }}
        nestedScrollEnabled
        scrollEventThrottle={100}
        onLayout={(e) => ((size.current.box = e.nativeEvent.layout.height), measure())}
        onContentSizeChange={(_w: number, h: number) => ((size.current.content = h), measure())}
        onScroll={(e) => {
          const { contentOffset, layoutMeasurement, contentSize } = e.nativeEvent
          if (contentOffset.y + layoutMeasurement.height >= contentSize.height - 8) read()
        }}
      >
        <T style={{ fontSize: 13, lineHeight: 19, color: C.text2 }}>{text}</T>
      </ScrollView>
      {state === 'long' ? <Dim>Scroll to the end of the text: then you can confirm</Dim> : null}
    </View>
  )
}

/** The request over the page: the site, the wallet, what changes, the network and fee, and the buttons. */
function ApproveSheet({ r, done }: { r: SiteRequest; done: (a: Answer) => void }) {
  const [read, setRead] = useState(r.message === undefined)
  const blocked = r.level === 'block'
  // a red flag the person may override (an unlimited approval): its red text stays on the sheet, the button is
  // «Confirm anyway», and the fingerprint after it is the confirmation
  const danger = r.level === 'danger'
  // warnings stay on the sheet above the buttons; the fingerprint after «Confirm» is the confirmation
  const can = !blocked && read
  const row = (k: string, v: string, key?: string) => (
    <View key={key} style={{ flexDirection: 'row', gap: 8 }}>
      <Dim style={{ fontSize: 14 }}>{k}</Dim>
      <T style={{ flex: 1, fontSize: 14, textAlign: 'right' }}>{v}</T>
    </View>
  )
  return (
    <View style={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, backgroundColor: 'rgba(12,12,12,0.35)', justifyContent: 'flex-end' }}>
      <View style={{ maxHeight: '88%', backgroundColor: C.bg, borderTopLeftRadius: 24, borderTopRightRadius: 24, borderWidth: 1, borderColor: C.line, paddingTop: 16 }}>
        <ScrollView contentContainerStyle={{ paddingHorizontal: PAD, paddingBottom: 12, gap: 14 }}>
          <T w="s" style={{ fontSize: 20 }}>
            {blocked && r.kind !== 'connect' ? 'Request blocked' : r.title}
          </T>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
            <Favicon origin={r.origin} size={38} />
            <View style={{ flex: 1 }}>
              <T w="s">{hostOf(r.origin)}</T>
              <Dim>{r.origin.startsWith('https://') ? 'Secure connection' : 'Not encrypted'}</Dim>
            </View>
          </View>
          {r.changes.length ? (
            <View style={[st.well, { paddingVertical: 2 }]}>
              {r.changes.map((c, i) => (
                <View key={i} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12, borderTopWidth: i ? 1 : 0, borderColor: C.line }}>
                  <TokenIcon symbol={c.symbol} icon={c.icon} size={32} badge={false} />
                  <T style={{ flex: 1, color: C.text2 }}>{c.amount.startsWith('-') ? 'You give' : 'You get'}</T>
                  <View style={{ alignItems: 'flex-end' }}>
                    <T w="s" style={{ fontSize: 16, color: c.amount.startsWith('-') ? C.text : C.pos }}>
                      {c.amount} {c.symbol}
                    </T>
                    {c.usd !== undefined ? <Dim>${Math.abs(c.usd).toFixed(2)}</Dim> : null}
                  </View>
                </View>
              ))}
            </View>
          ) : null}
          <View style={[st.well, { paddingVertical: 14, gap: 10 }]}>
            {r.wallet ? row('Wallet', `${r.wallet.name} · ${r.wallet.address.slice(0, 4)}…${r.wallet.address.slice(-4)}`) : null}
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <Dim style={{ flex: 1, fontSize: 14 }}>Network</Dim>
              {logo(chainLogo(r.chain, r.chainId)) ? <Image source={logo(chainLogo(r.chain, r.chainId))} style={{ width: 16, height: 16, borderRadius: 8 }} /> : null}
              <T style={{ fontSize: 14.5 }}>{r.network}</T>
            </View>
            {r.fee ? (
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <Dim style={{ flex: 1, fontSize: 14 }}>Fee</Dim>
                <T style={{ fontSize: 14.5 }}>{r.fee}</T>
              </View>
            ) : null}
            {r.to ? (
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <Dim style={{ fontSize: 14 }}>Contract</Dim>
                <View style={{ flex: 1, alignItems: 'flex-end' }}>
                  <Groups a={r.to} right />
                </View>
              </View>
            ) : null}
            {r.details?.map((d, i) => row(d.label, d.value, 'd' + i))}
            {r.rpc ? row('Node (RPC)', r.rpc) : null}
          </View>
          {r.message !== undefined ? <MessageBox text={r.message} onRead={() => setRead(true)} /> : null}
          {r.flags.map((f, i) => (
            <Note key={i} level={f.level} text={f.message} />
          ))}
        </ScrollView>
        {/* the button stays off until the signed text was scrolled to its end: said here, where the button is */}
        {!blocked && !read ? <Dim style={{ paddingHorizontal: PAD, paddingTop: 6, textAlign: 'center' }}>Scroll to the end of the text to sign, and the button will turn on</Dim> : null}
        <View style={{ flexDirection: 'row', gap: 10, paddingHorizontal: PAD, paddingTop: 6, paddingBottom: 26 }}>
          <View style={{ flex: 1 }}>
            <Btn title={blocked ? 'Close' : 'Reject'} onPress={() => done(false)} />
          </View>
          {!blocked ? (
            <View style={{ flex: 1.3 }}>
              {danger ? (
                <Btn danger icon="finger" title="Confirm anyway" disabled={!can} onPress={() => done(true)} />
              ) : (
                <Btn primary icon={r.kind === 'connect' || r.kind === 'network' ? undefined : 'finger'} title={r.kind === 'connect' ? 'Connect' : r.kind === 'network' ? 'Switch' : 'Confirm'} disabled={!can} onPress={() => done(true)} />
              )}
            </View>
          ) : null}
        </View>
      </View>
    </View>
  )
}
