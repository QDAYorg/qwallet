// Layout pieces for the wallet additions and the staking screen, in the same look as App.tsx.
import { useEffect, type ReactNode } from 'react'
import { BackHandler, Modal, Pressable, ScrollView, View } from 'react-native'
import { usePreventScreenCapture } from 'expo-screen-capture'
import { Backdrop, C, Icon, PAD, T, useKeyboardInset } from './ui'

export const errText = (e: unknown) => {
  const m = String((e as Error)?.message || e)
  // a fingerprint prompt the person closed is not an error ("отмен": the cancel message of an Android set to Russian)
  return /cancel|отмен|negative button|user_cancel|authentication was cancel/i.test(m) ? '' : m
}
export const short = (a?: string) => (a ? `${a.slice(0, 4)}…${a.slice(-4)}` : '')
const trimUi = (ui: string) => (ui.includes('.') ? ui.replace(/(\.\d{0,6})\d*$/, '$1').replace(/\.$/, '') : ui)
export const amt = (x: string) => (Number(x) >= 1 ? trimUi(Number(x).toFixed(4)) : trimUi(x))

/** The Android back button runs `fn` while this screen is shown. */
export function useBack(fn?: () => void) {
  useEffect(() => {
    if (!fn) return
    const sub = BackHandler.addEventListener('hardwareBackPress', () => (fn(), true))
    return () => sub.remove()
  }, [fn])
}

export const Muted = ({ children }: { children: ReactNode }) => <T style={{ color: C.text2, fontSize: 14.5, lineHeight: 21 }}>{children}</T>
export const Dim = ({ children, style }: { children: ReactNode; style?: any }) => <T style={[{ color: C.text3, fontSize: 13 }, style]}>{children}</T>
export function Row({ children, onPress, first }: { children: ReactNode; onPress?: () => void; first?: boolean }) {
  return (
    <Pressable onPress={onPress} disabled={!onPress} style={({ pressed }) => [{ flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 13 }, !first && { borderTopWidth: 1, borderColor: C.line }, pressed && { opacity: 0.7 }]}>
      {children}
    </Pressable>
  )
}

/** A full screen: header with back, scrolling body, buttons pinned at the bottom. */
export function Page({ title, back, children, footer }: { title?: string; back?: () => void; children: ReactNode; footer?: ReactNode }) {
  useBack(back)
  const kb = useKeyboardInset()
  return (
    <View style={{ flex: 1, paddingBottom: kb }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: PAD - 8, height: 56 }}>
        {back ? (
          <Pressable onPress={back} hitSlop={10} style={{ width: 40, height: 40, alignItems: 'center', justifyContent: 'center' }}>
            <Icon name="back" size={22} color={C.text2} />
          </Pressable>
        ) : (
          <View style={{ width: 8 }} />
        )}
        <T w="s" numberOfLines={1} style={{ flex: 1, fontSize: 17 }}>
          {title || ''}
        </T>
      </View>
      <ScrollView contentContainerStyle={{ paddingHorizontal: PAD, paddingBottom: 20, gap: 16 }} keyboardShouldPersistTaps="handled">
        {children}
      </ScrollView>
      {footer ? <View style={{ paddingHorizontal: PAD, paddingBottom: kb ? 12 : 26, paddingTop: 8, gap: 10 }}>{footer}</View> : null}
    </View>
  )
}

/** A page over the current screen (adding a wallet, showing a key). The back button closes it. */
export function Over({ close, children }: { close: () => void; children: ReactNode }) {
  return (
    <Modal visible animationType="fade" statusBarTranslucent onRequestClose={close}>
      <Backdrop>
        <View style={{ flex: 1, paddingTop: 38 }}>{children}</View>
      </Backdrop>
    </Modal>
  )
}

/** «Imported» / «Watch» / «Other phrase» next to a wallet's name. */
export function KindBadge({ kind, phrase }: { kind?: string; phrase?: boolean }) {
  if (kind !== 'imported' && kind !== 'watch' && !phrase) return null
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 3, paddingHorizontal: 6, height: 18, borderRadius: 9, borderWidth: 1, borderColor: C.line2 }}>
      <Icon name={kind === 'watch' ? 'eye' : phrase ? 'words' : 'key'} size={11} color={C.text2} weight="bold" />
      <T w="s" style={{ fontSize: 11, color: C.text2 }}>
        {kind === 'watch' ? 'Watch' : phrase ? 'Other phrase' : 'Imported'}
      </T>
    </View>
  )
}

/** The words of a phrase, numbered, three to a row. Screenshots and screen recording are off while it is shown. */
export function Words({ list }: { list: string[] }) {
  usePreventScreenCapture() // no screenshots and no screen recording while the words are visible
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 12 }}>
      {list.map((w, i) => (
        <View key={i} style={{ width: '30.5%', flexDirection: 'row', gap: 8, paddingVertical: 10, borderBottomWidth: 1, borderColor: C.line }}>
          <T style={{ color: C.text3, width: 18, fontSize: 14 }}>{i + 1}</T>
          <T w="m" style={{ fontSize: 14.5 }}>
            {w}
          </T>
        </View>
      ))}
    </View>
  )
}
