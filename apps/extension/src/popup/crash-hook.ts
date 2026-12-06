// Uncaught errors of the popup and the side panel: the sender (and the scrubbing code) loads only when one happens,
// and sends only when Settings → About → «Send error reports» is on.
export function installCrashReports(where: 'popup' | 'panel') {
  const report = (e: unknown) => void import('../crash').then((m) => m.reportError(e, where)).catch(() => undefined)
  addEventListener('error', (ev) => report(ev.error ?? ev.message))
  addEventListener('unhandledrejection', (ev) => report(ev.reason))
}
