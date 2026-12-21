// [FORK:download] 统一下载流程：先判断本地文件，再选择覆盖方式与音质
import { useRef } from 'react'
import { toast } from '@/utils/tools'
import { useI18n } from '@/lang'
import {
  getAvailableQualitys,
  getDownloadTask,
  getMusicKey,
  startDownload,
  type DownloadMode,
} from '@/core/download'
import { getLocalAudioSummary } from '@/core/download/localFiles'
import DownloadModeModal, { type DownloadModeModalType } from '@/components/DownloadModeModal'
import DownloadQualityModal, { type DownloadQualityModalType } from '@/components/DownloadQualityModal'

export const useDownloadAction = () => {
  const t = useI18n()
  const qualityModalRef = useRef<DownloadQualityModalType>(null)
  const modeModalRef = useRef<DownloadModeModalType>(null)

  const showQuality = (musicInfo: LX.Music.MusicInfoOnline, qualitys: ReturnType<typeof getAvailableQualitys>, mode: DownloadMode) => {
    qualityModalRef.current?.show({
      qualitys,
      onConfirm: (quality) => {
        void startDownload(musicInfo, quality, mode)
      },
    })
  }

  const showDownload = async(musicInfo: LX.Music.MusicInfo | LX.Download.ListItem) => {
    if ('progress' in musicInfo) {
      toast(t('download_already_tip'))
      return
    }
    if (musicInfo.source == 'local') {
      toast(t('download_local_tip'))
      return
    }
    const task = getDownloadTask(getMusicKey(musicInfo))
    if (task?.status == 'downloading') {
      toast(t('download_downloading_tip', { progress: task.progress }))
      return
    }
    const onlineMusicInfo = musicInfo as LX.Music.MusicInfoOnline
    const qualitys = getAvailableQualitys(onlineMusicInfo)
    if (!qualitys.length) {
      toast(t('download_no_quality_tip'))
      return
    }
    const localFile = await getLocalAudioSummary(onlineMusicInfo)
    if (localFile) {
      modeModalRef.current?.show({
        localFile,
        onChoose: (mode) => {
          showQuality(onlineMusicInfo, qualitys, mode)
        },
      })
      return
    }
    showQuality(onlineMusicInfo, qualitys, 'normal')
  }

  return {
    showDownload,
    downloadModal: (
      <>
        <DownloadModeModal ref={modeModalRef} />
        <DownloadQualityModal ref={qualityModalRef} />
      </>
    ),
  }
}
