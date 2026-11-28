// [FORK:download] 歌曲下载核心逻辑
import {
  handleGetOnlineMusicUrl,
  handleGetOnlinePicUrl,
} from '@/core/music/utils'
import { getLyricInfo as getOnlineLyricInfo } from '@/core/music/online'
import { downloadFile, existsFile, mkdir, moveFile, unlink, writeFile } from '@/utils/fs'
import { writeLyric, writeMetadata, writePic } from '@/utils/localMediaMetadata'
import { formatMusicName, requestStoragePermission, TEMP_FILE_PATH, toast } from '@/utils/tools'
import settingState from '@/store/setting/state'
import { getData, saveData } from '@/plugins/storage'
import {
  downloadIndexStorageKey,
  getDownloadConfig,
} from './config'

export type DownloadStatus = 'downloading' | 'completed' | 'error'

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

export interface DownloadRecord {
  key: string
  name: string
  singer: string
  source: LX.Source
  songId: string
  quality: LX.Quality
  ext: LX.Download.FileExt
  filePath: string
  lyricPath: string | null
  createdAt: number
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

const illegalFileNameRxp = /[\\/:*?"<>|\r\n\t]/g
export const sanitizeFileName = (name: string) => {
  const result = name.replace(illegalFileNameRxp, '_').replace(/[. ]+$/, '').trim()
  return result || 'unknown'
}

const getLyricPath = (filePath: string) => filePath.replace(/\.[^./\\]+$/, '.lrc')

const getUniqueFilePath = async(dir: string, baseName: string, ext: string) => {
  let filePath = `${dir}/${baseName}.${ext}`
  let index = 1
  while (await existsFile(filePath).catch(() => false)) {
    index++
    filePath = `${dir}/${baseName} (${index}).${ext}`
    if (index >= 100) break
  }
  return filePath
}

const tasks = new Map<string, DownloadTaskState>()
const listeners = new Set<() => void>()

const emitUpdated = () => {
  setImmediate(() => {
    for (const listener of listeners) listener()
  })
}

export const onDownloadUpdated = (listener: () => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export const getDownloadTask = (key: string) => tasks.get(key)
export const clearDownloadTask = (key: string) => { tasks.delete(key) }

let index: Record<string, DownloadRecord> | null = null
let indexPromise: Promise<Record<string, DownloadRecord>> | null = null

const getIndex = async(): Promise<Record<string, DownloadRecord>> => {
  if (index) return index
  if (indexPromise) return indexPromise
  const promise: Promise<Record<string, DownloadRecord>> = getData<Record<string, DownloadRecord>>(downloadIndexStorageKey).catch(() => null).then((saved) => {
    const result: Record<string, DownloadRecord> = saved ?? {}
    index = result
    return result
  }).finally(() => {
    indexPromise = null
  })
  indexPromise = promise
  return promise
}

const saveIndex = async() => {
  if (!index) return
  await saveData(downloadIndexStorageKey, index).catch(() => {})
}

export const getDownloadedRecord = async(key: string): Promise<DownloadRecord | null> => {
  const idx = await getIndex()
  const record = idx[key]
  if (!record) return null
  // 文件被外部删除时清理记录
  if (!await existsFile(record.filePath).catch(() => false)) {
    delete idx[key]
    void saveIndex()
    emitUpdated()
    return null
  }
  return record
}

export const isMusicDownloaded = async(key: string) => (await getDownloadedRecord(key)) != null

export const deleteDownloadedMusic = async(musicInfo: LX.Music.MusicInfo | LX.Download.ListItem) => {
  const key = getMusicKey(musicInfo)
  const idx = await getIndex()
  const record = idx[key]
  let filePath = record?.filePath ?? null
  let lyricPath = record?.lyricPath ?? null

  if ('progress' in musicInfo) {
    if (!filePath) filePath = musicInfo.metadata.filePath
  }

  if (filePath) {
    await unlink(filePath).catch(() => {})
    if (!lyricPath) lyricPath = getLyricPath(filePath)
    if (lyricPath) await unlink(lyricPath).catch(() => {})
  }

  if (record) {
    delete idx[key]
    await saveIndex()
  }
  tasks.delete(key)
  emitUpdated()
}

export const startDownload = async(musicInfo: LX.Music.MusicInfoOnline, quality: LX.Quality) => {
  const key = getMusicKey(musicInfo)
  const running = tasks.get(key)
  if (running?.status == 'downloading') return

  if (await isMusicDownloaded(key)) {
    toast(global.i18n.t('download_already_tip'))
    return
  }

  const task: DownloadTaskState = {
    key,
    status: 'downloading',
    progress: 0,
    musicInfo,
  }
  tasks.set(key, task)
  emitUpdated()

  let tempPath = ''
  let finalPath = ''
  let lyricPath = ''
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

    if (!await existsFile(config.savePath).catch(() => false)) {
      try {
        await mkdir(config.savePath)
      } catch (err) {
        // 目录已存在时部分实现会抛错
        if (!await existsFile(config.savePath).catch(() => false)) throw err
      }
    }
    const baseName = sanitizeFileName(formatMusicName(settingState.setting['download.fileName'], name, singer)).slice(0, 70)
    // 先下载到隐藏临时文件，成功后再改名，避免半成品被当成完整歌曲
    tempPath = `${config.savePath}/.download_${Date.now()}_${Math.random().toString(36).slice(2)}.${ext}`

    toast(global.i18n.t('download_start_tip', { name }))
    const { promise } = downloadFile(result.url, tempPath, {
      progressInterval: 300,
      connectionTimeout: 20000,
      readTimeout: 60000,
      progress({ contentLength, bytesWritten }) {
        if (contentLength > 0) {
          task.progress = Math.min(99, Math.floor(bytesWritten / contentLength * 100))
        }
        emitUpdated()
      },
    })
    const downloadResult = await promise
    if (downloadResult.statusCode && (downloadResult.statusCode < 200 || downloadResult.statusCode >= 300)) {
      throw new Error(`HTTP ${downloadResult.statusCode}`)
    }
    if (!await existsFile(tempPath).catch(() => false)) throw new Error('file not found')
    // 下载完成后再确定最终文件名，尽量降低重名冲突
    finalPath = await getUniqueFilePath(config.savePath, baseName, ext)
    await moveFile(tempPath, finalPath)
    tempPath = ''
    moved = true
    if (!await existsFile(finalPath).catch(() => false)) throw new Error('move file failed')

    // 写入歌曲信息
    await writeMetadata(finalPath, { name, singer, albumName }).catch(() => {})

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
        await writePic(finalPath, picPath)
      } catch {}
      await unlink(picPath).catch(() => {})
    }

    // 写入歌词（内嵌 + 同名 .lrc 文件）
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
    if (lyric) {
      await writeLyric(finalPath, lyric).catch(() => {})
      lyricPath = getLyricPath(finalPath)
      await writeFile(lyricPath, lyric).catch(() => {
        lyricPath = ''
      })
    }

    const idx = await getIndex()
    idx[key] = {
      key,
      name,
      singer,
      source: targetMusicInfo.source,
      songId: targetMusicInfo.id,
      quality: actualQuality,
      ext,
      filePath: finalPath,
      lyricPath: lyricPath || null,
      createdAt: Date.now(),
    }
    await saveIndex()

    task.status = 'completed'
    task.progress = 100
    emitUpdated()
    toast(global.i18n.t('download_success_tip'))
  } catch (err: any) {
    if (tempPath) await unlink(tempPath).catch(() => {})
    if (moved && finalPath) await unlink(finalPath).catch(() => {})
    if (lyricPath) await unlink(lyricPath).catch(() => {})
    task.status = 'error'
    task.progress = 0
    task.errorMessage = err?.message ?? String(err)
    emitUpdated()
    toast(global.i18n.t('download_failed_tip', { message: task.errorMessage }), 'long')
  }
}
