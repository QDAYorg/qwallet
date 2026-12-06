// The switch for error reports (Settings → About), off by default, and whether reports can be sent at all.
// Kept apart from the sender so the popup's first paint does not load it.
import config from '../crash.config.json'

export const CRASH_ENDPOINT: string = config.endpoint
/** an https endpoint is configured */
export const crashReportsAvailable = /^https:\/\/\S+$/.test(CRASH_ENDPOINT)
const KEY = 'crashReports'
export const crashReportsOn = async () => crashReportsAvailable && (await chrome.storage.local.get(KEY))[KEY] === true
export const setCrashReports = (on: boolean) => chrome.storage.local.set({ [KEY]: on })
