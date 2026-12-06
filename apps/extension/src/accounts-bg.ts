// Background side of imported keys and watched addresses. Imported keys live inside the password vault next to the
// phrase (never in plain storage); after unlock they are in memory and in session storage (memory only, extension
// pages and this worker), like the phrase. Watched addresses have no secret: only their row in the wallet list.
import {
  NETWORK_NAME,
  SITE_SIGN_METHODS,
  type WatchNetwork,
  decodeStoredKeys,
  encodeStoredKeys,
  exportPrivateKey,
  fromB64,
  importedKeys,
  nextExternalIndex,
  openKeyring,
  parsePrivateKey,
  parseWatchAddress,
  sealKeyring,
  signRefusal,
  singleAddress,
  siteRefusal,
  toB64,
  watchKeys,
  wipe,
  wipeKeyring,
  type ExtraChain,
  type Keys,
  type StoredKey,
  type VaultFile,
  type WalletKind
} from '@qwallet/core'

/** A wallet in the list ('accounts' in local storage). Phrase wallets have no kind. */
export interface WalletRow {
  index: number
  name: string
  hidden?: boolean
  sol: string
  evm: `0x${string}`
  extra: Record<ExtraChain, { main: string; test: string }>
  kind?: WalletKind
  /** the one network of an imported key or a watched address */
  network?: WatchNetwork
  /** that address, as shown in the list */
  address?: string
}

const local = chrome.storage.local
const session = chrome.storage.session
const rows = async () => ((await local.get('accounts')).accounts as WalletRow[] | undefined) ?? []
const vault = async () => (await local.get('vault')).vault as VaultFile | undefined
async function activeRow(): Promise<WalletRow | undefined> {
  const [list, { active }] = await Promise.all([rows(), local.get('active')])
  return list.find((a) => a.index === ((active as number) ?? 0)) || list[0]
}

/* ---------------- imported keys while unlocked ---------------- */
let imported: StoredKey[] | null = null
const copyKeys = (keys: StoredKey[]) => keys.map((k) => ({ ...k, key: Uint8Array.from(k.key) }))
const wipeKeys = (keys: StoredKey[] | null) => keys?.forEach((k) => wipe(k.key))

/** After unlock (or a new import): keep the imported keys for this session. */
export async function rememberImported(keys: StoredKey[]) {
  wipeKeys(imported)
  imported = copyKeys(keys)
  const raw = encodeStoredKeys(keys)
  await session.set({ imported: toB64(raw) })
  wipe(raw)
}
/** On lock. */
export async function forgetImported() {
  wipeKeys(imported)
  imported = null
  await session.remove('imported')
}
async function importedNow(): Promise<StoredKey[]> {
  if (imported) return imported
  // the worker was restarted: the keys are still in session storage
  const { imported: raw } = await session.get('imported')
  imported = raw ? decodeStoredKeys(fromB64(raw as string)) : []
  return imported
}

/** Keys of an imported or watched wallet. A watched one has addresses and no secret: every signer refuses it. */
export async function externalKeys(index: number): Promise<Keys> {
  const row = (await rows()).find((a) => a.index === index)
  if (!row) throw new Error('Wallet not found')
  if (row.kind === 'watch') return watchKeys(row.network!, row.address || '', index)
  const k = (await importedNow()).find((x) => x.index === index)
  if (!k) throw new Error('Wallet is locked')
  return importedKeys(k.network, k.key, index)
}

/* ---------------- what the active wallet may do ---------------- */
/** Before any preview that ends in a signature: a clear refusal for a watched wallet or a key of another network. */
export async function guardSign(chain: string) {
  const why = signRefusal(await activeRow(), chain)
  if (why) throw new Error(why)
}

/**
 * Website requests: a wallet that cannot sign in that family is never connected and never asked to sign (refused with
 * 4100); asking which accounts are connected gets an empty list. Null lets the request through.
 */
export async function guardSite(chain: 'solana' | 'evm', method: string): Promise<{ result: unknown } | null> {
  const why = siteRefusal(await activeRow(), chain)
  if (!why) return null
  if (method === 'eth_accounts' || method === 'wallet_getPermissions') return { result: [] }
  if (SITE_SIGN_METHODS.has(method)) throw Object.assign(new Error(why), { code: 4100 })
  return null
}
/** What sites hear in accountsChanged for this wallet. */
export const siteAccounts = (a?: Pick<WalletRow, 'evm' | 'kind' | 'network'>) => (a && !siteRefusal(a, 'evm') ? [a.evm] : [])

