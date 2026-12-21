// [FORK:download] 歌曲下载核心逻辑（以文件系统为唯一状态，不再维护持久化索引）
import {
  handleGetOnlineMusicUrl,
  handleGetOnlinePicUrl,
} from '@/core/music/utils'
import { getLyricInfo as getOnlineLyricInfo } from '@/core/music/online'
import { downloadFile, existsFile, mkdir, moveFile, unlink, writeFile } from '@/utils/fs'
import { writeLyric, writeMetadata, writePic } from '@/utils/localMediaMetadata'
import { requestStoragePermission, TEMP_FILE_PATH, toast } from '@/utils/tools'
import { getDownloadConfig } from './config'
import {
  AUDIO_EXTS,
  buildDownloadBaseName,
  createFileProbe,
  estimateBitrateKbps,
  findLocalDownloadVersions,
  getBaseFromPath,
  getLyricPath,
  releaseBase,
  reserveBase,
  reserveFreeBase,
  sanitizeFileName,
  type FileProbe,
} from './localFiles'

export type DownloadStatus = 'downloading' | 'completed' | 'error'
export type DownloadMode = 'normal' | 'overwrite' | 'version'

export interface DownloadQualityItem {
  quality: LX.Quality
  size: string | null
  // 按 “接口给的文件大小 ÷ 时长” 估算的平均码率，时长或大小缺失时为 null
  bitrateKbps: number | null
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

// 把 sizeFormate 生成的 `"28.60 MiB"` 解析回字节数（兼容 kB/MB 这类十进制写法）
const parseSizeText = (size: string | null) => {
  if (!size) return 0
  const match = size.match(/^([\d.]+)\s*(B|KiB|MiB|GiB|TiB|KB|MB|GB|TB|K|M|G|T)?$/i)
  if (!match) return 0
  const value = Number(match[1])
  if (!Number.isFinite(value)) return 0
  const unit = (match[2] ?? 'B').toLowerCase()
  const units: Record<string, number> = {
    b: 1,
    kib: 1024,
    mib: 1024 ** 2,
    gib: 1024 ** 3,
    tib: 1024 ** 4,
    kb: 1000,
    mb: 1000 ** 2,
    gb: 1000 ** 3,
    tb: 1000 ** 4,
    // 旧版歌单 / 自定义音源可能用单字母写法（如 "3.56M"），按二进制换算
    k: 1024,
    m: 1024 ** 2,
    g: 1024 ** 3,
    t: 1024 ** 4,
  }
  return value * (units[unit] ?? 1)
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
  return list.map((quality) => {
    const size = qualitys[quality]?.size ?? null
    return { quality, size, bitrateKbps: estimateBitrateKbps(parseSizeText(size), musicInfo.interval) }
  })
}

export const getQualityName = (quality: LX.Quality): string => {
  switch (quality) {
    case 'flac24bit': return 'FLAC 24bit'
    case 'flac': return 'FLAC'
    case 'ape': return 'APE'
    case 'wav': return 'WAV'
    // 有损档位下载后统一是 mp3，展示时用格式名
    case '320k':
    case '192k':
    case '128k':
      return 'MP3'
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
  // 同一 base 下可能还有其它格式的音频（如 A.flac 与 A.mp3 共存），
  // 它们共用同一个 A.lrc，此时不能把歌词一起删掉
  const { dir, base } = getBaseFromPath(filePath)
  const others = AUDIO_EXTS
    .map(ext => `${dir}/${base}.${ext}`)
    .filter(path => path != filePath)
  const stillUsed = (await Promise.all(others.map(path => fileExists(path)))).some(Boolean)
  if (!stillUsed) await unlink(getLyricPath(filePath)).catch(() => {})
  emitUpdated({ key: null, type: 'files' })
}

// 根据本地文件情况确定本次写入的目标 base
const resolveTargetBase = async(
  dir: string,
  baseName: string,
  mode: DownloadMode,
  local: Awaited<ReturnType<typeof findLocalDownloadVersions>>,
  probe: FileProbe,
): Promise<string | null> => {
  if (mode == 'version' || !local.hasAudio) return reserveFreeBase(dir, baseName, probe)

  // 覆盖替换：优先替换主版本 base；主版本已被删（只剩 (n)）时替换现存最早的版本。
  // 与音质格式无关——换格式也替换主版本，旧格式文件在下载成功后清理，
  // 避免“选了覆盖却多出一个版本”
  const primaryBase = local.audios.find(item => item.base == baseName)?.base ?? local.audios[0].base
  return reserveBase(primaryBase) ? primaryBase : reserveFreeBase(dir, baseName, probe)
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
  let obsoleteAudioPaths: string[] = []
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
    // 文件名必须与“已下载检测”同源（检测只读调用方的 musicInfo），
    // 否则换源下载时用了搜索结果的名字，之后永远扫不到这个文件
    const name = musicInfo.name
    const singer = musicInfo.singer
    const albumName = targetMusicInfo.meta.albumName || musicInfo.meta.albumName

    if (!await fileExists(config.savePath)) {
      try {
        await mkdir(config.savePath)
      } catch (err) {
        // 目录已存在时部分实现会抛错
        if (!await fileExists(config.savePath)) throw err
      }
    }
    const baseName = buildDownloadBaseName(name, singer)
    // 本次下载内复用同一个探针：探测本地版本与查找空闲文件名会命中同一批路径，避免重复问系统
    const probe = createFileProbe()
    const local = await findLocalDownloadVersions(musicInfo, baseName, probe)
    // 本地已有文件但调用方没指定处理方式时，默认覆盖替换
    const realMode: DownloadMode = mode == 'normal' && local.hasAudio ? 'overwrite' : mode
    const targetBase = await resolveTargetBase(config.savePath, baseName, realMode, local, probe)
    if (!targetBase) throw new Error(global.i18n.t('download_failed_tip', { message: 'no available file name' }))
    reserved = targetBase
    finalPath = `${config.savePath}/${targetBase}.${ext}`
    targetLyricPath = getLyricPath(finalPath)
    // 覆盖替换时，同一 base 下与新文件不同的旧音频（通常是换格式留下）在成功后清理
    if (realMode == 'overwrite') {
      obsoleteAudioPaths = local.audios
        .filter(item => item.base == targetBase && item.path != finalPath)
        .map(item => item.path)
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

    // 替换前备份旧音频，失败时回滚。
    // 歌词不在这里备份：本次没有拿到新歌词时要原样保留旧歌词，
    // 若此时先移走备份再被清理，旧歌词会白白丢失
    if (await fileExists(finalPath)) {
      backupAudioPath = `${config.savePath}/.download_backup_${Date.now()}_${Math.random().toString(36).slice(2)}.${ext}`
      await moveFile(finalPath, backupAudioPath)
    }

    await moveFile(tempPath, finalPath)
    tempPath = ''
    moved = true
    if (!await fileExists(finalPath)) throw new Error('move file failed')

    if (lyric) {
      // 有新歌词才动旧歌词：先备份旧文件，写入失败或异常时恢复
      if (await fileExists(targetLyricPath)) {
        backupLyricPath = `${config.savePath}/.download_backup_${Date.now()}_${Math.random().toString(36).slice(2)}.lrc`
        await moveFile(targetLyricPath, backupLyricPath)
      }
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
    await Promise.all(obsoleteAudioPaths.map(path => unlink(path).catch(() => {})))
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
