// The found update with its button, shown in Settings under «Check for updates».
import { ActivityIndicator, Pressable, View } from 'react-native'
import { Btn, C, Icon, T, st } from './ui'
import { hideUpdate, installUpdate, useUpdate } from './update'

export function UpdateBanner({ inSettings = false }: { inSettings?: boolean }) {
  const { state, hidden } = useUpdate()
  if (state.phase === 'none' || (!inSettings && hidden && state.phase === 'ready' && !state.error)) return null
  const { info } = state
  return (
    <View style={[st.well, { paddingVertical: 14, gap: 10 }]}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <Icon name="download" size={20} color={C.text2} />
        <View style={{ flex: 1 }}>
          <T w="s">
            Update available: {info.version}
            {info.beta ? <T style={{ color: C.warn }}> · beta</T> : null}
          </T>
          {info.notes ? (
            <T numberOfLines={2} style={{ color: C.text3, fontSize: 13, marginTop: 2 }}>
              {info.notes}
            </T>
          ) : null}
        </View>
        {state.phase === 'ready' && !inSettings ? (
          <Pressable hitSlop={10} onPress={hideUpdate}>
            <Icon name="x" size={16} color={C.text3} />
          </Pressable>
        ) : null}
      </View>
      {state.phase === 'loading' ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
          <ActivityIndicator size="small" color={C.text2} />
          <T style={{ color: C.text2, fontSize: 13.5 }}>Downloading and checking the file…</T>
        </View>
      ) : state.phase === 'installing' ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
          <ActivityIndicator size="small" color={C.text2} />
          <T style={{ flex: 1, color: C.text2, fontSize: 13.5, lineHeight: 19 }}>Installing the update. The wallet will close for a second: open it again to get the new version.</T>
        </View>
      ) : state.phase === 'permission' ? (
        <T style={{ color: C.text2, fontSize: 13.5, lineHeight: 19 }}>Android will ask for permission to install apps from QWallet. Allow it and come back: the install will start on its own.</T>
      ) : (
        <Btn small primary icon="download" title="Update" onPress={() => void installUpdate()} />
      )}
      {state.error ? <T style={{ color: C.neg, fontSize: 13, lineHeight: 18 }}>{state.error}</T> : null}
    </View>
  )
}
