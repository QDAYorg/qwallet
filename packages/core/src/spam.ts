// Spam tokens: airdropped fakes that advertise a phishing site in their name ("Claim on t.ly/…", "www.x.cfd") or
// pretend to be a well-known coin. Hidden by default, shown with the "Hidden tokens" switch. A token with a real
// price (or verified by Jupiter, or on the wallet's own list) is never hidden by its name alone.

/** Words and shapes scam tokens use in their names and symbols. The Russian stems match Russian-language scam names (get, reward, free, airdrop). */
const SCAM_WORDS = /\b(claim|claims|claimable|reward|rewards|airdrop|airdrops|bonus|voucher|giveaway|gift|prize|eligible|redeem|visit|free|winner|activate|whitelist)\b|получи|награда|бесплатн|аирдроп/i
/** A domain or a link: t.ly/x, www.site.cfd, site.com, https:// */
const LINK = /(https?:\/\/|www\.|t\.me\/|t\.ly\/|\b[a-z0-9][a-z0-9-]{1,40}\.(com|io|org|net|xyz|top|app|site|online|live|fun|cfd|lol|link|click|pro|gift|info|cc|co|me|ly|vip|club|finance|exchange|network|win|biz|space|website|icu|sbs|ink|claims?|rewards?)\b)/i
/** Pictographs and check marks scam tokens decorate themselves with. */
const DECOR = /[✅✔☑\u{1F381}\u{1F525}\u{1F680}\u{1F4B0}\u{1F48E}\u{1F7E2}\u{1F9F2}⚡✨]/u
/** "E T H - B O N U S": letters spaced out to slip past filters. */
const SPACED = /\b(?:[A-Z0-9] ){3,}[A-Z0-9]\b/

/** Tickers fakes copy most; an unpriced token with one of them (not on the wallet's list) is an impersonation. */
export const MAJOR_TICKERS = new Set(['ETH', 'WETH', 'USDC', 'USDT', 'DAI', 'BTC', 'WBTC', 'SOL', 'WSOL', 'BNB', 'WBNB', 'POL', 'MATIC', 'AVAX', 'ARB', 'OP', 'LINK', 'UNI', 'AAVE', 'USDE', 'TON', 'TRX', 'JUP', 'HYPE', 'PEPE', 'SHIB'])

/** True when a token's name or symbol reads like an advertisement for a site, a claim or a reward. */
export function scamText(s: string | undefined | null): boolean {
  if (!s) return false
  const t = String(s)
  return SCAM_WORDS.test(t) || LINK.test(t) || DECOR.test(t) || SPACED.test(t) || /^\$+$/.test(t.trim())
}

export interface SpamInput {
  symbol?: string
  name?: string
  /** has a market price (Blockscout / DefiLlama / Jupiter) */
  priced: boolean
  /** Solana: verified in Jupiter's token list */
  verified?: boolean
  /** on the wallet's built-in list or added by the person: never hidden */
  listed?: boolean
  /** the explorer's own verdict (Blockscout "reputation") */
  reputation?: string
}

