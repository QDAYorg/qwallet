// Error reports, opt-in: the «Send error reports» switch in Settings, About, off by default. Nothing is sent
// while it is off. A report holds the error text and stack, the app version, the Android version and the phone
// model; addresses, keys, amounts and recovery words are cut out before it leaves (core/crash.ts), and again on
// the server. The endpoint is in crash.config.json.
import AsyncStorage from '@react-native-async-storage/async-storage'
import { Platform } from 'react-native'
import { cleanReport, crashFrom, crashSender, type CrashReport } from '@qwallet/core/crash'
import config from '../crash.config.json'
import { appVersion } from './update'

const ENDPOINT = process.env.EXPO_PUBLIC_CRASH_URL || config.endpoint
/** reports can be sent at all (an https endpoint is configured) */
export const crashReportsAvailable = /^https:\/\/\S+$/.test(ENDPOINT)

const KEY = 'qwallet.crash.on'
const PENDING = 'qwallet.crash.pending'
let on: boolean | null = null
export async function crashReportsOn(): Promise<boolean> {
  on ??= (await AsyncStorage.getItem(KEY).catch(() => null)) === '1'
  return on && crashReportsAvailable
}
export async function setCrashReports(v: boolean) {
  on = v
  await AsyncStorage.setItem(KEY, v ? '1' : '0').catch(() => undefined)
  if (!v) await AsyncStorage.removeItem(PENDING).catch(() => undefined)
}

async function post(r: CrashReport) {
  const ctl = new AbortController()
  const t = setTimeout(() => ctl.abort(), 8000)
  try {
    const res = await fetch(ENDPOINT, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(r), signal: ctl.signal })
    if (!res.ok && res.status !== 429) throw new Error('HTTP ' + res.status)
  } finally {
    clearTimeout(t)
  }
}
const send = crashSender({ enabled: crashReportsOn, post })

async function about(where: string, fatal: boolean) {
  const c = (Platform.constants || {}) as { Release?: string; Manufacturer?: string; Brand?: string; Model?: string }
  const v = await appVersion().catch(() => ({ name: '' }))
  return { platform: 'android' as const, version: v.name || '?', os: `Android ${c.Release ?? Platform.Version}`, device: [c.Manufacturer ?? c.Brand, c.Model].filter(Boolean).join(' '), where, fatal }
}

/** An error the app caught and survived (a screen that failed to draw): sent when reports are on. */
export async function reportCaught(e: unknown, where: string) {
  return send(crashFrom(e, await about('caught:' + where, false)))
}

let installed = false
/**
 * The global JS error handler. A fatal error closes the app, so its report is saved first and sent now or, if
 * the app closes before that, on the next start. React Native's own handler runs after, as before.
 */
export function installCrashHandler() {
  const EU = (globalThis as any).ErrorUtils
  if (installed || !EU?.setGlobalHandler) return
  installed = true
  const prev = EU.getGlobalHandler?.()
  EU.setGlobalHandler((e: unknown, isFatal?: boolean) => {
    const done = (async () => {
      if (!(await crashReportsOn())) return
      const r = crashFrom(e, await about('js', !!isFatal))
      if (!r) return
      if (isFatal) await AsyncStorage.setItem(PENDING, JSON.stringify(r)).catch(() => undefined)
      if ((await send(r)) && isFatal) await AsyncStorage.removeItem(PENDING).catch(() => undefined)
    })().catch(() => undefined)
    // give the report a moment before the app closes; a non-fatal error goes on at once
    if (isFatal) void Promise.race([done, new Promise((r) => setTimeout(r, 1500))]).then(() => prev?.(e, isFatal))
    else prev?.(e, isFatal)
  })
  // the report a crash saved last time
  void (async () => {
    const raw = await AsyncStorage.getItem(PENDING).catch(() => null)
    if (!raw) return
    await AsyncStorage.removeItem(PENDING).catch(() => undefined)
    let saved: unknown
    try {
      saved = JSON.parse(raw)
    } catch {
      return
    }
    await send(cleanReport(saved))
  })()
}