/* ---------------- popup requests ---------------- */
const sameAddress = (a: string, b: string) => !!a && !!b && (a.startsWith('0x') ? a.toLowerCase() === b.toLowerCase() : a === b)
function holder(list: WalletRow[], network: WatchNetwork, address: string): WalletRow | undefined {
  return list.find((r) => {
    if (network === 'solana') return sameAddress(r.sol, address)
    if (network === 'evm') return sameAddress(r.evm, address)
    const x = r.extra?.[network]
    return !!x && (sameAddress(x.main, address) || sameAddress(x.test, address))
  })
}
function uniqueName(list: WalletRow[], want: string, base: string) {
  const name = want.trim().slice(0, 32)
  if (name) return name
  const taken = new Set(list.map((r) => r.name))
  for (let i = 1; ; i++) if (!taken.has(i === 1 ? base : `${base} ${i}`)) return i === 1 ? base : `${base} ${i}`
}

/**
 * account:import, account:watch, account:revealKey. Returns undefined for other messages. Import and reveal need the
 * password: the key is sealed into the vault with it, and shown only after it.
 */
export async function accountMessage(m: { type: string; [k: string]: any }, select: (index: number) => Promise<void>): Promise<{ index?: number; key?: string; network?: string } | undefined> {
  if (m.type === 'account:import') {
    const v = await vault()
    if (!v) throw new Error('No wallet yet')
    const kr = await openKeyring(v, String(m.password || '')) // "wrong password" from core
    try {
      const p = parsePrivateKey(String(m.key || ''))
      try {
        const list = await rows()
        const dup = holder(list, p.network, p.address)
        if (dup) throw new Error(dup.kind === 'watch' ? `This address is already added as watch-only: "${dup.name}"` : `This key is already in the wallet: "${dup.name}"`)
        const index = nextExternalIndex(list.map((r) => r.index))
        const keys = [...kr.keys, { index, network: p.network, key: p.key }]
        await local.set({ vault: await sealKeyring(kr.entropy, keys, String(m.password), v.meta) })
        await rememberImported(keys)
        const row: WalletRow = { index, name: uniqueName(list, String(m.name || ''), `${NETWORK_NAME[p.network]} key`), kind: 'imported', network: p.network, address: p.address, ...(singleAddress(p.network, p.address) as Pick<WalletRow, 'sol' | 'evm' | 'extra'>) }
        await local.set({ accounts: [...list, row] })
        await select(index)
        return { index }
      } finally {
        wipe(p.key)
      }
    } finally {
      wipeKeyring(kr)
    }
  }
  if (m.type === 'account:watch') {
    const w = parseWatchAddress(String(m.address || ''))
    const list = await rows()
    const dup = holder(list, w.network, w.address)
    if (dup) throw new Error(`This address is already added: "${dup.name}"`)
    const index = nextExternalIndex(list.map((r) => r.index))
    const row: WalletRow = { index, name: uniqueName(list, String(m.name || ''), `Watch-only ${NETWORK_NAME[w.network]}`), kind: 'watch', network: w.network, address: w.address, ...(singleAddress(w.network, w.address) as Pick<WalletRow, 'sol' | 'evm' | 'extra'>) }
    await local.set({ accounts: [...list, row] })
    await select(index)
    return { index }
  }
  if (m.type === 'account:revealKey') {
    const v = await vault()
    if (!v) throw new Error('No wallet yet')
    const kr = await openKeyring(v, String(m.password || ''))
    try {
      const k = kr.keys.find((x) => x.index === m.index)
      if (!k) throw new Error('This wallet has no imported key')
      return { key: exportPrivateKey(k.network, k.key), network: k.network }
    } finally {
      wipeKeyring(kr)
    }
  }
  return undefined
}

/** Password change: the imported keys go into the new vault with the phrase. */
export async function resealVault(v: VaultFile, password: string, next: string): Promise<VaultFile> {
  const kr = await openKeyring(v, password)
  try {
    return await sealKeyring(kr.entropy, kr.keys, next, v.meta)
  } finally {
    wipeKeyring(kr)
  }
}

/** Unlock: the phrase for the caller (who wipes it) and the imported keys kept for the session. */
export async function unlockKeyring(v: VaultFile, password: string): Promise<Uint8Array> {
  const kr = await openKeyring(v, password)
  try {
    await rememberImported(kr.keys)
    return Uint8Array.from(kr.entropy)
  } finally {
    wipeKeyring(kr)
  }
}
