// NFT gallery of the active wallet, view only (watch-only wallets too: only addresses are needed). Its own chunk,
// loaded when the gallery opens from Home: before that no NFT list or picture is fetched. Pictures edge to edge,
// lazy, through the image proxy; spam behind «Hidden»; a tile opens the detail view.
import { useEffect, useRef, useState } from 'react'
import { loadNfts, nftCopies, nftCount, nftImage, nftImageDirect, nftNotes, resolveNftMeta, type Nft, type NftGallery } from '@qwallet/core/nft'
import { chainsFor, setUserChains } from '@qwallet/core/evm/chains'
import { short, type WalletState } from '../shared'
import { chainKey, I, logoUrl } from './ui'

const KIND: Record<Nft['kind'], string> = { 'ERC-721': 'ERC-721', 'ERC-1155': 'ERC-1155', Solana: 'Metaplex', cNFT: 'Compressed (cNFT)', Core: 'Metaplex Core' }
const shortId = (id: string) => (id.length > 14 ? `${id.slice(0, 6)}…${id.slice(-4)}` : id)

async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text)
  } catch {
    /* the popup lost focus: nothing to do */
  }
}

export function NftScreen({ s, back, cacheKey }: { s: WalletState; back: () => void; cacheKey: string }) {
  const [g, setG] = useState<NftGallery | null>(null)
  const [busy, setBusy] = useState(false)
  const [showSpam, setShowSpam] = useState(false)
  const [net, setNet] = useState('all')
  const [open, setOpen] = useState<Nft | null>(null)
  const [meta, setMeta] = useState<Record<string, Partial<Nft>>>({})
  const fromCache = useRef(false)
  const load = (fresh = false) => {
    setBusy(true)
    setUserChains(s.settings.customChains as any, s.settings.hiddenChains)
    const local = s.settings.localnet && !s.settings.mainnet
    loadNfts({
      sol: s.settings.hiddenFamilies.includes('solana') ? undefined : s.sol,
      evm: s.evm,
      mainnet: s.settings.mainnet,
      chains: local ? [] : chainsFor(s.settings.mainnet),
      solRpc: s.settings.solMainRpc,
      fresh,
      // networks fill in as they answer, unless the last gallery is already on screen
      onPart: (p) => !fromCache.current && setG(p)
    })
      .then((r) => {
        setG(r)
        void chrome.storage.local.set({ [cacheKey]: r, [cacheKey + ':n']: r.items.filter((x) => !x.spam).length })
      })
      .catch(() => undefined)
      .finally(() => setBusy(false))
  }
  useEffect(() => {
    let live = true
    void chrome.storage.local.get(cacheKey).then((r) => {
      const c = r[cacheKey] as NftGallery | undefined
      if (!live || !c?.items) return
      fromCache.current = true
      setG((cur) => cur || c)
    })
    load()
    return () => void (live = false)
  }, [cacheKey])
  const all = (g?.items || []).map((n) => (meta[n.key] ? { ...n, ...meta[n.key] } : n))
  const spam = all.filter((n) => n.spam).length
  const visible = all.filter((n) => showSpam || !n.spam)
  const nets = [...new Set(visible.map((n) => n.network))]
  const shown = net === 'all' || !nets.includes(net) ? visible : visible.filter((n) => n.network === net)
  const notes = g ? nftNotes(g.sources) : []
  if (open) return <NftDetail n={meta[open.key] ? { ...open, ...meta[open.key] } : open} back={() => setOpen(null)} />
  return (
    <div className="app">
      <div className="bar">
        <button className="ib" onClick={back} aria-label="Back">
          {I.back()}
        </button>
        <div className="title">
          NFT {g && visible.length > 0 && <span className="chainname">{visible.length}</span>}
        </div>
        <button className={`ib${busy ? ' spinning' : ''}`} title="Refresh" aria-label="Refresh" disabled={busy} onClick={() => load(true)}>
          {I.refresh(19)}
        </button>
      </div>
      <div className="scroll">
        {nets.length > 1 && (
          <div className="seg nftnets">
            {['all', ...nets].map((k) => (
              <button key={k} className={(net === k || (k === 'all' && !nets.includes(net))) ? 'on' : ''} onClick={() => setNet(k)}>
                {k === 'all' ? 'All' : k}
              </button>
            ))}
          </div>
        )}
        {!g ? (
          <div className="nftgrid">
            {Array.from({ length: 9 }, (_, i) => (
              <span key={i} className="nft skel" />
            ))}
          </div>
        ) : !shown.length ? (
          <div className="empty">
            <span>{I.images(26)}</span>
            {busy ? 'Looking for NFTs…' : spam ? 'No visible NFTs, only hidden ones.' : 'No NFTs yet.'}
          </div>
        ) : (
          <div className="nftgrid">
            {shown.map((n) => (
              <Tile key={n.key} n={n} onOpen={() => setOpen(n)} onMeta={(m) => setMeta((x) => ({ ...x, [n.key]: m }))} />
            ))}
          </div>
        )}
        {spam > 0 && (
          <div className="fold" onClick={() => setShowSpam(!showSpam)} role="button">
            <span className="ticon">{I.eyeOff(16)}</span>
            <span className="grow" style={{ flex: 1 }}>
              Hidden: {spam}
              <span className="dim" style={{ display: 'block', fontSize: 12 }}>Look like spam: site ads, "rewards" and amounts in the name</span>
            </span>
            <button className={`switch${showSpam ? ' on' : ''}`} aria-label="Show hidden NFTs" onClick={(e) => (e.stopPropagation(), setShowSpam(!showSpam))} />
          </div>
        )}
        {notes.map((t) => (
          <div key={t} className="dim nftnote">
            {t}
          </div>
        ))}
      </div>
    </div>
  )
}

