// English plural forms, without any other import so the extension popup can take it alone.
// The three forms (one, few, many) stay so older callers still compile: `one` is used for
// exactly 1 (or -1), `many` for every other number, `few` is ignored. Pass the plural as both.

/** plural(21, 'validator', 'validators', 'validators') gives "validators" */
export function plural(n: number, one: string, few: string, many: string): string {
  return Math.abs(n) === 1 ? one : many
}

/** "1 validator", "3 validators", "1,021 validators". */
export const validatorsText = (n: number) => `${n.toLocaleString('en-US')} ${plural(n, 'validator', 'validators', 'validators')}`
