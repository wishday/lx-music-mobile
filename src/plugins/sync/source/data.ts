// fork: 自定义音源同步的本地数据视图与远端数据应用
import { state as userApiState } from '@/store/userApi'
import settingState from '@/store/setting/state'
import { getUserApiScript } from '@/utils/data'
import { toMD5 } from '@/utils/tools'
import { importUserApi, removeUserApi, setUserApiAllowShowUpdateAlert } from '@/core/userApi'
import { setApiSource } from '@/core/apiSource'
import { getSourceSyncMeta, removeUnusedSourceMeta, setSourceActiveRecord, setSourceItemUpdateTime } from './meta'
import log from '../log'

/**
 * 与服务端 MAX_SOURCE_SCRIPT_SIZE 保持一致，且按 UTF-8 字节计算
 */
export const MAX_SOURCE_SCRIPT_SIZE = 2 * 1024 * 1024

export const getUtf8Size = (str: string) => {
  let size = 0
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i)
    if (code < 0x80) {
      size += 1
    } else if (code < 0x800) {
      size += 2
    } else if (code >= 0xD800 && code <= 0xDBFF) {
      // 代理对，按 4 字节计算并跳过低位
      size += 4
      i++
    } else {
      size += 3
    }
  }
  return size
}

export const buildSourceKey = (scriptMD5: string) => `user_api:${scriptMD5}`

export interface LocalSourceEntry {
  id: string
  info: LX.UserApi.UserApiInfo
  script: string
  scriptMD5: string
  key: string
}

export interface LocalSourceView {
  /**
   * 可参与同步的脚本（已剔除空脚本、超大脚本、重复脚本）
   */
  entries: LocalSourceEntry[]
  /**
   * 去重后的脚本信息（同一脚本被重复导入时取更新时间较大者）
   */
  sources: LX.Sync.Source.SourceInfo[]
}

// 脚本只会随导入/删除变化，按 id 缓存 md5，避免每次同步重复计算
const scriptMD5Cache = new Map<string, string>()
// 超大脚本只记录一次日志，避免每次同步刷日志
const oversizedLogCache = new Set<string>()

const buildSourceInfo = (entry: LocalSourceEntry, updateTime: number): LX.Sync.Source.SourceInfo => ({
  key: entry.key,
  name: entry.info.name ?? '',
  description: entry.info.description ?? '',
  author: entry.info.author ?? '',
  homepage: entry.info.homepage ?? '',
  version: entry.info.version ?? '',
  allowShowUpdateAlert: !!entry.info.allowShowUpdateAlert,
  updateTime,
  scriptMD5: entry.scriptMD5,
  script: entry.script,
})

export const loadLocalSourceEntries = async(): Promise<LocalSourceEntry[]> => {
  const list = [...userApiState.list]
  const ids = new Set(list.map(info => info.id))
  for (const id of scriptMD5Cache.keys()) {
    if (!ids.has(id)) {
      scriptMD5Cache.delete(id)
      oversizedLogCache.delete(id)
    }
  }

  const entries: LocalSourceEntry[] = []
  for (const info of list) {
    let script: string
    try {
      script = await getUserApiScript(info.id)
    } catch (err) {
      log.warn('get source script error', info.id, err)
      continue
    }
    if (!script) continue
    let scriptMD5 = scriptMD5Cache.get(info.id)
    if (!scriptMD5) {
      scriptMD5 = toMD5(script).toLowerCase()
      scriptMD5Cache.set(info.id, scriptMD5)
    }
    entries.push({
      id: info.id,
      info,
      script,
      scriptMD5,
      key: buildSourceKey(scriptMD5),
    })
  }
  return entries
}

export const getLocalSourceView = async(): Promise<LocalSourceView> => {
  const allEntries = await loadLocalSourceEntries()
  const meta = await getSourceSyncMeta()

  const entries: LocalSourceEntry[] = []
  const sourceMap = new Map<string, LocalSourceEntry>()
  for (const entry of allEntries) {
    const size = getUtf8Size(entry.script)
    if (size > MAX_SOURCE_SCRIPT_SIZE) {
      if (!oversizedLogCache.has(entry.id)) {
        oversizedLogCache.add(entry.id)
        log.warn('skip oversized local source script', entry.info.name, size)
      }
      continue
    }
    entries.push(entry)
    const exists = sourceMap.get(entry.key)
    if (!exists) {
      sourceMap.set(entry.key, entry)
      continue
    }
    const existsTime = meta.items[exists.scriptMD5] ?? 0
    const currentTime = meta.items[entry.scriptMD5] ?? 0
    if (currentTime > existsTime || (currentTime == existsTime && entry.id > exists.id)) sourceMap.set(entry.key, entry)
  }

  return {
    entries,
    sources: Array.from(sourceMap.values())
      .map(entry => buildSourceInfo(entry, meta.items[entry.scriptMD5] ?? 0))
      .sort((a, b) => a.key > b.key ? 1 : a.key < b.key ? -1 : 0),
  }
}

/**
 * 生效音源换算成稳定 key，非自定义音源（内置音源）视为空
 */
export const getActiveKeyFromEntries = (entries: LocalSourceEntry[]) => {
  const apiId = settingState.setting['common.apiSource']
  if (!/^user_api/.test(apiId)) return ''
  return entries.find(entry => entry.id == apiId)?.key ?? ''
}

