// Visual building blocks: icons (Lucide, ISC), the brand mark, coin and network logos, QR.
// Logos of networks and main tokens are bundled; other Solana tokens use the icon from Jupiter's list.
import {
  ArrowDownLeft,
  ArrowLeftRight,
  ArrowUpDown,
  ArrowUpRight,
  BookUser,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  Ellipsis,
  ExternalLink,
  Eye,
  EyeOff,
  Gauge,
  Globe,
  History,
  House,
  Images,
  Info,
  KeyRound,
  Layers,
  Lock,
  Monitor,
  Network,
  PanelLeft,
  Pencil,
  Plug,
  Plus,
  RotateCw,
  Settings,
  ShieldCheck,
  Snowflake,
  Trash2,
  TriangleAlert,
  X,
  ZoomIn,
  type LucideIcon
} from 'lucide-react'
import { encode } from 'uqr'
import { useEffect, useRef, useState } from 'react'
import { iconUrl, rawIconUrl } from '@qwallet/core/prices'

type IconWeight = 'regular' | 'bold' | 'fill'
const mk = (C: LucideIcon) => (size = 20, weight: IconWeight = 'regular') => <C size={size} strokeWidth={weight === 'regular' ? 1.75 : 2.4} absoluteStrokeWidth={false} aria-hidden="true" />
export const I = {
  send: mk(ArrowUpRight),
  receive: mk(ArrowDownLeft),
  swap: mk(ArrowLeftRight),
  home: mk(House),
  layers: mk(Layers),
  clock: mk(History),
  gear: mk(Settings),
  lock: mk(Lock),
  sidebar: mk(PanelLeft),
  snow: mk(Snowflake),
  copy: mk(Copy),
  check: mk(Check),
  back: mk(ChevronLeft),
  next: mk(ChevronRight),
  external: mk(ExternalLink),
  x: mk(X),
  shield: mk(ShieldCheck),
  alert: mk(TriangleAlert),
  globe: mk(Globe),
  book: mk(BookUser),
  key: mk(KeyRound),
  gauge: mk(Gauge),
  plug: mk(Plug),
  flip: mk(ArrowUpDown),
  down: mk(ChevronDown),
  dots: mk(Ellipsis),
  eye: mk(Eye),
  eyeOff: mk(EyeOff),
  pencil: mk(Pencil),
  plus: mk(Plus),
  refresh: mk(RotateCw),
  screen: mk(Monitor),
  info: mk(Info),
  zoom: mk(ZoomIn),
  network: mk(Network),
  trash: mk(Trash2),
  images: mk(Images)
}

/** The QDAY mark: five squares in a plus, the dot-matrix period of the QDAY site (same geometry as its PlusMark). */
export const Mark = ({ size = 24, color = 'var(--ink)' }: { size?: number; color?: string }) => {
  const c = size / 3
  const s = c * 0.76
  const o = (c - s) / 2
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden style={{ display: 'block' }}>
      {[[1, 0], [0, 1], [1, 1], [2, 1], [1, 2]].map(([x, y]) => (
        <rect key={`${x}${y}`} x={x * c + o} y={y * c + o} width={s} height={s} fill={color} />
      ))}
    </svg>
  )
}

const LOGO: Record<string, string> = {
  'chain:solana': 'solana',
  'chain:1': 'ethereum',
  'chain:11155111': 'ethereum',
  'chain:42161': 'arbitrum',
  'chain:421614': 'arbitrum',
  'chain:8453': 'base',
  'chain:84532': 'base',
  'chain:56': 'bnb',
  'chain:97': 'bnb',
  'chain:137': 'polygon',
  'chain:80002': 'polygon',
  'chain:10': 'optimism',
  'chain:11155420': 'optimism',
  'chain:43114': 'avalanche',
  'chain:43113': 'avalanche',
  'chain:999': 'hyperevm',
  'chain:998': 'hyperevm',
  'chain:100': 'gnosis',
  'chain:bitcoin': 'bitcoin',
  'chain:ton': 'ton',
  'chain:tron': 'tron',
  'chain:zcash': 'zcash',
  SOL: 'solana',
  ETH: 'ethereum',
  WETH: 'weth',
  USDC: 'usdc',
  USDT: 'usdt',
  BNB: 'bnb',
  tBNB: 'bnb',
  POL: 'polygon',
  AVAX: 'avalanche',
  BTC: 'bitcoin',
  tBTC: 'bitcoin',
  TON: 'ton',
  TRX: 'tron',
  ZEC: 'zcash',
  HYPE: 'hyperevm',
  WHYPE: 'hyperevm',
  xDAI: 'gnosis',
  'USDC.e': 'usdc'
}
export const logoUrl = (key: string) => (LOGO[key] ? `logos/${LOGO[key]}.png` : undefined)
export const chainKey = (chain: string, chainId?: number) => (chain === 'evm' ? `chain:${chainId}` : `chain:${chain}`)
/** A network's bundled logo (EVM by chain id), for a dropdown option. */
export const networkLogo = (chain: string, chainId?: number) => logoUrl(chainKey(chain, chainId))
/** Networks shown as a row of logos on the home screen. */
export const NETWORK_LOGOS = ['solana', 'ethereum', 'bitcoin', 'tron', 'ton', 'zcash', 'hyperevm', 'bnb', 'base', 'arbitrum', 'polygon', 'optimism', 'avalanche', 'gnosis']

