// [FORK:download] 以文件系统为准的本地下载文件扫描与命名工具
import { existsFile } from '@/utils/fs'
import { formatMusicName } from '@/utils/tools'
import settingState from '@/store/setting/state'
import { getDownloadConfig } from './config'

// 本软件下载只会产生 mp3 / flac / ape / wav，扫描时只查这些格式
export const AUDIO_EXTS = ['mp3', 'flac', 'wav', 'ape'] as const
// 播放已下载歌曲时的音质优先级（越靠前越优先）
const AUDIO_EXT_PREFERENCE = ['flac', 'ape', 'wav', 'mp3']

export interface LocalAudioFile {
  base: string
  ext: string
  path: string
}

export interface LocalDownloadInfo {
  baseName: string
  dir: string
  audios: LocalAudioFile[]
  hasAudio: boolean
}

const fileExists = async(path: string) => existsFile(path).catch(() => false)

const toMusicInfo = (musicInfo: LX.Music.MusicInfo | LX.Download.ListItem) => {
  return 'metadata' in musicInfo ? musicInfo.metadata.musicInfo : musicInfo
}

const illegalFileNameRxp = /[\\/:*?"<>|\r\n\t]/g
export const sanitizeFileName = (name: string) => {
  const result = name.replace(illegalFileNameRxp, '_').replace(/[. ]+$/, '').trim()
  return result || 'unknown'
}

export const getDownloadBaseName = (musicInfo: LX.Music.MusicInfo | LX.Download.ListItem) => {
  const info = toMusicInfo(musicInfo)
  return sanitizeFileName(formatMusicName(settingState.setting['download.fileName'], info.name, info.singer)).slice(0, 70)
}

const getCandidateBases = (baseName: string) => {
  const list = [baseName]
  // 与旧命名保持一致：从 (2) 开始递增，避免出现 (1)
  for (let i = 2; i <= 50; i++) list.push(`${baseName} (${i})`)
  return list
}

// 已预留但可能还没落盘的文件名，避免并发下载选中同一个目标
const reservedBases = new Set<string>()

const isBaseReserved = (base: string) => reservedBases.has(base)
export const reserveBase = (base: string) => {
  if (reservedBases.has(base)) return false
  reservedBases.add(base)
  return true
}
export const releaseBase = (base: string) => {
  reservedBases.delete(base)
}

const getItemPath = (dir: string, base: string, ext: string) => `${dir}/${base}.${ext}`

const findAudiosAtBase = async(dir: string, base: string) => {
  const audios: LocalAudioFile[] = []
  for (const ext of AUDIO_EXTS) {
    const path = getItemPath(dir, base, ext)
    if (await fileExists(path)) audios.push({ base, ext, path })
  }
  return audios
}

export const findLocalDownloadVersions = async(
  musicInfo: LX.Music.MusicInfo | LX.Download.ListItem,
  baseName = getDownloadBaseName(musicInfo),
): Promise<LocalDownloadInfo> => {
  const { savePath: dir } = await getDownloadConfig()
  const audios: LocalAudioFile[] = []
  let emptyStreak = 0

  for (const base of getCandidateBases(baseName)) {
    const baseAudios = await findAudiosAtBase(dir, base)
    if (baseAudios.length) {
      audios.push(...baseAudios)
      emptyStreak = 0
    } else {
      // 已找到过文件时连续 5 个空位视为版本结束；完全没找到时连续 3 个空位即可判定未下载
      const limit = audios.length ? 5 : 3
      if (++emptyStreak >= limit) break
    }
  }

  return {
    baseName,
    dir,
    audios,
    hasAudio: audios.length > 0,
  }
}

export const hasLocalDownload = async(musicInfo: LX.Music.MusicInfo | LX.Download.ListItem) => {
  const { savePath: dir } = await getDownloadConfig()
  const baseName = getDownloadBaseName(musicInfo)
  let emptyStreak = 0
  for (const base of getCandidateBases(baseName)) {
    let hit = false
    for (const ext of AUDIO_EXTS) {
      if (await fileExists(getItemPath(dir, base, ext))) {
        hit = true
        break
      }
    }
    // 只需要判断“有没有”，命中一个音频即可提前返回
    if (hit) return true
    if (++emptyStreak >= 3) return false
  }
  return false
}

export const findLocalAudioPath = async(musicInfo: LX.Music.MusicInfo | LX.Download.ListItem) => {
  const { audios } = await findLocalDownloadVersions(musicInfo)
  if (!audios.length) return null
  for (const ext of AUDIO_EXT_PREFERENCE) {
    const audio = audios.find(item => item.ext == ext)
    if (audio) return audio.path
  }
  return audios[0].path
}

// 获取可删除的音频版本列表（已下载列表项直接使用其文件路径）
export const getDownloadedAudioVersions = async(
  musicInfo: LX.Music.MusicInfo | LX.Download.ListItem,
): Promise<LocalAudioFile[]> => {
  if ('progress' in musicInfo) {
    const path = musicInfo.metadata.filePath
    if (!path || !await fileExists(path)) return []
    const name = path.slice(path.lastIndexOf('/') + 1)
    const dot = name.lastIndexOf('.')
    return [{
      base: dot > 0 ? name.slice(0, dot) : name,
      ext: dot > 0 ? name.slice(dot + 1) : '',
      path,
    }]
  }
  return (await findLocalDownloadVersions(musicInfo)).audios
}

// 判断某个 base 是否已被占用：命中第一个格式即可停止
const isBaseOccupied = async(dir: string, base: string) => {
  for (const ext of AUDIO_EXTS) {
    if (await fileExists(getItemPath(dir, base, ext))) return true
  }
  return fileExists(`${dir}/${base}.lrc`)
}

// 查找第一个完全空闲（没有任何音频与歌词）且未被预留的 base
export const reserveFreeBase = async(dir: string, baseName: string) => {
  for (const base of getCandidateBases(baseName)) {
    if (isBaseReserved(base)) continue
    if (await isBaseOccupied(dir, base)) continue
    if (reserveBase(base)) return base
  }
  return null
}

export const getLyricPath = (filePath: string) => filePath.replace(/\.[^./\\]+$/, '.lrc')
