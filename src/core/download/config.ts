// [FORK:download] 下载功能独立配置，避免修改上游设置结构
import { getData, saveData } from '@/plugins/storage'
import { externalStorageDirectoryPath } from '@/utils/fs'

export const downloadConfigStorageKey = '@download_config_v1'
export const downloadIndexStorageKey = '@download_index_v1'

export interface DownloadConfig {
  savePath: string
  lastQuality: LX.Quality | null
}

const getDefaultSavePath = () => `${externalStorageDirectoryPath}/Music/LX Music`

let config: DownloadConfig | null = null
let loadingPromise: Promise<DownloadConfig> | null = null

export const getDownloadConfig = async(): Promise<DownloadConfig> => {
  if (config) return config
  if (loadingPromise) return loadingPromise
  const promise: Promise<DownloadConfig> = getData<Partial<DownloadConfig>>(downloadConfigStorageKey).catch(() => null).then((saved) => {
    const result: DownloadConfig = {
      savePath: saved?.savePath || getDefaultSavePath(),
      lastQuality: saved?.lastQuality ?? null,
    }
    config = result
    return result
  }).finally(() => {
    loadingPromise = null
  })
  loadingPromise = promise
  return promise
}

export const updateDownloadConfig = async(patch: Partial<DownloadConfig>) => {
  const current = await getDownloadConfig()
  config = { ...current, ...patch }
  await saveData(downloadConfigStorageKey, config).catch(() => {})
}
