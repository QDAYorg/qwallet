// Visual building blocks for the Android app, matching the extension and the QDAY site: white paper, black ink,
// one red. Primary actions are ink pills, panels warm grey. Icons are Lucide (ISC); coin and network logos are bundled.
import { useContext, useEffect, useRef, useState, type ComponentRef, type ReactNode } from 'react'
import { Dimensions, Image, Keyboard, Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View, type ImageSourcePropType, type TextProps, type TextStyle, type ViewStyle } from 'react-native'
import Svg, { Path, Rect } from 'react-native-svg'
import { encode } from 'uqr'
import { iconUrl, rawIconUrl } from '@qwallet/core'
import {
  ArrowDownLeft,
  ArrowLeftRight,
  ArrowUpDown,
  ArrowUpRight,
  BookUser,
  ChartLine,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  CreditCard,
  Download,
  Ellipsis,
  ExternalLink,
  Eye,
  EyeOff,
  Fingerprint,
  Globe,
  History,
  House,
  Images,
  Info,
  KeyRound,
  Layers,
  ListOrdered,
  Lock,
  Maximize,
  Network,
  Pencil,
  Plug,
  Plus,
  RotateCw,
  Search,
  Settings,
  ShieldCheck,
  Star,
  Trash2,
  TriangleAlert,
  X,
  ZoomIn,
  type LucideIcon,
  Atom,
} from 'lucide-react-native'

export const C = {
  bg: '#ffffff',
  raise: '#f5f5f3',
  raise2: '#ebebe8',
  well: '#f5f5f3',
  wellLine: 'rgba(12,12,12,0.08)',
  line: 'rgba(12,12,12,0.1)',
  line2: 'rgba(12,12,12,0.2)',
  text: '#0c0c0c',
  text2: '#5a5a57',
  text3: '#8e8e89',
  /** gains only */
  pos: '#138a4a',
  /** losses and danger only */
  neg: '#d71921',
  negBg: 'rgba(215,25,33,0.07)',
  negLine: 'rgba(215,25,33,0.3)',
  warn: '#b25e00',
  /** the primary surface (ink pills, the active switch); QDAY's black */
  surface: '#0c0c0c',
  /** the hover/press accent of the primary surface */
  red: '#d71921',
  /** text and icons ON the primary surface */
  ink: '#ffffff'
}
/** Inter Tight for text (r, m, s, b), Doto for big numbers and headlines (dot), Geist Mono for labels (mono). */
export const F = { r: 'InterTight_400Regular', m: 'InterTight_500Medium', s: 'InterTight_600SemiBold', b: 'InterTight_700Bold', dot: 'Doto_700Bold', mono: 'GeistMono_500Medium' }
export const PAD = 20
/** Settings, Display size: text, icons and coin logos grow by this factor (set from the store on every render). */
let SCALE = 1
export const setScale = (z: number) => (SCALE = z >= 1 && z <= 1.5 ? z : 1)
export const sc = (n: number) => Math.round(n * SCALE * 10) / 10

/** Text in Inter Tight (or Doto / Geist Mono). Custom fonts on Android ignore fontWeight, so the weight is a family. */
export function T({ w = 'r', style, ...p }: TextProps & { w?: keyof typeof F; style?: TextStyle | TextStyle[] | any }) {
  const base = StyleSheet.flatten([{ fontFamily: F[w], color: C.text, fontSize: 15, includeFontPadding: false }, style]) as TextStyle
  const f: TextStyle = SCALE === 1 ? base : { ...base, fontSize: sc(base.fontSize || 15), lineHeight: base.lineHeight ? sc(base.lineHeight) : undefined }
  return <Text {...p} style={f} />
}