/**
 * The picture through the proxy, then the original (given 6 s: dead IPFS links never answer), then nothing. The
 * letter and name sit under it, so a tile is never blank while the picture comes in.
 */
function usePicture(n: Nft, px: number, full = false) {
  const [stage, setStage] = useState(0)
  const [loaded, setLoaded] = useState(false)
  useEffect(() => (setStage(0), setLoaded(false)), [n.image, n.thumb])
  useEffect(() => {
    if (stage !== 1 || loaded) return
    const t = setTimeout(() => setStage(2), 6000)
    return () => clearTimeout(t)
  }, [stage, loaded])
  const src = stage === 0 ? nftImage(n, px, { full }) : stage === 1 ? nftImageDirect(n) : undefined
  return { src, loaded, onLoad: () => setLoaded(true), onError: () => (setLoaded(false), setStage((x) => x + 1)) }
}

/** One square: the picture over its letter; metadata read from the contract when it scrolls in. */
function Tile({ n, onOpen, onMeta }: { n: Nft; onOpen: () => void; onMeta: (m: Partial<Nft>) => void }) {
  const ref = useRef<HTMLButtonElement>(null)
  const pic = usePicture(n, 240)
  useEffect(() => {
    const el = ref.current
    if (!n.needsMeta || n.image || !el) return
    const io = new IntersectionObserver((es) => {
      if (!es.some((e) => e.isIntersecting)) return
      io.disconnect()
      void resolveNftMeta(n).then((m) => Object.keys(m).length && onMeta(m))
    }, { rootMargin: '160px' })
    io.observe(el)
    return () => io.disconnect()
  }, [n.key, n.needsMeta, !!n.image])
  return (
    <button ref={ref} className={`nft${n.spam ? ' spam' : ''}`} onClick={onOpen} title={n.collection ? `${n.name} · ${n.collection}` : n.name}>
      {!pic.loaded && (
        <span className="ph">
          <b>{(n.collection || n.name).slice(0, 1).toUpperCase()}</b>
          <span>{n.name}</span>
        </span>
      )}
      {pic.src && <img className={pic.loaded ? 'on' : ''} src={pic.src} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" onLoad={pic.onLoad} onError={pic.onError} />}
      {n.amount && <span className="cnt">{nftCopies(n.amount)}</span>}
    </button>
  )
}

function NftDetail({ n, back }: { n: Nft; back: () => void }) {
  const pic = usePicture(n, 720, true)
  const [copied, setCopied] = useState('')
  const logo = logoUrl(n.chain === 'evm' ? chainKey('evm', n.chainId) : 'chain:solana')
  const copyIt = (k: string, v: string) => copy(v).then(() => (setCopied(k), setTimeout(() => setCopied(''), 1500)))
  const mark = (k: string) => (copied === k ? <span className="ok">{I.check(14, 'bold')}</span> : I.copy(14))
  return (
    <div className="app">
      <div className="bar">
        <button className="ib" onClick={back} aria-label="Back">
          {I.back()}
        </button>
        <div className="title">{n.collection || 'NFT'}</div>
      </div>
      <div className="scroll">
        <div className="nftbig">
          {!pic.loaded && (
            <span className="ph">
              {I.images(34)}
              {pic.src ? 'Loading image…' : 'No image'}
            </span>
          )}
          {pic.src && <img className={pic.loaded ? 'on' : ''} src={pic.src} alt="" decoding="async" referrerPolicy="no-referrer" onLoad={pic.onLoad} onError={pic.onError} />}
        </div>
        <div>
          <div className="nftname">{n.name}</div>
          {n.collection && <div className="muted">{n.collection}</div>}
        </div>
        {n.spam && (
          <div className="note warn">
            {I.alert(16)}
            <div>Looks like spam: NFTs like this are sent out to lure you to a site. Do not open links from the name or description, and do not sign anything there.</div>
          </div>
        )}
        <div className="kv">
          <span>Network</span>
          <span className="chainval">
            {logo && <img src={logo} alt="" />}
            {n.network}
          </span>
          <span>Standard</span>
          <span>{KIND[n.kind]}</span>
          {n.amount && (
            <>
              <span>Copies</span>
              <span>{nftCount(n.amount)}</span>
            </>
          )}
          <span>{n.chain === 'evm' ? 'Contract' : 'Address'}</span>
          <span>
            <button className="linkbtn" onClick={() => copyIt('addr', n.address)}>
              {short(n.address)} {mark('addr')}
            </button>
          </span>
          {n.tokenId !== undefined && (
            <>
              <span>ID</span>
              <span>
                <button className="linkbtn" onClick={() => copyIt('id', n.tokenId!)}>
                  {shortId(n.tokenId)} {mark('id')}
                </button>
              </span>
            </>
          )}
        </div>
        {n.description && <div className="muted nftdesc">{n.description}</div>}
        {n.explorer && (
          <button className="btn" onClick={() => window.open(n.explorer, '_blank', 'noopener')}>
            {I.external(18)} Open in explorer
          </button>
        )}
      </div>
    </div>
  )
}
