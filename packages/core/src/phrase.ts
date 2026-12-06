// A recovery phrase typed or pasted by the person (a second phrase added on Android, "Import phrase"): the words are
// tidied up (case, spaces, line breaks, the numbers other wallets print next to them), then checked against the
// BIP39 English list and its checksum, with a plain message that says what exactly is wrong. The messages name a
// word by its number only: a word of a phrase never goes into an Error (errors can reach logs and reports).
import { mnemonicToEntropy, validateMnemonic } from '@scure/bip39'
import { wordlist } from '@scure/bip39/wordlists/english.js'

/** Lower-case words of a pasted phrase: any spaces, tabs, line breaks and commas between them; «1.» / «1)» numbers dropped. */
export function normalizePhrase(input: string): string[] {
  return input
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[,;]/g, ' ')
    .split(/\s+/)
    .map((w) => w.replace(/^\d+[.)]/, ''))
    .filter((w) => w && !/^\d+$/.test(w))
}

const words = new Set(wordlist)
/** One typo apart: a letter changed, added or dropped, or two neighbours swapped. */
function oneTypo(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false
  let i = 0
  while (i < a.length && a[i] === b[i]) i++
  if (a.length === b.length) return a.slice(i + 1) === b.slice(i + 1) || (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2))
  return a.length > b.length ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1)
}
/** A list word for a typo: the one with the same first four letters (BIP39 words differ in them), or one typo away. */
const guess = (w: string) => (w.length >= 4 ? wordlist.find((x) => x.startsWith(w.slice(0, 4))) : undefined) ?? wordlist.find((x) => oneTypo(w, x))
/**
 * For the screen only, never for an Error: the first word not on the list, its number and the list word it may
 * have been meant as.
 */
export function phraseTypo(list: string[]): { n: number; word: string; guess?: string } | null {
  const i = list.findIndex((w) => !words.has(w))
  return i < 0 ? null : { n: i + 1, word: list[i], guess: guess(list[i]) }
}

/** What is wrong with these words, in plain Russian, or null when they make a valid 12- or 24-word phrase. */
export function phraseProblem(list: string[]): string | null {
  const n = list.length
  if (!n) return 'Paste the 12 or 24 words of your recovery phrase'
  // Cyrillic letters: a Russian keyboard layout was left on
  if (list.some((w) => /[а-яё]/i.test(w))) return 'The phrase uses Latin letters: switch your keyboard to English'
  const bad = list.flatMap((w, i) => (words.has(w) ? [] : [i + 1]))
  if (bad.length) return `Word ${bad[0]} is not in the BIP39 list: check its spelling${bad.length > 1 ? `. Other words not in the list: ${bad.length - 1}` : ''}`
  if (n !== 12 && n !== 24) return `The phrase needs 12 or 24 words, this one has ${n}`
  if (!validateMnemonic(list.join(' '), wordlist)) return 'All words are in the list, but the phrase does not check out: check the word order and look for a wrong word'
  return null
}

/** The phrase's entropy (16 or 32 bytes; the caller wipes it), or an Error with phraseProblem's message. */
export function entropyFromPhrase(input: string): Uint8Array {
  const list = normalizePhrase(input)
  const problem = phraseProblem(list)
  if (problem) throw new Error(problem)
  return mnemonicToEntropy(list.join(' '), wordlist)
}