export const getLocalSourceData = async(): Promise<LX.Sync.Source.SourceData> => {
  const view = await getLocalSourceView()
  const activeKey = getActiveKeyFromEntries(view.entries)
  const meta = await getSourceSyncMeta()
  return {
    sources: view.sources,
    activeKey,
    activeUpdateTime: meta.active.key == activeKey ? meta.active.time : 0,
  }
}

/**
 * 指纹算法，必须与服务端 buildSourceDataKey 完全一致
 */
export const buildSourceDataKey = (data: LX.Sync.Source.SourceData) => {
  const sourceKeys = [...data.sources]
    .sort((a, b) => a.key > b.key ? 1 : a.key < b.key ? -1 : 0)
    .map(s => `${s.key},${s.scriptMD5},${s.updateTime},${s.allowShowUpdateAlert ? 1 : 0}`)
    .join(';')
  return toMD5(`${sourceKeys}#${data.activeKey}#${data.activeUpdateTime}`).toLowerCase()
}

const applySourceInfos = async(sources: LX.Sync.Source.SourceInfo[]) => {
  if (!Array.isArray(sources)) return
  const view = await getLocalSourceView()
  const localMap = new Map<string, LocalSourceEntry>()
  for (const entry of view.entries) {
    if (!localMap.has(entry.key)) localMap.set(entry.key, entry)
  }

  for (const info of sources) {
    if (!info || typeof info.script != 'string' || !info.script) continue
    if (getUtf8Size(info.script) > MAX_SOURCE_SCRIPT_SIZE) {
      log.warn('skip oversized remote source script', info.name)
      continue
    }
    const scriptMD5 = toMD5(info.script).toLowerCase()
    const key = buildSourceKey(scriptMD5)
    const exists = localMap.get(key)
    if (!exists) {
      const beforeIds = new Set(userApiState.list.map(info => info.id))
      try {
        // importUserApi 内部会写入存储并更新 store
        await importUserApi(info.script)
      } catch (err) {
        log.warn('import remote source script error', info.name, err)
        continue
      }
      // addUserApi 导入时固定为 true，需要再按远端设置校正
      const added = userApiState.list.find(item => !beforeIds.has(item.id))
      if (added && added.allowShowUpdateAlert != info.allowShowUpdateAlert) {
        await setUserApiAllowShowUpdateAlert(added.id, !!info.allowShowUpdateAlert)
      }
      await setSourceItemUpdateTime(scriptMD5, info.updateTime)
      if (added) localMap.set(key, { id: added.id, info: added, script: info.script, scriptMD5, key })
      continue
    }
    if (exists.info.allowShowUpdateAlert != info.allowShowUpdateAlert) {
      await setUserApiAllowShowUpdateAlert(exists.id, !!info.allowShowUpdateAlert)
    }
    await setSourceItemUpdateTime(scriptMD5, info.updateTime)
  }
}

/**
 * 生效音源按时间戳取新，key 为空表示切回内置音源
 */
export const applyRemoteActiveSource = async(activeKey: string, activeUpdateTime: number) => {
  const meta = await getSourceSyncMeta()
  const key = typeof activeKey == 'string' ? activeKey : ''
  const time = Number.isFinite(activeUpdateTime) ? activeUpdateTime : 0
  if (time < meta.active.time) return

  const currentKey = getActiveKeyFromEntries(await loadLocalSourceEntries())
  if (currentKey == key) {
    if (time > meta.active.time) await setSourceActiveRecord(key, time)
    return
  }

  const view = await getLocalSourceView()
  const target = key ? view.entries.find(entry => entry.key == key) : undefined
  if (key && !target) {
    // 脚本可能因超限或导入失败而不存在，此时保留本机设置
    log.warn('remote active source not found', key)
    return
  }
  await setSourceActiveRecord(key, time)
  setApiSource(target?.id ?? '')
}

export const applyRemoteSourceAdd = async(sources: LX.Sync.Source.SourceInfo[]) => {
  await applySourceInfos(sources)
}

export const applyRemoteSourceRemove = async(keys: string[]) => {
  if (!Array.isArray(keys) || !keys.length) return
  const removeKeys = new Set(keys.filter(key => typeof key == 'string'))
  const view = await getLocalSourceView()
  const ids = view.entries.filter(entry => removeKeys.has(entry.key)).map(entry => entry.id)
  if (ids.length) await removeUserApi(ids)
}

/**
 * 应用远端的全量音源数据
 * @param sentKeys 本次同步期间已上报给服务端的 key，未出现在该集合里的本地脚本
 * 视为同步过程中新增，不会被删除，避免被远端全量数据覆盖掉
 */
export const applyRemoteSourceData = async(data: LX.Sync.Source.SourceData, sentKeys?: Set<string> | null) => {
  if (!data || typeof data != 'object') return
  const remoteSources = Array.isArray(data.sources) ? data.sources : []
  await applySourceInfos(remoteSources)

  const remoteKeys = new Set(
    remoteSources
      .filter(info => info && typeof info.script == 'string' && info.script)
      .map(info => info.key || buildSourceKey(toMD5(info.script).toLowerCase())),
  )
  const view = await getLocalSourceView()
  const ids = view.entries
    .filter(entry => !remoteKeys.has(entry.key) && (!sentKeys || sentKeys.has(entry.key)))
    .map(entry => entry.id)
  if (ids.length) await removeUserApi(ids)

  await applyRemoteActiveSource(data.activeKey, data.activeUpdateTime)
  const finalView = await getLocalSourceView()
  await removeUnusedSourceMeta(new Set(finalView.entries.map(entry => entry.scriptMD5)))
}
