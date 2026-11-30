// [FORK:download] 下载按钮状态 hook（以本地文件为准）
import { useEffect, useState } from 'react'
import playerState from '@/store/player/state'
import { existsFile } from '@/utils/fs'
import { hasLocalDownload } from './localFiles'
import {
  clearDownloadTask,
  getDownloadTask,
  getMusicKey,
  onDownloadUpdated,
} from './index'

export type DownloadButtonStatus = 'idle' | 'downloading' | 'completed' | 'unsupported'

export interface DownloadButtonInfo {
  status: DownloadButtonStatus
  progress: number
}

const getButtonInfo = async(): Promise<DownloadButtonInfo> => {
  const musicInfo = playerState.playMusicInfo.musicInfo
  if (!musicInfo) return { status: 'unsupported', progress: 0 }
  if ('progress' in musicInfo) {
    return await existsFile(musicInfo.metadata.filePath).catch(() => false)
      ? { status: 'completed', progress: 100 }
      : { status: 'idle', progress: 0 }
  }
  if (musicInfo.source == 'local') return { status: 'unsupported', progress: 0 }

  const key = getMusicKey(musicInfo)
  const task = getDownloadTask(key)
  if (task?.status == 'downloading') return { status: 'downloading', progress: task.progress }

  // 文件可能已被外部删除，每次都扫描本地文件
  if (await hasLocalDownload(musicInfo)) return { status: 'completed', progress: 100 }
  if (task?.status == 'completed') clearDownloadTask(key)
  return { status: 'idle', progress: 0 }
}

export const useDownloadButtonInfo = () => {
  const [info, setInfo] = useState<DownloadButtonInfo>({ status: 'idle', progress: 0 })

  useEffect(() => {
    let canceled = false
    let seq = 0
    const update = () => {
      const current = ++seq
      void getButtonInfo().then((_info) => {
        if (canceled || current != seq) return
        setInfo(_info)
      }).catch(() => {})
    }
    update()
    global.state_event.on('playMusicInfoChanged', update)
    const off = onDownloadUpdated(update)
    return () => {
      canceled = true
      global.state_event.off('playMusicInfoChanged', update)
      off()
    }
  }, [])

  return info
}
