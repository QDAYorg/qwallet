// In-app updates without a store. At start and then once a day the app reads the signed manifest; when it
// promises a newer version, a banner offers it. The APK is downloaded and checked natively (SHA-256, package,
// version, this app's signing key) and handed to Android's installer, which asks the user and checks the
// signature once more. Off until update.config.json has the manifest address and the update key.
import AsyncStorage from '@react-native-async-storage/async-storage'
import { useEffect, useState } from 'react'
import { AppState, NativeModules } from 'react-native'
import config from '../update.config.json'
import { UpdateError, manifestUrls, pickUpdate, verifyManifest, type UpdateChannel, type UpdateInfo } from './update-check'

interface Native {
  appVersion(): Promise<{ name: string; code: number }>
  download(url: string, sha256: string, versionCode: number): Promise<string>
  canInstall(): Promise<boolean>
  openInstallSettings(): Promise<null>
  /** 'session': PackageInstaller took it (no system question); 'screen': Android's installer screen opened */
  install(path: string): Promise<'session' | 'screen'>
  /** installing, confirm, done or failed:<reason> */
  installStatus?(): Promise<string>
}
const native = NativeModules.QWalletUpdate as Native | undefined
// test builds may point at a local server and a test key; release builds take update.config.json
const MANIFEST = process.env.EXPO_PUBLIC_UPDATE_URL || config.manifestUrl
const KEY = process.env.EXPO_PUBLIC_UPDATE_KEY || config.publicKey
const LOCAL = /^http:\/\/(localhost|127\.0\.0\.1):\d+\//.test(MANIFEST)
export const updatesOn = !!native && (/^https:\/\//.test(MANIFEST) || LOCAL) && /^[0-9a-f]{64}$/i.test(KEY)

export type UpdateState =
  | { phase: 'none'; checked?: number; error?: string }
  | { phase: 'ready' | 'loading' | 'permission' | 'installing'; info: UpdateInfo; error?: string }

let state: UpdateState = { phase: 'none' }
let hidden = false
const watchers = new Set<() => void>()
const set = (s: UpdateState) => ((state = s), watchers.forEach((f) => f()))
let version: { name: string; code: number } | null = null
export async function appVersion() {
  if (!version) version = native ? await native.appVersion().catch(() => ({ name: '', code: 0 })) : { name: '', code: 0 }
  return version
}

const DAY = 86_400_000
const CHECKED = 'qwallet.update.checkedAt'

const CHANNEL = 'qwallet.update.channel'
let channel: UpdateChannel | null = null
/** stable unless the user turned on Settings → Beta versions */
export async function updateChannel(): Promise<UpdateChannel> {
  channel ??= (await AsyncStorage.getItem(CHANNEL).catch(() => null)) === 'beta' ? 'beta' : 'stable'
  return channel
}
/** Switches the channel and checks again at once. Going back to stable never installs an older version. */
export async function setUpdateChannel(c: UpdateChannel) {
  channel = c
  await AsyncStorage.setItem(CHANNEL, c).catch(() => undefined)
  await running?.catch(() => undefined)
  if (state.phase === 'ready') set({ phase: 'none' })
  return checkUpdate(true)
}
let running: Promise<void> | null = null
/** Reads the manifest. Without `force`, at most once a day. */
export function checkUpdate(force = false): Promise<void> {
  if (!updatesOn) return Promise.resolve()
  if (force) hidden = false
  if (running) return running
  running = (async () => {
    try {
      if (!force) {
        const at = Number(await AsyncStorage.getItem(CHECKED).catch(() => 0)) || 0
        if (Date.now() - at < DAY && state.phase === 'none' && state.checked) return
      }
      const v = await appVersion()
      const found = await Promise.all(
        manifestUrls(MANIFEST, await updateChannel()).map(async (m) => {
          const ctl = new AbortController()
          const t = setTimeout(() => ctl.abort(), 12_000)
          const r = await fetch(m.url + (m.url.includes('?') ? '&' : '?') + 't=' + Date.now(), { signal: ctl.signal, headers: { 'cache-control': 'no-cache' } }).finally(() => clearTimeout(t))
          // no beta published yet: the stable manifest decides
          if (m.beta && r.status === 404) return { info: null, beta: true }
          if (!r.ok) throw new UpdateError(`The update server replied ${r.status}`)
          return { info: verifyManifest(await r.text(), KEY, v.code, LOCAL), beta: m.beta }
        })
      )
      const info = pickUpdate(found)
      void AsyncStorage.setItem(CHECKED, String(Date.now())).catch(() => undefined)
      if (state.phase === 'loading' || state.phase === 'permission' || state.phase === 'installing') return
      set(info ? { phase: 'ready', info } : { phase: 'none', checked: Date.now() })
    } catch (e) {
      // a failed check only shows where the user asked for it (Settings); the banner stays quiet
      if (state.phase === 'none') set({ phase: 'none', checked: state.checked, error: e instanceof UpdateError ? e.message : 'Could not check for updates. Check your internet connection.' })
    } finally {
      running = null
    }
  })()
  return running
}

const NATIVE_ERRORS: Record<string, string> = {
  E_HASH: 'The update file is damaged or was swapped: the checksum does not match. Nothing was installed.',
  E_SIGNER: 'The file is signed with a different key. Nothing was installed.',
  E_PACKAGE: 'The file does not match the update description. Nothing was installed.',
  E_VERSION: 'The file does not match the update description. Nothing was installed.',
  E_APK: 'The downloaded file does not look like an app. Nothing was installed.'
}
/** Downloads, checks and opens Android's installer. The first time Android asks to allow installing from
 *  QWallet; after the user allows it and comes back, installation continues by itself. */
export async function installUpdate() {
  if (!native || (state.phase !== 'ready' && state.phase !== 'permission')) return
  const info = state.info
  set({ phase: 'loading', info })
  try {
    const path = await native.download(info.url, info.sha256, info.code)
    if (!(await native.canInstall())) {
      pendingPath = path
      set({ phase: 'permission', info })
      await native.openInstallSettings()
      return
    }
    await install(path, info)
  } catch (e: any) {
    const msg = String(e?.message || e)
    set({ phase: 'ready', info, error: NATIVE_ERRORS[msg] || 'Could not download the update. Check your internet connection and try again.' })
  }
}
let pendingPath = ''

/** Hands the checked file to Android. With a PackageInstaller session there is no system question: Android
 *  installs it and closes the app, which opens as the new version next time. */
async function install(path: string, info: UpdateInfo) {
  const how = await native!.install(path)
  set(how === 'session' ? { phase: 'installing', info } : { phase: 'ready', info })
  if (how !== 'session' || !native!.installStatus) return
  // a failure comes back within seconds; success closes the app before this matters
  for (let i = 0; i < 40 && state.phase === 'installing'; i++) {
    await new Promise((r) => setTimeout(r, 1500))
    const st = await native!.installStatus().catch(() => '')
    if (st.startsWith('failed')) return set({ phase: 'ready', info, error: 'Android did not install the update. Try again.' })
    if (st === 'confirm') return set({ phase: 'ready', info })
  }
}

// back from Android's "install unknown apps" screen: carry on; and re-check once a day while the app is used
AppState.addEventListener('change', (s) => {
  if (s !== 'active') return
  if (state.phase === 'permission' && native && pendingPath) {
    const info = state.info
    void native.canInstall().then((ok) =>
      ok ? install(pendingPath, info).catch(() => set({ phase: 'ready', info, error: 'Android did not install the update. Try again.' })) : set({ phase: 'ready', info, error: 'The update cannot be installed without permission to install apps from QWallet.' })
    )
    return
  }
  void checkUpdate()
})

let started = false
export const hideUpdate = () => ((hidden = true), watchers.forEach((f) => f()))

/** The update state for a screen; the first use starts the check. */
export function useUpdate() {
  const [, tick] = useState(0)
  useEffect(() => {
    const f = () => tick((n) => n + 1)
    watchers.add(f)
    // the first screen that asks checks right away (app start); later ones keep to once a day
    void checkUpdate(!started)
    started = true
    return () => void watchers.delete(f)
  }, [])
  return { state, hidden, on: updatesOn }
}
