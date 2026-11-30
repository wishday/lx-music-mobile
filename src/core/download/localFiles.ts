// [FORK:download] 以文件系统为准的本地下载文件扫描与命名工具
import { existsFile, unlink } from '@/utils/fs'
import { formatMusicName } from '@/utils/tools'
import settingState from '@/store/setting/state'
import { getDownloadConfig } from './config'

export const AUDIO_EXTS = ['mp3', 'flac', 'aac', 'wav', 'ape', 'm4a'] as const
// 播放已下载歌曲时的音质优先级（越靠前越优先）
const AUDIO_EXT_PREFERENCE = ['flac', 'ape', 'wav', 'm4a', 'aac', 'mp3']

export interface LocalAudioFile {
  base: string
  ext: string
  path: string
}

export interface LocalLyricFile {
  base: string
  path: string
}

export interface LocalDownloadInfo {
  baseName: string
  dir: string
  audios: LocalAudioFile[]
  lyrics: LocalLyricFile[]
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
  const lyrics: LocalLyricFile[] = []
  let emptyStreak = 0

  for (const base of getCandidateBases(baseName)) {
    const baseAudios = await findAudiosAtBase(dir, base)
    const lyricPath = `${dir}/${base}.lrc`
    const hasLyric = await fileExists(lyricPath)
    if (baseAudios.length) audios.push(...baseAudios)
    if (hasLyric) lyrics.push({ base, path: lyricPath })

    if (baseAudios.length || hasLyric) {
      emptyStreak = 0
    } else {
      // 已经找到过文件时连续多个空位就停止，未找到时也只扫描一小段，避免大量无效检查
      const limit = (audios.length || lyrics.length) ? 5 : 10
      if (++emptyStreak >= limit) break
    }
  }

  return {
    baseName,
    dir,
    audios,
    lyrics,
    hasAudio: audios.length > 0,
  }
}

export const hasLocalDownload = async(musicInfo: LX.Music.MusicInfo | LX.Download.ListItem) => {
  return (await findLocalDownloadVersions(musicInfo)).hasAudio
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

// 查找第一个完全空闲（没有任何音频与歌词）且未被预留的 base
export const reserveFreeBase = async(dir: string, baseName: string) => {
  for (const base of getCandidateBases(baseName)) {
    if (isBaseReserved(base)) continue
    if ((await findAudiosAtBase(dir, base)).length) continue
    if (await fileExists(`${dir}/${base}.lrc`)) continue
    if (reserveBase(base)) return base
  }
  return null
}

export const deleteLocalDownload = async(musicInfo: LX.Music.MusicInfo | LX.Download.ListItem) => {
  const { audios, lyrics } = await findLocalDownloadVersions(musicInfo)
  for (const audio of audios) await unlink(audio.path).catch(() => {})
  for (const lyric of lyrics) await unlink(lyric.path).catch(() => {})
  return { audioCount: audios.length, lyricCount: lyrics.length }
}

export const getLyricPath = (filePath: string) => filePath.replace(/\.[^./\\]+$/, '.lrc')