const ICONS: Record<string, LucideIcon> = {
  send: ArrowUpRight,
  receive: ArrowDownLeft,
  swap: ArrowLeftRight,
  home: House,
  layers: Layers,
  clock: History,
  gear: Settings,
  copy: Copy,
  check: Check,
  back: ChevronLeft,
  next: ChevronRight,
  external: ExternalLink,
  x: X,
  shield: ShieldCheck,
  alert: TriangleAlert,
  globe: Globe,
  book: BookUser,
  key: KeyRound,
  finger: Fingerprint,
  trash: Trash2,
  flip: ArrowUpDown,
  down: ChevronDown,
  dots: Ellipsis,
  eye: Eye,
  eyeOff: EyeOff,
  pencil: Pencil,
  plus: Plus,
  star: Star,
  download: Download,
  plug: Plug,
  refresh: RotateCw,
  info: Info,
  lock: Lock,
  zoom: ZoomIn,
  network: Network,
  images: Images,
  words: ListOrdered,
  card: CreditCard,
  chart: ChartLine,
  search: Search,
  expand: Maximize,
  atom: Atom
}
export type IconName = 'send' | 'receive' | 'swap' | 'home' | 'layers' | 'clock' | 'gear' | 'copy' | 'check' | 'back' | 'next' | 'external' | 'x' | 'shield' | 'alert' | 'globe' | 'book' | 'key' | 'finger' | 'trash' | 'flip' | 'down' | 'dots' | 'eye' | 'eyeOff' | 'pencil' | 'plus' | 'star' | 'download' | 'plug' | 'refresh' | 'info' | 'lock' | 'zoom' | 'network' | 'images' | 'words' | 'card' | 'chart' | 'search' | 'expand' | 'atom'
export function Icon({ name, size = 20, color = C.text2, weight = 'regular' }: { name: IconName; size?: number; color?: string; weight?: 'regular' | 'bold' | 'fill' }) {
  const I = ICONS[name]
  return <I size={sc(size)} color={color} strokeWidth={weight === 'regular' ? 1.75 : 2.4} />
}

/** Brushed metal fill for discs, buttons and switches. With `w`/`h` it is drawn at that exact size (discs,
 *  switches: Android does not clip SVG to rounded corners, so the shape itself must be exact); without them
 *  it measures its parent (buttons of any width). */
export function Metal({ r, w, h }: { r: number; w?: number; h?: number }) {
  if (w && h)
    return (
      <View style={[StyleSheet.absoluteFill, { width: w, height: h }]} pointerEvents="none">
        <MetalSvg w={w} h={h} r={r} />
      </View>
    )
  return <MeasuredMetal r={r} />
}
function MeasuredMetal({ r }: { r: number }) {
  const [size, setSize] = useState<{ w: number; h: number } | null>(null)
  return (
    <View style={StyleSheet.absoluteFill} onLayout={(e) => setSize({ w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height })} pointerEvents="none">
      {size ? <MetalSvg w={size.w} h={size.h} r={r} /> : null}
    </View>
  )
}
/** The primary surface: QDAY's solid ink, drawn as an SVG so the rounded shape stays exact on Android. */
function MetalSvg({ w, h, r }: { w: number; h: number; r: number }) {
  return (
    <Svg width="100%" height="100%">
      {/* the whole view, not w×h: the view can come out a few pixels smaller than measured and cut the bottom edge */}
      <Rect x="0" y="0" width="100%" height="100%" rx={r} ry={r} fill={C.surface} />
    </Svg>
  )
}

/** Screen background: plain white paper. */
export function Backdrop({ children }: { children: ReactNode }) {
  return <View style={{ flex: 1, backgroundColor: C.bg }}>{children}</View>
}

export function Btn({ title, onPress, primary, danger, disabled, small, icon }: { title: string; onPress: () => void; primary?: boolean; danger?: boolean; disabled?: boolean; small?: boolean; icon?: IconName }) {
  const h = sc(small ? 36 : 52)
  const color = primary ? C.ink : danger ? C.neg : C.text
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      style={({ pressed }) => [st.btn, { height: h, borderRadius: h / 2 }, primary && { backgroundColor: pressed ? C.red : C.surface }, !primary && { borderWidth: 1, borderColor: danger ? C.negLine : C.line2 }, small && { paddingHorizontal: 14 }, disabled && { opacity: 0.38 }, pressed && { transform: [{ scale: 0.97 }] }]}
    >
      {icon ? <Icon name={icon} size={small ? 15 : 17} color={color} weight={primary ? 'bold' : 'regular'} /> : null}
      {/* Geist Mono capitals sit a little high in their line box: 0.07em down puts them in the middle */}
      <T w="mono" style={{ color, fontSize: small ? 11.5 : 12.5, letterSpacing: 0.8, textTransform: 'uppercase', transform: [{ translateY: sc(small ? 0.8 : 0.9) }] }}>
        {title}
      </T>
    </Pressable>
  )
}

