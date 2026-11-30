// [FORK:download] 播放详情页下载按钮（横屏）
import { useRef } from 'react'
import { TouchableOpacity } from 'react-native'
import { Icon } from '@/components/common/Icon'
import Text from '@/components/common/Text'
import { useTheme } from '@/store/theme/hook'
import { createStyle } from '@/utils/tools'
import playerState from '@/store/player/state'
import { useDownloadButtonInfo } from '@/core/download/hook'
import { useDownloadAction } from '@/components/DownloadAction'
import DownloadSettingsModal, { type DownloadSettingsModalType } from '@/components/DownloadSettingsModal'
import { BTN_ICON_SIZE, BTN_WIDTH } from './Btn'

export default () => {
  const theme = useTheme()
  const { status, progress } = useDownloadButtonInfo()
  const { showDownload, downloadModal } = useDownloadAction()
  const settingsModalRef = useRef<DownloadSettingsModalType>(null)

  const handlePress = () => {
    const musicInfo = playerState.playMusicInfo.musicInfo
    if (!musicInfo) return
    void showDownload(musicInfo)
  }

  const handleLongPress = () => {
    const musicInfo = playerState.playMusicInfo.musicInfo
    if (!musicInfo) return
    settingsModalRef.current?.show({ musicInfo })
  }

  return (
    <>
      <TouchableOpacity
        style={{ ...styles.btn, width: BTN_WIDTH, height: BTN_WIDTH, opacity: status == 'unsupported' ? 0.4 : 1 }}
        activeOpacity={0.5}
        onPress={handlePress}
        onLongPress={handleLongPress}
      >
        {status == 'downloading'
          ? <Text size={10} color={theme['c-primary']}>{progress}%</Text>
          : <Icon
              name={status == 'completed' ? 'checkbox-marked' : 'download-2'}
              color={status == 'completed' ? theme['c-primary'] : theme['c-font-label']}
              size={BTN_ICON_SIZE}
            />}
      </TouchableOpacity>
      {downloadModal}
      <DownloadSettingsModal ref={settingsModalRef} />
    </>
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
