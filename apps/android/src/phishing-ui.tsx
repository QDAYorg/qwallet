// The red page the browser shows instead of a listed phishing site, with a small «open anyway» path.
import { useEffect, useState } from 'react'
import { Pressable, ScrollView, View } from 'react-native'
import { phishingMessage, type PhishVerdict } from '@qwallet/core'
import { blockedPage, openAnyway, phishing } from './phishing'
import { Btn, C, Icon, PAD, T } from './ui'

export interface Wall {
  url: string
  v: PhishVerdict
}

/**
 * The tab's guard. `wall` is set when the page the tab is asked to load (checked on every render: a few hash lookups)
 * or a page it navigates to is listed. The stored list loads once per app run; a page that started loading before it
 * did is checked as soon as it is there. `fromSrc` means the tab's own address is listed: the WebView then shows
 * nothing instead of the site.
 */
export function usePhishingWall(src: string, n: number, current: () => string, stop: () => void) {
  const [, setTick] = useState(0)
  const [navWall, setNavWall] = useState<Wall | null>(null)
  useEffect(() => {
    setNavWall(null)
    let live = true
    void phishing.ready().then(() => {
      phishing.maybeRefresh()
      if (!live) return
      setTick((t) => t + 1)
      const u = current()
      const late = u && u !== src ? blockedPage(u) : null
      if (late) {
        stop()
        setNavWall({ url: u, v: late })
      }
    })
    return () => void (live = false)
  }, [src, n])
  const srcV = blockedPage(src)
  const wall: Wall | null = srcV ? { url: src, v: srcV } : navWall
  /** react-native-webview's onShouldStartLoadWithRequest: a listed page in the main frame is not loaded. */
  const guard = (req: { url: string; isTopFrame?: boolean }) => {
    if (req.isTopFrame === false) return true
    const v = blockedPage(req.url)
    if (!v) return true
    setNavWall({ url: req.url, v })
    return false
  }
  const clear = () => (setNavWall(null), setTick((t) => t + 1))
  return { wall, fromSrc: !!srcV, guard, clear }
}

export function PhishingWall({ wall, back, proceed }: { wall: Wall; back: () => void; proceed: () => void }) {
  const [sure, setSure] = useState(false)
  return (
    <ScrollView style={{ flex: 1, backgroundColor: C.bg }} contentContainerStyle={{ paddingHorizontal: PAD, paddingTop: 48, paddingBottom: 30, gap: 18 }}>
      <View style={{ width: 64, height: 64, borderRadius: 32, backgroundColor: C.negBg, alignItems: 'center', justifyContent: 'center' }}>
        <Icon name="alert" size={32} color={C.neg} weight="fill" />
      </View>
      <T w="s" style={{ fontSize: 26, lineHeight: 32, color: C.neg }}>
        Phishing site
      </T>
      <T w="m" style={{ fontSize: 16, color: C.text }}>
        {wall.v.host}
      </T>
      <T style={{ fontSize: 15, lineHeight: 22, color: C.text }}>{phishingMessage(wall.v)}</T>
      <T style={{ fontSize: 14, lineHeight: 20, color: C.text2 }}>Never enter your recovery phrase on a website. Open the real site from your favorites or from an address you know yourself.</T>
      <View style={{ paddingTop: 8 }}>
        <Btn primary title="Leave this site" onPress={back} />
      </View>
      {sure ? (
        <Pressable onPress={() => (openAnyway(wall.v.host), proceed())} hitSlop={8} style={{ alignSelf: 'flex-start', paddingVertical: 6 }}>
          <T w="m" style={{ fontSize: 13.5, color: C.neg }}>
            Open {wall.v.host}. The wallet still won't sign anything for it
          </T>
        </Pressable>
      ) : (
        <Pressable onPress={() => setSure(true)} hitSlop={8} style={{ alignSelf: 'flex-start', paddingVertical: 6 }}>
          <T style={{ fontSize: 13, color: C.text3, textDecorationLine: 'underline' }}>open anyway</T>
        </Pressable>
      )}
    </ScrollView>
  )
}
