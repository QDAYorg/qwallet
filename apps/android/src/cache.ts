// What the app keeps only to show sooner: the last balances, DeFi positions and staking screens of each wallet and
// network mode (core/viewcache.ts), in AsyncStorage. Screens open with them and refresh in the background
// (cached-view.tsx). Display only: forms, max amounts and previews read the network, as before.
import AsyncStorage from '@react-native-async-storage/async-storage'
import { resetSnapshotMemo } from '@qwallet/core/portfolio'
import { clearPriceHistory } from '@qwallet/core/prices'
import { dropCached } from '@qwallet/core/stake/view'
import { viewCache, type CacheKV } from '@qwallet/core/viewcache'

const P = 'qwallet.'
const kv: CacheKV = {
  get: (k) => AsyncStorage.getItem(P + k),
  set: (k, v) => AsyncStorage.setItem(P + k, v),
  remove: async (keys) => void (await AsyncStorage.multiRemove(keys.map((k) => P + k)))
}
export const vc = viewCache(kv)

/**
 * Stored data of the wallets, removed with them: the display cache, balances of earlier versions, the chart's
 * totals and price histories, DefiLlama's lists for the wallet's protocols, staking values, the NFT gallery.
 */
const WALLET_DATA = [/^qwallet\.vc:/, /^qwallet\.balances\./, /^qwallet\.portfolio\./, /^qwallet\.prices\./, /^qwallet\.positions\./, /^qwallet\.stake:/, /^nfts:/]
/** Never throws: removing the wallet itself must not fail over its leftovers. */
export async function forgetWalletData() {
  await vc.forgetAll().catch(() => undefined)
  dropCached('')
  // what is held in memory would otherwise be written back by the next chart
  clearPriceHistory()
  resetSnapshotMemo()
  try {
    const keys = (await AsyncStorage.getAllKeys()).filter((k) => WALLET_DATA.some((r) => r.test(k)))
    if (keys.length) await AsyncStorage.multiRemove(keys)
  } catch {
    // a store without key listing: the display cache above is gone, older keys stay
  }
}
