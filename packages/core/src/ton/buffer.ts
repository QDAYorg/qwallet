// @ton/core reads the global Buffer, and even creates cells with it while loading. Node has one and the Android app
// installs one in polyfills.ts, but extension pages and the service worker do not, so provide the `buffer` package.
// Import this module before anything that loads @ton/core.
import { Buffer } from 'buffer'

const g = globalThis as { Buffer?: unknown }
g.Buffer ??= Buffer
