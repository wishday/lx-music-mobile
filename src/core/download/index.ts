// [FORK:download] 歌曲下载核心逻辑（以文件系统为唯一状态，不再维护持久化索引）
import {
  handleGetOnlineMusicUrl,
  handleGetOnlinePicUrl,
} from '@/core/music/utils'
import { getLyricInfo as getOnlineLyricInfo } from '@/core/music/online'
import { downloadFile, existsFile, mkdir, moveFile, unlink, writeFile } from '@/utils/fs'
import { writeLyric, writeMetadata, writePic } from '@/utils/localMediaMetadata'
import { formatMusicName, requestStoragePermission, TEMP_FILE_PATH, toast } from '@/utils/tools'
import settingState from '@/store/setting/state'
import { getDownloadConfig } from './config'
import {
  findLocalDownloadVersions,
  getLyricPath,
  releaseBase,
  reserveBase,
  reserveFreeBase,
  sanitizeFileName,
} from './localFiles'

export type DownloadStatus = 'downloading' | 'completed' | 'error'
export type DownloadMode = 'normal' | 'overwrite' | 'version'

export interface DownloadQualityItem {
  quality: LX.Quality
  size: string | null
}

export interface DownloadTaskState {
  key: string
  status: DownloadStatus
  progress: number
  errorMessage?: string
  musicInfo: LX.Music.MusicInfoOnline
}

// 下载音质按从高到低排序
export const QUALITY_ORDER: LX.Quality[] = ['flac24bit', 'flac', 'ape', 'wav', '320k', '192k', '128k']

export const getMusicKey = (musicInfo: LX.Music.MusicInfo | LX.Download.ListItem): string => {
  if ('progress' in musicInfo) {
    const info = musicInfo.metadata.musicInfo
    return `${info.source}_${info.id}`
  }
  return `${musicInfo.source}_${musicInfo.id}`
}

export const getAvailableQualitys = (musicInfo: LX.Music.MusicInfoOnline): DownloadQualityItem[] => {
  const qualitys = musicInfo.meta._qualitys || {}
  const support = global.lx.qualityList[musicInfo.source]
  let list = QUALITY_ORDER.filter((quality) => {
    if (!qualitys[quality]) return false
    return support == null || support.includes(quality)
  })
  // 部分音源没有返回支持的音质列表，此时回退到歌曲自身的音质信息
  if (!list.length) list = QUALITY_ORDER.filter((quality) => !!qualitys[quality])
  return list.map((quality) => ({ quality, size: qualitys[quality]?.size ?? null }))
}

export const getQualityName = (quality: LX.Quality): string => {
  switch (quality) {
    case 'flac24bit': return 'FLAC 24bit'
    case 'flac': return 'FLAC'
    case 'ape': return 'APE'
    case 'wav': return 'WAV'
    default: return quality
  }
}

export const getExtByQuality = (quality: LX.Quality): LX.Download.FileExt => {
  switch (quality) {
    case 'flac':
    case 'flac24bit':
      return 'flac'
    case 'ape':
      return 'ape'
    case 'wav':
      return 'wav'
    default:
      return 'mp3'
  }
}

export { sanitizeFileName }

export type DownloadUpdateType = 'progress' | 'status' | 'files'

export interface DownloadUpdate {
  // 关联的歌曲 key；null 表示影响范围不明确的文件变化
  key: string | null
  type: DownloadUpdateType
}

const tasks = new Map<string, DownloadTaskState>()
const listeners = new Set<(update: DownloadUpdate) => void>()

const emitUpdated = (update: DownloadUpdate) => {
  setImmediate(() => {
    for (const listener of listeners) listener(update)
  })
}

