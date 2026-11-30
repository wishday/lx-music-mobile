// [FORK:download] 歌曲列表菜单的下载入口，复用统一下载流程
import { useDownloadAction } from '@/components/DownloadAction'

export const useDownloadMenuAction = () => {
  const { showDownload, downloadModal } = useDownloadAction()
  return {
    showDownload,
    downloadModal,
  }
}