/** Metal capsule with a label under it (Send, Receive, Swap). The row gives every action the same share of
 *  the width, so the outer capsules sit on the content edges and a label never runs past its capsule. */
export function Action({ icon, label, onPress }: { icon: IconName; label: string; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} style={st.action}>
      {({ pressed }) => (
        <>
          <View style={[st.capsule, { backgroundColor: pressed ? C.red : C.surface }, pressed && { transform: [{ scale: 0.96 }] }]}>
            <Icon name={icon} size={21} color={C.ink} weight="bold" />
          </View>
          <T w="mono" numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75} style={{ color: C.text2, fontSize: 11.5, letterSpacing: 0.7, textTransform: 'uppercase', textAlign: 'center' }}>
            {label}
          </T>
        </>
      )}
    </Pressable>
  )
}
/** The row for Action: equal columns across the full width. */
export const Actions = ({ children, style }: { children: React.ReactNode; style?: ViewStyle }) => <View style={[{ flexDirection: 'row', gap: 10 }, style]}>{children}</View>

export function Toggle({ on, onPress }: { on: boolean; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} hitSlop={10} style={[st.toggle, !on && { backgroundColor: C.raise2 }]}>
      {on ? <Metal r={13} w={44} h={26} /> : null}
      <View style={[st.knob, { backgroundColor: '#ffffff', elevation: 1 }, on ? { left: 19 } : { left: 3 }]} />
    </Pressable>
  )
}

export const Input = (p: React.ComponentProps<typeof TextInput>) => <TextInput placeholderTextColor={C.text3} autoCapitalize="none" autoCorrect={false} selectionColor="rgba(215,25,33,0.35)" cursorColor={C.text} {...p} style={[st.input, { height: sc(52), fontSize: sc(15.5) }, p.style]} />

/** A line of guidance; only a blocking problem gets a tinted background. */
export function Note({ text, level = 'info' }: { text: string; level?: string }) {
  const color = level === 'block' ? C.neg : level === 'warn' ? C.warn : level === 'ok' ? C.pos : C.text2
  const icon: IconName = level === 'ok' ? 'check' : level === 'info' ? 'shield' : 'alert'
  return (
    <View style={[{ flexDirection: 'row', gap: 9, alignItems: 'flex-start' }, level === 'block' && { backgroundColor: C.negBg, borderWidth: 1, borderColor: C.negLine, padding: 12, borderRadius: 14 }]}>
      <View style={{ marginTop: 1 }}>
        <Icon name={icon} size={17} color={level === 'block' ? C.neg : level === 'info' ? C.text3 : color} />
      </View>
      <T style={{ color, fontSize: 13.5, lineHeight: 19, flex: 1 }}>{text}</T>
    </View>
  )
}

