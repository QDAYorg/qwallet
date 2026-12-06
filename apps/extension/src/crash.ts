// Error reports, opt-in: Settings → About → «Send error reports», off by default. Nothing is sent
// while it is off. A report holds the error text and stack, the extension version, the OS and Chrome version;
// addresses, keys, amounts and recovery words are cut out before it leaves (core/crash.ts), and again on the
// server. The service worker installs this directly; the popup and the side panel load it on the first error.
import { crashFrom, crashSender, type CrashReport } from '@qwallet/core/crash'
import { CRASH_ENDPOINT, crashReportsOn } from './crash-setting'

async function post(r: CrashReport) {
  const res = await fetch(CRASH_ENDPOINT, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(r), keepalive: true })
  if (!res.ok && res.status !== 429) throw new Error('HTTP ' + res.status)
}
const send = crashSender({ enabled: crashReportsOn, post })

function os() {
  const ua = navigator.userAgent
  const p = /Windows/.test(ua) ? 'Windows' : /CrOS/.test(ua) ? 'ChromeOS' : /Mac OS X/.test(ua) ? 'macOS' : /Android/.test(ua) ? 'Android' : /Linux/.test(ua) ? 'Linux' : 'other OS'
  return `${p}, Chrome ${/Chrome\/(\d+)/.exec(ua)?.[1] ?? '?'}`
}

/** An error worth knowing about; `where` is popup, panel, worker or caught:<place>. Resolves to whether it was sent. */
export function reportError(e: unknown, where: string): Promise<boolean> {
  return send(crashFrom(e, { platform: 'extension', version: chrome.runtime.getManifest().version, os: os(), where }))
}

/** Uncaught errors and unhandled rejections of the service worker (listeners must be added at the top level). */
export function installCrashReports(where: 'worker' | 'popup' | 'panel') {
  if (typeof addEventListener !== 'function') return // tests run the worker in Node
  addEventListener('error', (ev) => void reportError((ev as ErrorEvent).error ?? (ev as ErrorEvent).message, where))
  addEventListener('unhandledrejection', (ev) => void reportError((ev as PromiseRejectionEvent).reason, where))
}
