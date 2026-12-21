// [FORK:download] 以文件系统为准的本地下载文件扫描与命名工具
import { existsFile, stat } from '@/utils/fs'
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

// 单次检测内复用的存在性探针：同一个路径只问系统一次，避免同一次操作内重复探测
// 作用域随调用结束，不做跨调用缓存，文件被外部改动后下次检测依然是最新结果
export type FileProbe = (path: string) => Promise<boolean>

export const createFileProbe = (): FileProbe => {
  const memo = new Map<string, Promise<boolean>>()
  return (path) => {
    let task = memo.get(path)
    if (!task) {
      task = fileExists(path)
      memo.set(path, task)
    }
    return task
  }
}

const toMusicInfo = (musicInfo: LX.Music.MusicInfo | LX.Download.ListItem) => {
  return 'metadata' in musicInfo ? musicInfo.metadata.musicInfo : musicInfo
}

// `#` 与 `%` 在文件系统里合法，但播放时路径会交给原生 Uri.parse：
// `#` 之后会被当作 fragment 丢弃，`%` 会被当作转义起始，都会导致本地文件打不开
const illegalFileNameRxp = /[\\/:*?"<>|#%\r\n\t]/g
export const sanitizeFileName = (name: string) => {
  const result = name.replace(illegalFileNameRxp, '_').replace(/[. ]+$/, '').trim()
  return result || 'unknown'
}

// 基名长度上限：过长的文件名在部分文件系统上会失败
const MAX_BASE_NAME_LENGTH = 70

// 文件名模板 + 歌名/歌手 → 下载用的基名。
// 先清洗非法字符，再截断；截断可能让结尾正好停在空格或点上，
// 而 Windows/SMB 等文件系统不接受这种结尾，所以截断后要再清一次
export const buildDownloadBaseName = (name: string, singer: string) => {
  const base = sanitizeFileName(formatMusicName(settingState.setting['download.fileName'], name, singer))
    .slice(0, MAX_BASE_NAME_LENGTH)
    .replace(/[. ]+$/, '')
  return base || 'unknown'
}

export const getDownloadBaseName = (musicInfo: LX.Music.MusicInfo | LX.Download.ListItem) => {
  const info = toMusicInfo(musicInfo)
  return buildDownloadBaseName(info.name, info.singer)
}

const getCandidateBases = (baseName: string) => {
  const list = [baseName]
  // 与旧命名保持一致：从 (2) 开始递增，避免出现 (1)
  for (let i = 2; i <= 50; i++) list.push(`${baseName} (${i})`)
  return list
}

// 检测时覆盖的候选基名数量：base + (2) ~ (4)。
// 版本号是连续的，正常不会有这么多版本；更靠后的候选名只在下载命名时继续往后找。
// hasLocalDownload 与全量扫描共用同一批候选基名与同一匹配规则，避免旧实现
// “判断存在只容忍 3 个空位、全量扫描容忍 5 个空位”导致的不一致（版本只剩靠后的几个时判断会漏）
const PROBE_BASE_COUNT = 4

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

// 一个基名下 4 种扩展名并发探测，返回真实存在的音频
const probeBase = async(dir: string, base: string, probe: FileProbe): Promise<LocalAudioFile[]> => {
  const audios = await Promise.all(AUDIO_EXTS.map(async(ext) => {
    const path = getItemPath(dir, base, ext)
    return await probe(path) ? { base, ext, path } : null
  }))
  return audios.filter((audio): audio is LocalAudioFile => audio != null)
}

const getBaseOrder = (base: string, baseName: string) => {
  if (base == baseName) return 1
  const match = /\((\d+)\)$/.exec(base)
  return match ? Number(match[1]) : Number.MAX_SAFE_INTEGER
}

// 结果按“基名递增 + 扩展名按 AUDIO_EXTS 顺序”排列，
// 保证分轮探测不影响调用方看到的版本顺序（与旧实现一致）
const sortAudios = (audios: LocalAudioFile[], baseName: string) => {
  const extRank = (ext: string) => (AUDIO_EXTS as readonly string[]).indexOf(ext)
  return audios.sort((a, b) => getBaseOrder(a.base, baseName) - getBaseOrder(b.base, baseName) || extRank(a.ext) - extRank(b.ext))
}

// 扫描候选基名，按需选择是否“命中即停”：
//   stopAtFirstHit = true（只判断有没有下载）：按基名逐个推进，每轮把该基名的
//     4 种格式一起并发问完，命中即返回。版本号连续，base 命中概率最高，
//     已下载时通常 4 次探测、1 轮往返就得出结论。
//   stopAtFirstHit = false（需要完整版本列表）：4 个基名 × 4 种格式一次并发探测，
//     1 轮往返拿全量结果。完整列表不能早退，否则会漏掉其它基名下的版本
//     （例如 A.flac 与 A (2).mp3 共存时只返回一个）
const scanAudios = async(
  dir: string,
  baseName: string,
  probe: FileProbe,
  stopAtFirstHit: boolean,
): Promise<LocalAudioFile[]> => {
  const bases = getCandidateBases(baseName).slice(0, PROBE_BASE_COUNT)

  if (!stopAtFirstHit) {
    const results = await Promise.all(bases.map(base => probeBase(dir, base, probe)))
    const audios: LocalAudioFile[] = []
    for (const list of results) {
      if (list.length) audios.push(...list)
    }
    return sortAudios(audios, baseName)
  }

  for (const base of bases) {
    const audios = await probeBase(dir, base, probe)
    if (audios.length) return audios
  }
  return []
}

export const findLocalDownloadVersions = async(
  musicInfo: LX.Music.MusicInfo | LX.Download.ListItem,
  baseName = getDownloadBaseName(musicInfo),
  probe: FileProbe = fileExists,
): Promise<LocalDownloadInfo> => {
  const { savePath: dir } = await getDownloadConfig()
  const audios = await scanAudios(dir, baseName, probe, false)

  return {
    baseName,
    dir,
    audios,
    hasAudio: audios.length > 0,
  }
}

export const hasLocalDownload = async(
  musicInfo: LX.Music.MusicInfo | LX.Download.ListItem,
  probe: FileProbe = fileExists,
) => {
  const { savePath: dir } = await getDownloadConfig()
  const audios = await scanAudios(dir, getDownloadBaseName(musicInfo), probe, true)
  return audios.length > 0
}

// 播放可取源的最小文件体积。下载是先写临时文件再改名，正常不会留下半成品，
// 这里挡的是同步盘占位符、被外部截断成空文件这类“路径存在但内容不可用”的情况
const MIN_PLAYABLE_SIZE = 32 * 1024

const isPlayableFile = async(path: string) => {
  const info = await stat(path).catch(() => null)
  return info != null && info.size >= MIN_PLAYABLE_SIZE
}

// 播放取源：按基名逐个推进，某个基名下找到可用文件就返回。
// 与 findLocalDownloadVersions 的差别：
//   1. 只需要一个能播的文件，不需要完整版本列表，已下载时通常 4 次探测就有结果
//   2. 跳过体积异常的文件，避免把坏文件交给播放器（真播不了时 isRefresh 重试会回退在线）
//   3. 某个基名下的文件都不可用时继续往后找，不会因为一处坏文件就把整首判成未下载
export const findPlayableLocalPath = async(
  musicInfo: LX.Music.MusicInfo | LX.Download.ListItem,
  probe: FileProbe = fileExists,
) => {
  const { savePath: dir } = await getDownloadConfig()
  const baseName = getDownloadBaseName(musicInfo)
  for (const base of getCandidateBases(baseName).slice(0, PROBE_BASE_COUNT)) {
    const audios = await probeBase(dir, base, probe)
    if (!audios.length) continue
    // 同一基名下按音质偏好选出要播的文件
    for (const ext of AUDIO_EXT_PREFERENCE) {
      const audio = audios.find(item => item.ext == ext)
      if (audio && await isPlayableFile(audio.path)) return audio.path
    }
  }
  return null
}

export interface LocalAudioSummary {
  fileName: string
  size: number | null
  // 按 “文件大小 ÷ 时长” 估算的平均码率（kbps），时长缺失或 stat 失败时为 null
  bitrateKbps: number | null
}

// 列表里的时长格式为 "mm:ss" 或 "hh:mm:ss"，解析失败或缺失返回 0
export const parseInterval = (interval?: string | null) => {
  if (!interval) return 0
  return interval.split(':').reduce((total, part) => total * 60 + (Number(part) || 0), 0)
}

// 平均码率估算：文件大小（字节）× 8 ÷ 时长 ÷ 1000，时长缺失或非法时返回 null
export const estimateBitrateKbps = (size: number, interval?: string | null) => {
  const seconds = parseInterval(interval)
  return size > 0 && seconds > 0 ? Math.round(size * 8 / seconds / 1000) : null
}

// 弹窗展示用的本地文件信息：文件名、大小与平均码率。
// 时长取自列表项（interval），缺失时码率为 null，由调用方显示“未知”
export const getLocalAudioSummary = async(
  musicInfo: LX.Music.MusicInfo | LX.Download.ListItem,
  probe: FileProbe = fileExists,
): Promise<LocalAudioSummary | null> => {
  const path = await findPlayableLocalPath(musicInfo, probe)
  if (!path) return null
  // stat 失败时不当作“没有本地文件”，否则调用方会跳过覆盖/新版本选择，
  // 这里保留摘要并把大小/码率标为未知
  const info = await stat(path).catch(() => null)
  const size = info?.size ?? null
  return {
    fileName: path.slice(path.lastIndexOf('/') + 1),
    size,
    bitrateKbps: size != null ? estimateBitrateKbps(size, toMusicInfo(musicInfo).interval) : null,
  }
}

// 获取可删除的音频版本列表（已下载列表项直接使用其文件路径）
export const getDownloadedAudioVersions = async(
  musicInfo: LX.Music.MusicInfo | LX.Download.ListItem,
  probe: FileProbe = fileExists,
): Promise<LocalAudioFile[]> => {
  if ('progress' in musicInfo) {
    const path = musicInfo.metadata.filePath
    if (!path || !await probe(path)) return []
    const name = path.slice(path.lastIndexOf('/') + 1)
    const dot = name.lastIndexOf('.')
    return [{
      base: dot > 0 ? name.slice(0, dot) : name,
      ext: dot > 0 ? name.slice(dot + 1) : '',
      path,
    }]
  }
  return (await findLocalDownloadVersions(musicInfo, getDownloadBaseName(musicInfo), probe)).audios
}

// 某个 base 是否已被占用：命中任一音频即占用，否则再看同名歌词
const isBaseOccupied = async(dir: string, base: string, probe: FileProbe) => {
  const audios = await probeBase(dir, base, probe)
  if (audios.length) return true
  return probe(`${dir}/${base}.lrc`)
}

// 查找第一个完全空闲（没有任何音频与歌词）且未被预留的 base
// 按候选顺序逐个判断（单个基名内 4 种扩展名并发），命名结果与旧实现一致
export const reserveFreeBase = async(dir: string, baseName: string, probe: FileProbe = fileExists) => {
  for (const base of getCandidateBases(baseName)) {
    if (isBaseReserved(base)) continue
    if (await isBaseOccupied(dir, base, probe)) continue
    if (reserveBase(base)) return base
  }
  return null
}

export const getLyricPath = (filePath: string) => filePath.replace(/\.[^./\\]+$/, '.lrc')

// 从音频文件路径反推目录与基名，与 getItemPath 互逆
export const getBaseFromPath = (filePath: string) => {
  const slash = filePath.lastIndexOf('/')
  const name = slash >= 0 ? filePath.slice(slash + 1) : filePath
  const dot = name.lastIndexOf('.')
  return {
    dir: slash >= 0 ? filePath.slice(0, slash) : '',
    base: dot > 0 ? name.slice(0, dot) : name,
  }
}