const LOGOS: Record<string, any> = {
  solana: require('../assets/logos/solana.png'),
  ethereum: require('../assets/logos/ethereum.png'),
  arbitrum: require('../assets/logos/arbitrum.png'),
  base: require('../assets/logos/base.png'),
  bnb: require('../assets/logos/bnb.png'),
  polygon: require('../assets/logos/polygon.png'),
  optimism: require('../assets/logos/optimism.png'),
  avalanche: require('../assets/logos/avalanche.png'),
  bitcoin: require('../assets/logos/bitcoin.png'),
  ton: require('../assets/logos/ton.png'),
  tron: require('../assets/logos/tron.png'),
  zcash: require('../assets/logos/zcash.png'),
  hyperevm: require('../assets/logos/hyperevm.png'),
  gnosis: require('../assets/logos/gnosis.png'),
  usdc: require('../assets/logos/usdc.png'),
  usdt: require('../assets/logos/usdt.png'),
  weth: require('../assets/logos/weth.png')
}
const SYMBOL: Record<string, string> = { SOL: 'solana', ETH: 'ethereum', WETH: 'weth', USDC: 'usdc', USDT: 'usdt', BNB: 'bnb', tBNB: 'bnb', POL: 'polygon', AVAX: 'avalanche', BTC: 'bitcoin', TON: 'ton', TRX: 'tron', ZEC: 'zcash', HYPE: 'hyperevm', WHYPE: 'hyperevm', xDAI: 'gnosis', 'USDC.e': 'usdc' }
const EVM_LOGO: Record<number, string> = { 1: 'ethereum', 11155111: 'ethereum', 42161: 'arbitrum', 421614: 'arbitrum', 8453: 'base', 84532: 'base', 56: 'bnb', 97: 'bnb', 137: 'polygon', 80002: 'polygon', 10: 'optimism', 11155420: 'optimism', 43114: 'avalanche', 43113: 'avalanche', 999: 'hyperevm', 998: 'hyperevm', 100: 'gnosis' }
export const chainLogo = (chain: string, chainId?: number) => (chain === 'evm' ? EVM_LOGO[chainId || 1] : chain === 'solana' ? 'solana' : chain === 'bitcoin' ? 'bitcoin' : chain)
export const logo = (name?: string) => (name ? LOGOS[name] : undefined)
export const NETWORK_LOGOS = ['solana', 'ethereum', 'bitcoin', 'tron', 'ton', 'zcash', 'hyperevm', 'bnb', 'base', 'arbitrum', 'polygon', 'optimism', 'avalanche', 'gnosis']

/** A logo for this symbol ships with the app (BTC, ETH, SOL, HYPE…). */
export const hasLogo = (symbol: string) => !!LOGOS[SYMBOL[symbol]]

export function TokenIcon({ symbol, icon, alt, chain, chainId, size: base = 40, badge = true }: { symbol: string; icon?: string; alt?: string; chain?: string; chainId?: number; size?: number; badge?: boolean }) {
  const size = sc(base)
  // the logo through the image proxy, then the original link, then `alt` (a protocol's logo for its receipt
  // token) the same two ways, then the first letter
  const [stage, setStage] = useState(0)
  useEffect(() => setStage(0), [icon, alt])
  const pics = [icon, alt].filter(Boolean) as string[]
  const pic = pics[stage >> 1]
  const remote = pic ? (stage % 2 === 0 ? iconUrl(pic, Math.round(size * 2)) || rawIconUrl(pic) : rawIconUrl(pic)) : undefined
  const own = chain ? chainLogo(chain, chainId) : undefined
  const src = LOGOS[SYMBOL[symbol]]
  const showBadge = badge && own && LOGOS[own] && own !== SYMBOL[symbol]
  const b = Math.round(size * 0.44)
  return (
    <View style={{ width: size, height: size }}>
      {src ? (
        <Image source={src} style={{ width: size, height: size, borderRadius: size / 2 }} />
      ) : remote ? (
        <Image source={{ uri: remote }} onError={() => setStage((x) => x + 1)} style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: C.raise2 }} />
      ) : (
        <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: C.raise2, alignItems: 'center', justifyContent: 'center' }}>
          <T w="s" style={{ color: C.text2 }}>
            {symbol.slice(0, 1)}
          </T>
        </View>
      )}
      {showBadge ? <Image source={LOGOS[own!]} style={{ position: 'absolute', right: -3, bottom: -3, width: b, height: b, borderRadius: b / 2, borderWidth: 2, borderColor: C.bg }} /> : null}
    </View>
  )
}

/** Overlapping logos of the covered networks with a counter. */
export function Networks({ show = 5, size = 22 }: { show?: number; size?: number }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center' }}>
      {NETWORK_LOGOS.slice(0, show).map((n, i) => (
        <Image key={n} source={LOGOS[n]} style={{ width: sc(size), height: sc(size), borderRadius: sc(size) / 2, marginLeft: i ? -4 : 0 }} />
      ))}
      <T w="s" style={{ fontSize: 12.5, color: C.text3, marginLeft: 7 }}>
        +{NETWORK_LOGOS.length - show}
      </T>
    </View>
  )
}

