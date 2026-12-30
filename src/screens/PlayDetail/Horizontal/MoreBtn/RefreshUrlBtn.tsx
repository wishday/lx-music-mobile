// [FORK:refresh-url] 播放详情页重新获取播放地址按钮（横屏）
import { TouchableOpacity } from 'react-native'
import { Icon } from '@/components/common/Icon'
import { createStyle } from '@/utils/tools'
import { useTheme } from '@/store/theme/hook'
import { usePlayMusicInfo } from '@/store/player/hook'
import { canRefreshCurrentMusic, refreshCurrentMusicUrl } from '@/core/player/refreshMusicUrl'
import { BTN_ICON_SIZE, BTN_WIDTH } from './Btn'

export default () => {
  const theme = useTheme()
  const playMusicInfo = usePlayMusicInfo()
  const supported = canRefreshCurrentMusic(playMusicInfo.musicInfo)

  const handlePress = () => {
    void refreshCurrentMusicUrl()
  }

  return (
    <TouchableOpacity
      style={{ ...styles.btn, width: BTN_WIDTH, height: BTN_WIDTH, opacity: supported ? 1 : 0.4 }}
      activeOpacity={0.5}
      disabled={!supported}
      onPress={handlePress}
    >
      <Icon name="available_updates" color={theme['c-font-label']} size={BTN_ICON_SIZE} />
    </TouchableOpacity>
  )
}

const styles = createStyle({
  btn: {
    marginBottom: 5,
    justifyContent: 'center',
    alignItems: 'center',
    shadowOpacity: 1,
    textShadowRadius: 1,
  },
})
