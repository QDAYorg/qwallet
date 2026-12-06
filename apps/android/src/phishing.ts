// The phishing list on Android: kept in AsyncStorage (in parts), loaded into memory the first time the browser or a
// website request needs it, fetched again once a day. Lookups are synchronous: nothing waits on the network.
import AsyncStorage from '@react-native-async-storage/async-storage'
import { phishingMessage, PhishingGuard, type PhishVerdict, type TextStore } from '@qwallet/core'
import type { Approve } from './dapp'

const store: TextStore = { get: (k) => AsyncStorage.getItem(k), set: (k, v) => AsyncStorage.setItem(k, v) }
export const phishing = new PhishingGuard(store)

/** Sites the person chose to open anyway in this session («open anyway»): pages load, signatures stay blocked. */
const opened = new Set<string>()
export const openAnyway = (host: string) => void opened.add(host.toLowerCase())

/** A listed page the browser should not load without asking (null for everything else, and before the list loads). */
export function blockedPage(url: string): PhishVerdict | null {
  if (!/^https?:\/\//i.test(url)) return null
  const v = phishing.check(url)
  return v.listed && !opened.has(v.host) ? v : null
}

const ASKS = /^(connect|signMessage|signTransaction|signAndSendTransaction|eth_requestAccounts|wallet_requestPermissions|wallet_switchEthereumChain|wallet_addEthereumChain|personal_sign|eth_sign|eth_signTypedData(_v[34])?|eth_sendTransaction)$/
const warned = new Map<string, number>()

/**
 * Before a website request: a listed site is refused, also after «open anyway». For a connect or a signature
 * the person sees why, once a minute per site.
 */
export async function phishGate(origin: string, chain: 'solana' | 'evm', method: string, approve: Approve) {
  await phishing.ready()
  const v = phishing.check(origin)
  if (!v.listed) return
  // once a minute per site, whatever subdomain the page moves to
  const key = v.host.split('.').slice(-2).join('.')
  if (ASKS.test(method) && Date.now() - (warned.get(key) || 0) > 60_000) {
    warned.set(key, Date.now())
    void approve({ kind: 'connect', title: 'Phishing site', origin, network: chain === 'solana' ? 'Solana' : 'EVM', chain, changes: [], flags: [{ level: 'block', message: phishingMessage(v) }], level: 'block' }).catch(() => undefined)
  }
  throw Object.assign(new Error('QWallet does not work with this site: it is on the phishing list'), { code: 4100 })
}