/* ---------------- NFTs ---------------- */
/** Words NFT spam puts in its names. Narrower than for tokens: real collections say "gift", "free", "reward". The Russian stems: get, reward, airdrop. */
const NFT_SCAM_WORDS = /\b(claim|claims|claimable|airdrop|airdrops|voucher|vouchers|giveaway|eligible|winner|whitelist|for free)\b|получи|награда|аирдроп/i
/** "Token at : layerzero.pl", "visit site.io": a site of any zone right after "at", "on", "visit" */
const NFT_AT_SITE = /\b(at|on|visit|via)\s*:?\s*\[?\s*[a-z0-9-]{2,}\.[a-z]{2,10}\b/i
/** A promise in a description; with a link or a QR code next to it, the NFT is an advertisement. */
const NFT_PROMO = /\b(claim|claimable|airdrop|voucher|redeem|eligible|reward|rewards|giveaway|whitelist|minting live|mint(ing)? (is )?(now )?live)\b/i
const NFT_QR = /\bscan\b[^.\n]{0,24}\b(qr|qrcode|claim)\b/i
/** "You are eligible to claim…", "airdrop … claim": the template of airdropped bait, link or not */
const NFT_ELIGIBLE = /\b(eligible|eligibility|airdrop|airdropped)\b/i
/** Fake value in a name: "$1000 USDC", "3000MATIC", "1ETH Reward", "1000 $", "5O OOO USD". Tickers in capitals only. */
const NFT_MONEY = new RegExp(`\\$\\s?\\d|\\d[\\d,.]*\\s?\\$|\\b\\d[\\dO,.\\s]{0,12}[kK]?\\s?(${[...MAJOR_TICKERS, 'USD', 'EURC', 'MATIC'].join('|')})\\b`)
/** Domain-name NFTs (Namefi, Unstoppable) are named by their domain; that alone is not an advert. */
const BARE_DOMAIN = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i
/** A site written to dodge filters once styled letters are folded: "evmentry,com", "evmentry. com", "evmentry com". */
const DODGED_DOMAIN = /\b[a-z0-9-]{3,}\s*[.,]\s*[a-z]{2,6}\b|\b[a-z0-9-]{4,}\s(com|net|org|io|xyz|app)\b/i
/** "boxswap . net": a site with spaces around the dot; "[ ! ]", "( ! )": the alarm sign airdropped ads start with */
const SPACED_DOMAIN = /\b[a-z0-9-]{3,}\s+\.\s*(com|net|org|io|xyz|app|top|site|pro|fun|vip|club|info|cc|me|co)\b/i
const ALARM = /[([]\s*!+\s*[)\]]/
/** Letters styled with Unicode (𝗲𝘃𝗺, ｅｖｍ) fold to plain ones, so the rules below see through them. */
const fold = (s: string) => {
  try {
    return s.normalize('NFKC')
  } catch {
    // an engine without normalize (Hermes without Intl): fullwidth letters at least
    return s.replace(/[！-～]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
  }
}

export interface NftSpamInput {
  name?: string
  collection?: string
  symbol?: string
  description?: string
  /** the explorer's own verdict (Blockscout "reputation") */
  reputation?: string
  /** EVM: the contract has neither a name nor a symbol (real collections set them; airdropped ads carry their
   *  text in the picture and copy other collections' metadata) */
  nameless?: boolean
}

/**
 * Airdropped NFT spam: the explorer marks it, or the collection or item name advertises a claim, a site or a sum
 * of money (also in styled letters), or the description promises an airdrop / a reward next to a link or a QR
 * code or says "eligible to claim", or the contract has no name (the advert is the picture), or the collection is
 * named with punctuation only and the item with one or two letters.
 */
export function isSpamNft(n: NftSpamInput): boolean {
  if (n.reputation && /scam|spam/i.test(n.reputation)) return true
  for (const raw of [n.collection, n.symbol, n.name]) {
    if (!raw) continue
    const s = fold(raw)
    if (NFT_SCAM_WORDS.test(s) || DECOR.test(raw) || SPACED.test(s) || NFT_MONEY.test(s) || NFT_AT_SITE.test(s) || SPACED_DOMAIN.test(s) || ALARM.test(s)) return true
    if (s !== raw && DODGED_DOMAIN.test(s)) return true
  }
  const collection = n.collection && fold(n.collection)
  const symbol = n.symbol && fold(n.symbol)
  const name = n.name && fold(n.name).trim()
  if ((collection && LINK.test(collection)) || (symbol && LINK.test(symbol))) return true
  // a bare domain is a domain-name NFT only inside a named collection (ENS, Basenames, Namefi)
  if (name && LINK.test(name) && !(BARE_DOMAIN.test(name) && collection)) return true
  if (n.nameless) return true
  if (collection && (!/[\p{L}\p{N}]/u.test(collection) || (collection.trim().length <= 2 && (!name || name.length <= 2)))) return true
  const d = n.description && fold(n.description)
  return !!d && ((NFT_PROMO.test(d) && LINK.test(d)) || NFT_QR.test(d) || (NFT_ELIGIBLE.test(d) && /\bclaim/i.test(d)))
}

/**
 * Hidden when the explorer marks it as scam, or when it has no price (and, on Solana, is not verified) and its
 * name or symbol is an advertisement or copies a major coin's ticker.
 */
export function isSpamToken(t: SpamInput): boolean {
  if (t.listed) return false
  if (t.reputation && /scam|spam/i.test(t.reputation)) return true
  if (t.priced || t.verified) return false
  if (scamText(t.symbol) || scamText(t.name)) return true
  const sym = String(t.symbol || '').trim().toUpperCase()
  return MAJOR_TICKERS.has(sym)
}