export function TokenIcon({ symbol, icon, alt, chain, chainId, size = 38, badge = true }: { symbol: string; icon?: string; alt?: string; chain?: string; chainId?: number; size?: number; badge?: boolean }) {
  // a bundled logo, else the remote one through the image proxy, then the original link, then `alt` (a protocol's
  // logo for its receipt token) the same two ways, then the first letter
  const [stage, setStage] = useState(0)
  useEffect(() => setStage(0), [icon, alt])
  const local = logoUrl(symbol)
  const pics = [icon, alt].filter(Boolean) as string[]
  const pic = pics[stage >> 1]
  const src = local || (pic ? (stage % 2 === 0 ? iconUrl(pic, size * 2) || rawIconUrl(pic) : rawIconUrl(pic)) : undefined)
  const own = chain ? LOGO[chainKey(chain, chainId)] : undefined
  const chainSrc = own ? `logos/${own}.png` : undefined
  // no badge when the coin is the network's own coin on its home network (SOL on Solana, ETH on Ethereum, ...)
  const showBadge = badge && chainSrc && own !== LOGO[symbol]
  return (
    <span className="ticon" style={{ width: size, height: size }}>
      {src ? <img src={src} alt="" referrerPolicy="no-referrer" onError={local ? undefined : () => setStage((x) => x + 1)} /> : <span className="mono-letter">{symbol.slice(0, 1)}</span>}
      {showBadge && <img className="tbadge" src={chainSrc} alt="" />}
    </span>
  )
}

/** A dropdown option; `icon` is a picture next to the label (a network's logo), in the list and on the button. */
export interface DropdownOption<T> {
  value: T
  label: string
  icon?: string
}
/** The option's picture; in a list with pictures, an option without one gets its first letter in a circle. */
const OptionIcon = ({ o }: { o: { label: string; icon?: string } }) => (o.icon ? <img className="dd-ico" src={o.icon} alt="" /> : <span className="dd-ico">{o.label.slice(0, 1).toUpperCase()}</span>)

/** Own dropdown: the native <select> popup cannot be styled. Closes on a pick, outside click or Escape. */
export function Dropdown<T extends string | number>({ value, options, onChange }: { value: T; options: DropdownOption<T>[]; onChange: (v: T) => void }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const out = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false)
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    addEventListener('mousedown', out)
    addEventListener('keydown', esc)
    return () => (removeEventListener('mousedown', out), removeEventListener('keydown', esc))
  }, [open])
  const cur = options.find((o) => o.value === value)
  const icons = options.some((o) => o.icon)
  return (
    <div className="dd" ref={ref}>
      <button className={`dd-btn${icons && cur ? ' with-ico' : ''}`} onClick={() => setOpen(!open)} aria-expanded={open}>
        {icons && cur && <OptionIcon o={cur} />}
        {cur?.label}
        {I.down(13, 'bold')}
      </button>
      {open && (
        <div className="dd-menu" role="listbox">
          {options.map((o) => (
            <button key={String(o.value)} role="option" aria-selected={o.value === value} className={o.value === value ? 'on' : ''} onClick={() => (onChange(o.value), setOpen(false))}>
              <span className="dd-opt">
                {icons && <OptionIcon o={o} />}
                {o.label}
              </span>
              {o.value === value && I.check(15, 'bold')}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

export function Qr({ text, size = 196 }: { text: string; size?: number }) {
  const { data, size: n } = encode(text, { border: 2, ecc: 'Q' })
  const cell = size / n
  let d = ''
  data.forEach((row, y) => row.forEach((on, x) => on && (d += `M${x * cell} ${y * cell}h${cell + 0.25}v${cell + 0.25}h-${cell + 0.25}z`)))
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="qr" role="img" aria-label="Address QR code">
      <rect width={size} height={size} rx={18} fill="#ececee" />
      <path d={d} fill="#17181a" />
    </svg>
  )
}

/** Address in groups of four. The first 8 and last 6 characters are bright, the middle dimmed: look-alike
 *  addresses copy exactly those ends, so this is where the eye should compare. */
export function Groups({ a }: { a: string }) {
  const parts = a.match(/.{1,4}/g) || []
  let pos = 0
  return (
    <span className="addr">
      {parts.map((g, i) => {
        const start = pos
        pos += g.length
        const head = Math.max(0, Math.min(g.length, 8 - start))
        const tail = Math.max(0, Math.min(g.length, pos - (a.length - 6)))
        const mid = g.slice(head, g.length - tail)
        return (
          <span key={i}>
            {g.slice(0, head)}
            {mid && <span className="mid">{mid}</span>}
            {tail ? g.slice(g.length - tail) : ''}
          </span>
        )
      })}
    </span>
  )
}