export const onDownloadUpdated = (listener: (update: DownloadUpdate) => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export const getDownloadTask = (key: string) => tasks.get(key)
export const clearDownloadTask = (key: string) => { tasks.delete(key) }

const fileExists = async(path: string) => existsFile(path).catch(() => false)

// 删除指定的单个版本（音频 + 同名歌词）
export const deleteDownloadedVersion = async(filePath: string) => {
  await unlink(filePath).catch(() => {})
  await unlink(getLyricPath(filePath)).catch(() => {})
  emitUpdated({ key: null, type: 'files' })
}

// 根据本地文件情况与音质扩展名确定本次写入的目标 base
const resolveTargetBase = async(
  dir: string,
  baseName: string,
  ext: string,
  mode: DownloadMode,
  local: Awaited<ReturnType<typeof findLocalDownloadVersions>>,
): Promise<string | null> => {
  if (mode == 'version' || !local.hasAudio) return reserveFreeBase(dir, baseName)

  if (local.audios.length == 1) {
    // 只有一个已下载版本：直接替换该版本（可能是 base (n)）
    const base = local.audios[0].base
    return reserveBase(base) ? base : reserveFreeBase(dir, baseName)
  }

  // 多个版本：存在同 base 的同格式音频时替换它，否则另找空闲 base
  const sameTarget = local.audios.some(item => item.base == baseName && item.ext == ext)
  if (sameTarget) {
    return reserveBase(baseName) ? baseName : reserveFreeBase(dir, baseName)
  }
  return reserveFreeBase(dir, baseName)
}

export const startDownload = async(
  musicInfo: LX.Music.MusicInfoOnline,
  quality: LX.Quality,
  mode: DownloadMode = 'normal',
) => {
  const key = getMusicKey(musicInfo)
  const running = tasks.get(key)
  if (running?.status == 'downloading') return

  const task: DownloadTaskState = {
    key,
    status: 'downloading',
    progress: 0,
    musicInfo,
  }
  tasks.set(key, task)
  emitUpdated({ key, type: 'status' })

  let tempPath = ''
  let finalPath = ''
  let lyricPath = ''
  let backupAudioPath = ''
  let backupLyricPath = ''
  let targetLyricPath = ''
  let obsoleteAudioPath = ''
  let reserved: string | null = null
  let moved = false
  try {
    const granted = await requestStoragePermission()
    if (!granted) throw new Error(global.i18n.t('download_permission_tip'))

    const config = await getDownloadConfig()
    const result = await handleGetOnlineMusicUrl({
      musicInfo,
      quality,
      isRefresh: true,
      allowToggleSource: true,
      onToggleSource: () => {},
    })
    const targetMusicInfo = result.musicInfo
    const actualQuality = result.quality || quality
    const ext = getExtByQuality(actualQuality)
    const name = targetMusicInfo.name || musicInfo.name
    const singer = targetMusicInfo.singer || musicInfo.singer
    const albumName = targetMusicInfo.meta.albumName || musicInfo.meta.albumName

    if (!await fileExists(config.savePath)) {
      try {
        await mkdir(config.savePath)
      } catch (err) {
        // 目录已存在时部分实现会抛错
        if (!await fileExists(config.savePath)) throw err
      }
    }
    const baseName = sanitizeFileName(formatMusicName(settingState.setting['download.fileName'], name, singer)).slice(0, 70)
    const local = await findLocalDownloadVersions(musicInfo, baseName)
    // 本地已有文件但调用方没指定处理方式时，默认覆盖替换
    const realMode: DownloadMode = mode == 'normal' && local.hasAudio ? 'overwrite' : mode
    const targetBase = await resolveTargetBase(config.savePath, baseName, ext, realMode, local)
    if (!targetBase) throw new Error(global.i18n.t('download_failed_tip', { message: 'no available file name' }))
    reserved = targetBase
    finalPath = `${config.savePath}/${targetBase}.${ext}`
    targetLyricPath = getLyricPath(finalPath)
    // 只有一个已下载音频且新旧格式不同时，成功替换后需要移除旧格式文件
    if (realMode == 'overwrite' && local.audios.length == 1 &&
      local.audios[0].base == targetBase && local.audios[0].path != finalPath) {
      obsoleteAudioPath = local.audios[0].path
    }
    // 先下载到隐藏临时文件，成功后再改名，避免半成品被当成完整歌曲
    tempPath = `${config.savePath}/.download_${Date.now()}_${Math.random().toString(36).slice(2)}.${ext}`

    toast(global.i18n.t('download_start_tip', { name }))
    const { promise } = downloadFile(result.url, tempPath, {
      progressInterval: 3000,
      connectionTimeout: 20000,
      readTimeout: 60000,
      progress({ contentLength, bytesWritten }) {
        if (contentLength > 0) {
          task.progress = Math.min(99, Math.floor(bytesWritten / contentLength * 100))
        }
        emitUpdated({ key, type: 'progress' })
      },
    })
    const downloadResult = await promise
    if (downloadResult.statusCode && (downloadResult.statusCode < 200 || downloadResult.statusCode >= 300)) {
      throw new Error(`HTTP ${downloadResult.statusCode}`)
    }
    if (!await fileExists(tempPath)) throw new Error('file not found')

    // 在临时文件上写入歌曲信息，避免替换失败时污染旧文件
    await writeMetadata(tempPath, { name, singer, albumName }).catch(() => {})

    // 写入封面
    let picUrl = targetMusicInfo.meta.picUrl ?? null
    if (!picUrl) {
      picUrl = await handleGetOnlinePicUrl({
        musicInfo: targetMusicInfo,
        isRefresh: false,
        allowToggleSource: true,
        onToggleSource: () => {},
      }).then((res) => res.url).catch(() => null)
    }
    if (picUrl) {
      await mkdir(TEMP_FILE_PATH).catch(() => {})
      const picPath = `${TEMP_FILE_PATH}/download_cover_${Date.now()}.jpg`
      try {
        await downloadFile(picUrl, picPath, {
          connectionTimeout: 10000,
          readTimeout: 20000,
        }).promise
        await writePic(tempPath, picPath)
      } catch {}
      await unlink(picPath).catch(() => {})
    }

    // 获取歌词（内嵌写入临时文件，同名 .lrc 文件在替换成功后再写）
    let lyric = ''
    try {
      const lyricInfo = await getOnlineLyricInfo({
        musicInfo: targetMusicInfo,
        isRefresh: false,
        allowToggleSource: true,
        onToggleSource: () => {},
      })
      lyric = (lyricInfo.rawlrcInfo?.lyric || lyricInfo.lyric || '').trim()
    } catch {}
    if (lyric) await writeLyric(tempPath, lyric).catch(() => {})

    // 替换前备份旧目标文件，失败时回滚
    if (await fileExists(finalPath)) {
      backupAudioPath = `${config.savePath}/.download_backup_${Date.now()}_${Math.random().toString(36).slice(2)}.${ext}`
      await moveFile(finalPath, backupAudioPath)
    }
    if (await fileExists(targetLyricPath)) {
      backupLyricPath = `${config.savePath}/.download_backup_${Date.now()}_${Math.random().toString(36).slice(2)}.lrc`
      await moveFile(targetLyricPath, backupLyricPath)
    }

    await moveFile(tempPath, finalPath)
    tempPath = ''
    moved = true
    if (!await fileExists(finalPath)) throw new Error('move file failed')

    if (lyric) {
      let written = false
      try {
        await writeFile(targetLyricPath, lyric)
        written = await fileExists(targetLyricPath)
      } catch {}
      if (written) {
        lyricPath = targetLyricPath
      } else if (backupLyricPath) {
        // 新歌词写入失败时恢复旧歌词，避免歌词丢失
        await moveFile(backupLyricPath, targetLyricPath).catch(() => {})
        backupLyricPath = ''
      }
    }

    // 成功后再清理备份与旧格式文件
    if (obsoleteAudioPath) await unlink(obsoleteAudioPath).catch(() => {})
    if (backupAudioPath) await unlink(backupAudioPath).catch(() => {})
    if (backupLyricPath) await unlink(backupLyricPath).catch(() => {})
    backupAudioPath = ''
    backupLyricPath = ''

    task.status = 'completed'
    task.progress = 100
    emitUpdated({ key, type: 'status' })
    toast(global.i18n.t('download_success_tip'))
  } catch (err: any) {
    if (tempPath) await unlink(tempPath).catch(() => {})
    if (lyricPath) await unlink(lyricPath).catch(() => {})
    if (moved && finalPath) await unlink(finalPath).catch(() => {})
    // 恢复旧文件
    if (backupAudioPath && finalPath) await moveFile(backupAudioPath, finalPath).catch(() => {})
    if (backupLyricPath && targetLyricPath) await moveFile(backupLyricPath, targetLyricPath).catch(() => {})
    task.status = 'error'
    task.progress = 0
    task.errorMessage = err?.message ?? String(err)
    emitUpdated({ key, type: 'status' })
    toast(global.i18n.t('download_failed_tip', { message: task.errorMessage }), 'long')
  } finally {
    if (reserved) releaseBase(reserved)
  }
}
