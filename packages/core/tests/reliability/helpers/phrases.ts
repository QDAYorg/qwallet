// Fixed, public test phrases. Never use them for real funds: anyone can derive their keys.
import { deriveKeys, entropyFromWords, type Keys } from '../../../src/index'

/** BIP39 test vector (all-zero entropy), used in BIP84, Trezor, Ledger and wallet test suites. */
export const ABANDON = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
/** Hardhat / anvil default phrase. */
export const TEST_JUNK = 'test test test test test test test test test test test junk'

const cache = new Map<string, Keys>()
/** Keys of wallet `account` on `phrase` (cached: PBKDF2 is slow). */
export function keysOf(phrase: string, account = 0): Keys {
  const k = `${phrase}|${account}`
  if (!cache.has(k)) cache.set(k, deriveKeys(entropyFromWords(phrase.split(' ')), account))
  return cache.get(k)!
}
