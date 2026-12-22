// fork: 自定义音源同步的本地元数据，独立存储，不改动上游数据结构
import { getData, saveData } from '@/plugins/storage'
import log from '../log'

const metaKey = '@source_sync__meta'

export interface SourceSyncMeta {
  /**
   * 脚本内容 md5 -> 该脚本在本机被导入/更新的时间
   */
  items: Record<string, number>
  active: {
    key: string
    time: number
  }
}

let meta: SourceSyncMeta | null = null
let loadingPromise: Promise<SourceSyncMeta> | null = null
let saveTimeout: ReturnType<typeof setTimeout> | null = null

const createDefaultMeta = (): SourceSyncMeta => ({
  items: {},
  active: {
    key: '',
    time: 0,
  },
})

export const getSourceSyncMeta = async(): Promise<SourceSyncMeta> => {
  if (meta) return meta
  loadingPromise ??= getData<SourceSyncMeta>(metaKey).then((data) => {
    meta ??= {
      items: data?.items ?? {},
      active: {
        key: typeof data?.active?.key == 'string' ? data.active.key : '',
        time: typeof data?.active?.time == 'number' ? data.active.time : 0,
      },
    }
    return meta
  }).catch((err) => {
    log.warn('load source sync meta error', err)
    meta ??= createDefaultMeta()
    return meta
  }).finally(() => {
    loadingPromise = null
  })
  return loadingPromise
}

const saveSourceSyncMeta = () => {
  if (!meta) return
  if (saveTimeout) clearTimeout(saveTimeout)
  saveTimeout = setTimeout(() => {
    saveTimeout = null
    if (!meta) return
    void saveData(metaKey, meta).catch((err) => {
      log.warn('save source sync meta error', err)
    })
  }, 1000)
}

export const setSourceItemUpdateTime = async(scriptMD5: string, updateTime: number) => {
  const target = await getSourceSyncMeta()
  if (target.items[scriptMD5] === updateTime) return
  target.items[scriptMD5] = updateTime
  saveSourceSyncMeta()
}

export const setSourceActiveRecord = async(key: string, time: number) => {
  const target = await getSourceSyncMeta()
  if (target.active.key === key && target.active.time === time) return
  target.active.key = key
  target.active.time = time
  saveSourceSyncMeta()
}

export const removeUnusedSourceMeta = async(scriptMD5s: Set<string>) => {
  const target = await getSourceSyncMeta()
  let updated = false
  for (const key of Object.keys(target.items)) {
    if (scriptMD5s.has(key)) continue
    delete target.items[key]
    updated = true
  }
  if (updated) saveSourceSyncMeta()
}
