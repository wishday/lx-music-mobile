// [FORK:download] 播放详情页下载按钮（横屏）
import { useRef } from 'react'
import { TouchableOpacity } from 'react-native'
import { Icon } from '@/components/common/Icon'
import Text from '@/components/common/Text'
import { useTheme } from '@/store/theme/hook'
import { useI18n } from '@/lang'
import { createStyle, toast } from '@/utils/tools'
import playerState from '@/store/player/state'
import { useDownloadButtonInfo } from '@/core/download/hook'
import { getAvailableQualitys, startDownload } from '@/core/download'
import DownloadQualityModal, { type DownloadQualityModalType } from '@/components/DownloadQualityModal'
import DownloadSettingsModal, { type DownloadSettingsModalType } from '@/components/DownloadSettingsModal'
import { BTN_ICON_SIZE, BTN_WIDTH } from './Btn'

export default () => {
  const theme = useTheme()
  const t = useI18n()
  const { status, progress } = useDownloadButtonInfo()
  const qualityModalRef = useRef<DownloadQualityModalType>(null)
  const settingsModalRef = useRef<DownloadSettingsModalType>(null)

  const handlePress = () => {
    const musicInfo = playerState.playMusicInfo.musicInfo
    if (!musicInfo) return
    if ('progress' in musicInfo) {
      toast(t('download_already_tip'))
      return
    }
    if (musicInfo.source == 'local') {
      toast(t('download_local_tip'))
      return
    }
    if (status == 'downloading') {
      toast(t('download_downloading_tip', { progress }))
      return
    }
    if (status == 'completed') {
      toast(t('download_already_tip'))
      return
    }
    const qualitys = getAvailableQualitys(musicInfo)
    if (!qualitys.length) {
      toast(t('download_no_quality_tip'))
      return
    }
    qualityModalRef.current?.show({
      qualitys,
      onConfirm: (quality) => {
        void startDownload(musicInfo, quality)
      },
    })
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
      <DownloadQualityModal ref={qualityModalRef} />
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
