/** Settings, Appearance, "Winter theme": on by default from 1 December to 28 February; the user's own choice wins. */
export function winterSeason(d: Date = new Date()): boolean {
  const m = d.getMonth()
  return m === 11 || m === 0 || (m === 1 && d.getDate() <= 28)
}
export const winterOn = (choice: boolean | undefined, d: Date = new Date()): boolean => choice ?? winterSeason(d)

/** The falling snow: a fixed set of flakes (the same on every render), placed in fractions of the screen. */
export interface Flake {
  /** horizontal position, 0..1 of the width */
  x: number
  /** diameter in px, 2..5 */
  size: number
  opacity: number
  /** where in its fall the flake starts, 0..1 */
  phase: number
  /** falls per minute (an integer, so a one-minute loop wraps without a jump) */
  speed: number
  /** sideways sways per minute (an integer) and their reach in px */
  sway: number
  drift: number
}
export function flakes(n = 30, seed = 7): Flake[] {
  let x = seed >>> 0
  const r = () => ((x = (Math.imul(x, 1664525) + 1013904223) >>> 0), x / 2 ** 32)
  return Array.from({ length: n }, (_, i) => ({
    x: (i + r()) / n,
    size: 2 + Math.round(r() * 30) / 10,
    opacity: Math.round((0.3 + r() * 0.55) * 100) / 100,
    phase: r(),
    speed: 4 + Math.floor(r() * 3),
    sway: 2 + Math.floor(r() * 4),
    drift: Math.round(5 + r() * 9)
  }))
}
