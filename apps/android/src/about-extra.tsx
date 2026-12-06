// Settings → About: the beta channel and error reports, both off by default. And the screen guard: a screen
// that fails to draw shows a way back instead of closing the app (and is reported when reports are on).
import { Component, useEffect, useState, type ReactNode } from 'react'
import { View } from 'react-native'
import { Bug, FlaskConical } from 'lucide-react-native'
import { Btn, C, Icon, PAD, T, Toggle, sc } from './ui'
import { setUpdateChannel, updateChannel, updatesOn } from './update'
import { crashReportsAvailable, crashReportsOn, reportCaught, setCrashReports } from './crash'

function Line({ icon, title, hint, on, onPress }: { icon: ReactNode; title: string; hint: string; on: boolean; onPress: () => void }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 13, borderTopWidth: 1, borderColor: C.line }}>
      {icon}
      <View style={{ flex: 1 }}>
        <T w="m">{title}</T>
        <T style={{ color: C.text3, fontSize: 13, lineHeight: 18 }}>{hint}</T>
      </View>
      <Toggle on={on} onPress={onPress} />
    </View>
  )
}

/** The two switches, as rows of the «About» group. */
export function AboutExtras() {
  const [beta, setBeta] = useState<boolean | null>(null)
  const [crash, setCrash] = useState<boolean | null>(null)
  useEffect(() => {
    void updateChannel().then((c) => setBeta(c === 'beta'))
    void crashReportsOn().then(setCrash)
  }, [])
  const flipBeta = () => {
    const next = !beta
    setBeta(next)
    void setUpdateChannel(next ? 'beta' : 'stable')
  }
  const flipCrash = () => {
    const next = !crash
    setCrash(next)
    void setCrashReports(next)
  }
  return (
    <>
      {updatesOn && beta !== null ? <Line icon={<FlaskConical size={sc(20)} color={C.text3} strokeWidth={1.75} />} title="Beta versions" hint={beta ? 'Get new versions earlier, they may have bugs' : 'Only tested versions'} on={beta} onPress={flipBeta} /> : null}
      {crashReportsAvailable && crash !== null ? <Line icon={<Bug size={sc(20)} color={C.text3} strokeWidth={1.75} />} title="Send error reports" hint="Error text, app version and phone model. No addresses, amounts or keys" on={crash} onPress={flipCrash} /> : null}
    </>
  )
}

/** Wraps the wallet's screens: a drawing error shows «Something went wrong» with a way back, not a closed app. */
export class ScreenGuard extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  componentDidCatch(e: unknown) {
    void reportCaught(e, 'screen')
  }
  render() {
    if (!this.state.failed) return this.props.children
    return (
      <View style={{ flex: 1, paddingHorizontal: PAD, paddingBottom: 26 }}>
        <View style={{ flex: 1, justifyContent: 'center', gap: 12 }}>
          <Icon name="alert" size={28} color={C.warn} />
          <T w="s" style={{ fontSize: 24, letterSpacing: -0.5 }}>
            Something went wrong
          </T>
          <T style={{ color: C.text2, fontSize: 14.5, lineHeight: 21 }}>This screen did not open. Your wallet and funds are fine: the key is stored separately.</T>
        </View>
        <Btn primary title="Go back" onPress={() => this.setState({ failed: false })} />
      </View>
    )
  }
}
