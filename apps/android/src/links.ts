// Explorer links (a transaction, an address, a token, a validator) open in the app's own browser, not the phone's:
// the «Browser» tab shows the page, and Android back from its first page returns to the screen the link was on.
// Only https pages. The browser checks every page it loads against the phishing list, and a page opened this way
// gets nothing more than any other site: no connection is made, the site still has to ask and the person approves.

type Opener = (url: string) => void
let opener: Opener | null = null

/** The home screen takes the links while it is shown. Returns the way to stop. */
export function setLinkOpener(f: Opener) {
  opener = f
  return () => {
    if (opener === f) opener = null
  }
}

/** The address as the browser may open it, or null: https with a host, no name or password before the host, no
 *  spaces or control characters. */
export function inAppUrl(url: unknown): string | null {
  if (typeof url !== 'string') return null
  const t = url.trim()
  // the part before the path: with a "name@" in it the page is on another host than the link seems to name
  const m = /^https:\/\/([^/\\?#]*)/i.exec(t)
  if (!m || !m[1] || m[1].includes('@') || /[\s\u0000-\u001f\u007f]/.test(t)) return null
  try {
    const u = new URL(t)
    return u.protocol === 'https:' && u.hostname ? t : null
  } catch {
    return null
  }
}

/** Opens an explorer page in the app's browser. False, and nothing opens, for anything but an https page. */
export function openInApp(url: string | undefined): boolean {
  const u = inAppUrl(url)
  if (!u || !opener) return false
  opener(u)
  return true
}
