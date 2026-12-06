import { describe, expect, it } from 'vitest'
import { plural, validatorsText } from '../src/plural'

describe('plural', () => {
  it('picks the English form: singular only for exactly one', () => {
    const f = (n: number) => plural(n, 'validator', 'validators (few)', 'validators')
    expect([1, -1, 2, 4, 5, 11, 12, 14, 21, 22, 25, 101, 111, 0].map(f)).toEqual(['validator', 'validator', 'validators', 'validators', 'validators', 'validators', 'validators', 'validators', 'validators', 'validators', 'validators', 'validators', 'validators', 'validators'])
    expect(validatorsText(21)).toBe('21 validators')
    expect(validatorsText(1)).toBe('1 validator')
    expect(validatorsText(1021)).toBe('1,021 validators')
  })
})
