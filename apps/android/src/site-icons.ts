// Sites' own icons for the browser's tab list, start page and the connected sites list. The page draws its icon
// itself while it is open in the browser (a small PNG, the injected script in browser.tsx) and the app keeps that
// picture: nothing is fetched from the site afterwards, so showing the list later tells no site the wallet is open.
// The request sheet never uses them: there a site of unknown name gets a neutral letter (browser.tsx Favicon).
import AsyncStorage from '@react-native-async-storage/async-storage'
import { useEffect, useState } from 'react'

const KEY = 'qwallet.browser.icons'
/** sites kept, the most recently seen ones */
export const MAX_ICONS = 48
/** a 96 px PNG of a logo is 5-30 KB as text; anything bigger is not a logo */
export const MAX_ICON_CHARS = 48_000

export type Icons = Record<string, { i: string; at: number }>

/** The key of a site's icon: its host without www., https only. */
export const iconHost = (url: string) => {
  try {
    const u = new URL(url)
    return u.protocol === 'https:' ? u.hostname.toLowerCase().replace(/^www\./, '') : ''
  } catch {
    return ''
  }
}
/** A picture the page drew for itself: a PNG data URL of a sane size, nothing else (no address to load from). */
export const isIconData = (v: unknown): v is string => typeof v === 'string' && v.length <= MAX_ICON_CHARS && /^data:image\/png;base64,[A-Za-z0-9+/]{16,}={0,2}$/.test(v)
/** The newest `max` icons. */
export function keepNewest(icons: Icons, max = MAX_ICONS): Icons {
  const list = Object.entries(icons)
  if (list.length <= max) return icons
  return Object.fromEntries(list.sort((a, b) => b[1].at - a[1].at).slice(0, max))
}

let mem: Icons = {}
let loaded: Promise<void> | null = null
const subs = new Set<() => void>()
const tell = () => subs.forEach((f) => f())

/** Reads the kept icons once per app run. */
export function loadIcons(): Promise<void> {
  if (!loaded)
    loaded = AsyncStorage.getItem(KEY)
      .then((v) => {
        const all = JSON.parse(v || '{}') as Icons
        mem = Object.fromEntries(Object.entries(all).filter(([h, e]) => h && e && isIconData(e.i) && typeof e.at === 'number'))
        tell()
      })
      .catch(() => undefined)
  return loaded
}
/** The kept icon of a site (by any of its addresses), if the page has drawn one. */
export const pageIcon = (url: string): string | undefined => mem[iconHost(url)]?.i

let saving: ReturnType<typeof setTimeout> | null = null
/**
 * Keeps the icon a page drew for itself. Only a PNG data URL for an https site is taken; the same picture again
 * changes nothing on disk unless it is a day old (that keeps it among the newest).
 */
export async function saveIcon(url: string, data: unknown, now = Date.now()): Promise<boolean> {
  const host = iconHost(url)
  if (!host || !isIconData(data)) return false
  await loadIcons()
  const was = mem[host]
  if (was?.i === data && now - was.at < 86_400_000) return false
  mem = keepNewest({ ...mem, [host]: { i: data, at: now } })
  tell()
  if (saving) clearTimeout(saving)
  saving = setTimeout(() => {
    saving = null
    void AsyncStorage.setItem(KEY, JSON.stringify(mem)).catch(() => undefined)
  }, 1500)
  return true
}

/** Re-renders the caller when an icon arrives. */
export function useSiteIcons() {
  const [, setN] = useState(0)
  useEffect(() => {
    const f = () => setN((n) => n + 1)
    subs.add(f)
    void loadIcons()
    return () => void subs.delete(f)
  }, [])
}
