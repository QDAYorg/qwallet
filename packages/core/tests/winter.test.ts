import { describe, expect, it } from 'vitest'
import { flakes, winterOn, winterSeason } from '../src/winter'

describe('winter theme', () => {
  it('is on by default from 1 December to 28 February', () => {
    expect(winterSeason(new Date(2026, 10, 30))).toBe(false)
    expect(winterSeason(new Date(2026, 11, 1))).toBe(true)
    expect(winterSeason(new Date(2027, 0, 15))).toBe(true)
    expect(winterSeason(new Date(2027, 1, 28))).toBe(true)
    expect(winterSeason(new Date(2027, 2, 1))).toBe(false)
    expect(winterSeason(new Date(2026, 6, 1))).toBe(false)
  })
  it('an explicit choice overrides the season', () => {
    expect(winterOn(false, new Date(2026, 11, 20))).toBe(false)
    expect(winterOn(true, new Date(2026, 6, 20))).toBe(true)
    expect(winterOn(undefined, new Date(2026, 11, 20))).toBe(true)
  })
  it('flakes are small, stable and loop without a jump', () => {
    const f = flakes(30)
    expect(f).toEqual(flakes(30))
    expect(f).toHaveLength(30)
    for (const x of f) {
      expect(x.size).toBeGreaterThanOrEqual(2)
      expect(x.size).toBeLessThanOrEqual(5)
      expect(Number.isInteger(x.speed) && Number.isInteger(x.sway)).toBe(true)
      expect(x.x).toBeGreaterThanOrEqual(0)
      expect(x.x).toBeLessThan(1)
    }
  })
})
