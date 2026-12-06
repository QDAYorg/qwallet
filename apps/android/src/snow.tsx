/* Winter theme (Settings → Appearance → «Winter theme»): snow caps on Home's round buttons and slow snowfall behind Home. */
import { createContext, memo, useEffect, useMemo, useRef, useState } from 'react'
import { Animated, AppState, Dimensions, Easing, StyleSheet, View } from 'react-native'
import Svg, { Defs, LinearGradient, Path, Stop } from 'react-native-svg'
import { flakes } from '@qwallet/core/winter'

/** On for the subtree that shows the caps (Home's action row); the actions elsewhere stay plain. */
export const Winter = createContext(false)

// The cap's outline: soft mounds on top, the underside hugging the button's top edge and its rounded shoulders.
// pill: a capsule's top (viewBox 100×30, stretched to the capsule's width); disc: a circle's top (viewBox 100×44).
const PILL =
  'M13 29.5C7 30 3 26 5 21C6 15 12 11 19 11C23 5 33 3 40 6C47 1 60 1 65 6C72 3 84 6 85 12C93 13 97 20 95 25C94 30 90 30 87 29.5C83 24 76 21.5 67 21L33 21C24 21.5 17 24 13 29.5Z'
const DISC = 'M12 41C6 42 3 36 6 30C7 20 16 12 26 11C30 4 42 1 50 4C58 0 72 3 76 10C86 11 95 20 94 31C96 37 93 42 88 41C80 27 62 23 50 23C38 23 20 27 12 41Z'

/**
 * A little drift of snow resting on a round button. The parent is the button's own box (position relative, no
 * overflow clipping); the cap sits on its top edge, a little wider than it, and stops above the icon.
 * `size` is the button's height for a pill, its diameter for a disc.
 */
export const SnowCap = memo(function SnowCap({ shape = 'pill', size, flip }: { shape?: 'pill' | 'disc'; size: number; flip?: boolean }) {
  const disc = shape === 'disc'
  // pill: 0.33 of the height tall, 0.15 of it above the edge; disc: as wide as 1.15 of the circle, 0.22 of it above
  const box = disc
    ? { width: size * 1.15, height: size * 1.15 * 0.44, top: -size * 0.22, left: -size * 0.075 }
    : { height: size * 0.33, top: -size * 0.15, left: -3, right: -3 }
  return (
    <View pointerEvents="none" style={[{ position: 'absolute' }, box, flip && { transform: [{ scaleX: -1 }] }]}>
      <Svg width="100%" height="100%" viewBox={disc ? '0 0 100 44' : '0 0 100 30'} preserveAspectRatio={disc ? 'xMidYMid meet' : 'none'}>
        <Defs>
          <LinearGradient id="snow" x1="0.4" y1="0" x2="0.6" y2="1">
            <Stop offset="0" stopColor="#ffffff" />
            <Stop offset="0.55" stopColor="#f4f6f9" />
            <Stop offset="1" stopColor="#c6d0dc" />
          </LinearGradient>
        </Defs>
        {/* a faint blue-grey shadow under the snow, so it reads against the bright metal */}
        <Path d={disc ? DISC : PILL} fill="#5d6876" opacity={0.28} transform="translate(0 1.6)" />
        <Path d={disc ? DISC : PILL} fill="url(#snow)" />
      </Svg>
    </View>
  )
})

const PERIOD = 60_000
const FLAKES = flakes(30)

/**
 * Slow snowfall behind Home's content. One looped value drives every flake on the native thread (transform and
 * opacity only), so Home never re-renders for it; the loop runs only while `on` and the app is in the foreground.
 */
export function Snowfall({ on }: { on: boolean }) {
  const [fg, setFg] = useState(AppState.currentState === 'active')
  useEffect(() => {
    const sub = AppState.addEventListener('change', (st) => setFg(st === 'active'))
    return () => sub.remove()
  }, [])
  const run = on && fg
  const t = useRef(new Animated.Value(0)).current
  useEffect(() => {
    if (!run) return
    const loop = Animated.loop(Animated.timing(t, { toValue: 1, duration: PERIOD, easing: Easing.linear, useNativeDriver: true }))
    loop.start()
    return () => loop.stop()
  }, [run])
  const { width, height } = Dimensions.get('window')
  const styles = useMemo(
    () =>
      FLAKES.map((f) => {
        const fall = Animated.modulo(Animated.add(Animated.multiply(t, f.speed), f.phase), 1)
        const sway = Animated.modulo(Animated.add(Animated.multiply(t, f.sway), f.phase), 1)
        return {
          position: 'absolute' as const,
          left: f.x * width,
          top: 0,
          width: f.size,
          height: f.size,
          borderRadius: f.size / 2,
          backgroundColor: 'rgba(12,12,12,0.18)',
          opacity: f.opacity,
          transform: [
            { translateY: fall.interpolate({ inputRange: [0, 1], outputRange: [-12, height + 12] }) },
            { translateX: sway.interpolate({ inputRange: [0, 0.25, 0.5, 0.75, 1], outputRange: [0, f.drift, 0, -f.drift, 0] }) }
          ]
        }
      }),
    [width, height]
  )
  if (!on) return null
  return (
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, { overflow: 'hidden' }]}>
      {styles.map((s, i) => (
        <Animated.View key={i} style={s} />
      ))}
    </View>
  )
}