/** The QDAY mark: five squares in a plus, the dot-matrix period of the QDAY site (same geometry as its PlusMark). */
export const Mark = ({ size = 26, color = C.surface }: { size?: number; color?: string }) => {
  const c = size / 3
  const s = c * 0.76
  const o = (c - s) / 2
  return (
    <Svg width={size} height={size}>
      {[[1, 0], [0, 1], [1, 1], [2, 1], [1, 2]].map(([x, y]) => (
        <Rect key={`${x}${y}`} x={x * c + o} y={y * c + o} width={s} height={s} fill={color} />
      ))}
    </Svg>
  )
}

export function Qr({ text, size = 220 }: { text: string; size?: number }) {
  const { data, size: n } = encode(text, { border: 2, ecc: 'Q' })
  const c = size / n
  let d = ''
  data.forEach((row: boolean[], y: number) => row.forEach((on, x) => on && (d += `M${x * c} ${y * c}h${c + 0.25}v${c + 0.25}h-${c + 0.25}z`)))
  return (
    <Svg width={size} height={size}>
      <Rect width={size} height={size} rx={20} fill="#ffffff" />
      <Path d={d} fill={C.text} />
    </Svg>
  )
}

/** Address in groups of four; the first 8 and last 6 characters bright, the middle dimmed (look-alikes copy the ends). */
export function Groups({ a, center, right }: { a: string; center?: boolean; right?: boolean }) {
  const parts = a.match(/.{1,4}/g) || []
  let pos = 0
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 8, justifyContent: center ? 'center' : right ? 'flex-end' : 'flex-start' }}>
      {parts.map((g, i) => {
        const start = pos
        pos += g.length
        const head = Math.max(0, Math.min(g.length, 8 - start))
        const tail = Math.max(0, Math.min(g.length, pos - (a.length - 6)))
        return (
          <T key={i} style={{ fontSize: 15, letterSpacing: 0.3, lineHeight: 23 }}>
            {g.slice(0, head)}
            <T style={{ fontSize: 15, letterSpacing: 0.3, color: C.text3 }}>{g.slice(head, g.length - tail)}</T>
            {tail ? g.slice(g.length - tail) : ''}
          </T>
        )
      })}
    </View>
  )
}

export const Hairline = () => <View style={{ height: StyleSheet.hairlineWidth, backgroundColor: C.line2 }} />

export const st = StyleSheet.create({
  btn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, paddingHorizontal: 18, overflow: 'hidden' },
  action: { flex: 1, minWidth: 0, gap: 8 },
  capsule: { height: 50, borderRadius: 25, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  toggle: { width: 44, height: 26, borderRadius: 13, overflow: 'hidden' },
  knob: { position: 'absolute', top: 3, width: 20, height: 20, borderRadius: 10 },
  input: { minHeight: 52, backgroundColor: C.well, borderWidth: 1, borderColor: C.wellLine, borderRadius: 14, paddingHorizontal: 15, height: 52, color: C.text, fontSize: 15.5, fontFamily: F.r },
  well: { backgroundColor: C.well, borderWidth: 1, borderColor: C.wellLine, borderRadius: 18, paddingHorizontal: 16 }
})

/**
 * Height of the on-screen keyboard. The app draws edge to edge, so Android no longer shrinks the window for the
 * keyboard (adjustResize does nothing): screens add this below their bottom button themselves.
 */
export function useKeyboardInset() {
  const [h, setH] = useState(0)
  useEffect(() => {
    const show = Keyboard.addListener('keyboardDidShow', (e) => {
      // the reported height leaves out the navigation bar under the keyboard; the keyboard's top edge does not
      const { height, screenY } = e.endCoordinates
      setH(Math.max(height, screenY > 0 ? Dimensions.get('screen').height - screenY : 0))
    })
    const hide = Keyboard.addListener('keyboardDidHide', () => setH(0))
    return () => (show.remove(), hide.remove())
  }, [])
  return h
}

