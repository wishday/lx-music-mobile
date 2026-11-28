// [FORK:download] 歌曲列表菜单的下载入口，复用音质选择弹窗
import { useRef } from 'react'
import { toast } from '@/utils/tools'
import { useI18n } from '@/lang'
import { getAvailableQualitys, startDownload } from '@/core/download'
import DownloadQualityModal, { type DownloadQualityModalType } from '@/components/DownloadQualityModal'

export const useDownloadMenuAction = () => {
  const t = useI18n()
  const modalRef = useRef<DownloadQualityModalType>(null)

  const showDownload = (musicInfo: LX.Music.MusicInfo | LX.Download.ListItem) => {
    if ('progress' in musicInfo) {
      toast(t('download_already_tip'))
      return
    }
    if (musicInfo.source == 'local') {
      toast(t('download_local_tip'))
      return
    }
    const onlineMusicInfo = musicInfo as LX.Music.MusicInfoOnline
    const qualitys = getAvailableQualitys(onlineMusicInfo)
    if (!qualitys.length) {
      toast(t('download_no_quality_tip'))
      return
    }
    modalRef.current?.show({
      qualitys,
      onConfirm: (quality) => {
        void startDownload(onlineMusicInfo, quality)
      },
    })
  }

  return {
    showDownload,
    downloadModal: <DownloadQualityModal ref={modalRef} />,
  }
}
