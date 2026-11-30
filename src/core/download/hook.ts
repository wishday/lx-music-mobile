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
  type DownloadUpdate,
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
    const handleDownloadUpdate = (event: DownloadUpdate) => {
      const musicInfo = playerState.playMusicInfo.musicInfo
      if (!musicInfo) return
      const isLocalMusic = 'progress' in musicInfo || musicInfo.source == 'local'

      if (event.type == 'progress') {
        // 进度事件只用于当前正在下载的在线歌曲，不触发文件扫描
        if (isLocalMusic) return
        const key = getMusicKey(musicInfo)
        if (event.key != null && event.key != key) return
        const task = getDownloadTask(event.key ?? key)
        if (task?.status != 'downloading') return
        setInfo((prev) => {
          if (prev.status == 'downloading' && prev.progress == task.progress) return prev
          return { status: 'downloading', progress: task.progress }
        })
        return
      }

      // 状态/文件变化只处理当前歌曲，避免其他歌曲的下载/删除引发无效扫描
      if (event.key != null) {
        if (isLocalMusic || event.key != getMusicKey(musicInfo)) return
      }
      update()
    }

    update()
    global.state_event.on('playMusicInfoChanged', update)
    const off = onDownloadUpdated(handleDownloadUpdate)
    return () => {
      canceled = true
      global.state_event.off('playMusicInfoChanged', update)
      off()
    }
  }, [])

  return info
}