/** A dropdown option; `icon` is a picture next to the label (a network's logo), in the list and on the button. */
export interface DropdownOption<V> {
  value: V
  label: string
  icon?: ImageSourcePropType
}
/** The option's picture; in a list with pictures, an option without one gets its first letter in a circle. */
function OptionIcon({ o, size }: { o: { label: string; icon?: ImageSourcePropType }; size: number }) {
  if (o.icon) return <Image source={o.icon} style={{ width: size, height: size, borderRadius: size / 2 }} />
  return (
    <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: C.raise2, alignItems: 'center', justifyContent: 'center' }}>
      <T w="s" style={{ color: C.text2, fontSize: 10.5 }}>
        {o.label.slice(0, 1).toUpperCase()}
      </T>
    </View>
  )
}

/**
 * Own dropdown (the system picker cannot be styled). The list opens over the screen next to the button, below it or,
 * when there is no room, above it; nothing under it moves. A tap anywhere else or Back closes it.
 */
export function Dropdown<V extends string | number>({ value, options, onChange, minWidth = 160 }: { value: V; options: DropdownOption<V>[]; onChange: (v: V) => void; minWidth?: number }) {
  const anchor = useRef<ComponentRef<typeof View>>(null)
  const [at, setAt] = useState<{ x: number; y: number; w: number; h: number } | null>(null)
  const cur = options.find((o) => o.value === value)
  const icons = options.some((o) => o.icon)
  const ico = sc(20)
  // the modal covers the whole screen (edge to edge), the same frame measureInWindow reports in
  const screen = Dimensions.get('screen')
  const menuH = Math.min(options.length * sc(40) + 14, screen.height * 0.6)
  const below = !at || at.y + at.h + 6 + menuH < screen.height - 40
  return (
    <View style={{ alignItems: 'flex-end' }}>
      <Pressable
        ref={anchor}
        collapsable={false}
        onPress={() => anchor.current?.measureInWindow((x, y, w, h) => setAt({ x, y, w, h }))}
        style={({ pressed }) => [{ flexDirection: 'row', alignItems: 'center', gap: 8, height: sc(38), paddingLeft: icons && cur ? 8 : 14, paddingRight: 12, borderRadius: 19, backgroundColor: C.well, borderWidth: 1, borderColor: at ? C.line2 : C.wellLine }, pressed && { opacity: 0.8 }]}
      >
        {icons && cur ? <OptionIcon o={cur} size={ico} /> : null}
        <T w="s" style={{ fontSize: 14 }}>
          {cur?.label}
        </T>
        <Icon name="down" size={13} color={C.text2} weight="bold" />
      </Pressable>
      <Modal visible={!!at} transparent animationType="none" statusBarTranslucent navigationBarTranslucent onRequestClose={() => setAt(null)}>
        <Pressable style={StyleSheet.absoluteFill} onPress={() => setAt(null)} />
        {at ? (
          <View
            style={[
              { position: 'absolute', right: Math.max(8, screen.width - at.x - at.w), minWidth: Math.max(minWidth, at.w), maxWidth: screen.width - 16, maxHeight: menuH, padding: 6, borderRadius: 16, backgroundColor: C.bg, borderWidth: 1, borderColor: C.line2, elevation: 12 },
              below ? { top: at.y + at.h + 6 } : { bottom: screen.height - at.y + 6 }
            ]}
          >
            <ScrollView bounces={false} showsVerticalScrollIndicator={false}>
              {options.map((o) => (
                <Pressable key={String(o.value)} onPress={() => (setAt(null), onChange(o.value))} style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10, paddingVertical: 9, paddingHorizontal: 10, borderRadius: 10, backgroundColor: o.value === value || pressed ? C.raise2 : 'transparent' })}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, flexShrink: 1 }}>
                    {icons ? <OptionIcon o={o} size={ico} /> : null}
                    <T w="m" style={{ color: o.value === value ? C.text : C.text2 }}>
                      {o.label}
                    </T>
                  </View>
                  {o.value === value ? <Icon name="check" size={15} color={C.text} weight="bold" /> : null}
                </Pressable>
              ))}
            </ScrollView>
          </View>
        ) : null}
      </Modal>
    </View>
  )
}
