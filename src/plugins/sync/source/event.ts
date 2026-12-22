// fork: 自定义音源同步的本地变更推送与远端动作分发
import { event as userApiEvent } from '@/store/userApi/event'
import { state as userApiState } from '@/store/userApi'
import settingState from '@/store/setting/state'
import { SYNC_CLOSE_CODE } from '../constants'
import log from '../log'
import {
  applyRemoteActiveSource,
  applyRemoteSourceAdd,
  applyRemoteSourceData,
  applyRemoteSourceRemove,
  buildSourceKey,
  consumeActiveCleared,
  getActiveKeyFromEntries,
  getLocalSourceData,
  getLocalSourceView,
} from './data'
import {
  getSourceSyncMeta,
  removeUnusedSourceMeta,
  setSourceActiveRecord,
  setSourceItemUpdateTime,
} from './meta'

interface Baseline {
  /**
   * 脚本内容 md5 -> 元数据指纹
   */
  items: Map<string, string>
  activeKey: string
}

let syncSocket: LX.Sync.Socket | null = null
let baseline: Baseline | null = null
let checkTimeout: ReturnType<typeof setTimeout> | null = null
let checking = false
let applying = false
let listenersRegistered = false
/**
 * 服务端已知的音源 key，用于全量数据下发时保护“尚未上报”的本地新增脚本
 */
let serverKeys: Set<string> | null = null
/**
 * 用户是否主动切换过生效音源（含切回内置音源）
 */
let activeChangedByUser = false

const buildSig = (info: LX.UserApi.UserApiInfo) => {
  return [
    info.name ?? '',
    info.description ?? '',
    info.author ?? '',
    info.homepage ?? '',
    info.version ?? '',
    info.allowShowUpdateAlert ? '1' : '0',
  ].join('\n')
}

const buildBaseline = async(): Promise<Baseline> => {
  const view = await getLocalSourceView()
  const items = new Map<string, string>()
  for (const entry of view.entries) {
    if (!items.has(entry.scriptMD5)) items.set(entry.scriptMD5, buildSig(entry.info))
  }
  return {
    items,
    activeKey: getActiveKeyFromEntries(view.entries),
  }
}

/**
 * 记录本次已上报给服务端的音源 key
 */
export const setLastSentSourceData = (data: LX.Sync.Source.SourceData) => {
  serverKeys = new Set(data.sources.map(info => info.key))
}

const sendAction = async(action: LX.Sync.Source.ActionList) => {
  const socket = syncSocket
  if (!socket?.moduleReadys?.source) return
  try {
    await socket.remoteQueueSource.onSourceSyncAction(action)
  } catch (err) {
    log.warn('send source sync action error', action.action, err)
    socket.moduleReadys.source = false
    socket.close(SYNC_CLOSE_CODE.failed)
    throw err
  }
}

/**
 * 应用全量数据后，把本地尚未上报的变更补发给服务端
 */
const pushUnsyncedLocalChanges = async(appliedData: LX.Sync.Source.SourceData) => {
  const current = await getLocalSourceData()
  const incomingKeys = new Set((Array.isArray(appliedData.sources) ? appliedData.sources : []).map(info => info.key))
  const extra = current.sources.filter(info => !incomingKeys.has(info.key))
  const activeCleared = consumeActiveCleared()
  try {
    if (extra.length) {
      await sendAction({ action: 'source_add', data: extra })
      for (const info of extra) serverKeys?.add(info.key)
    }
    if (activeCleared || current.activeKey != appliedData.activeKey) {
      await sendAction({
        action: 'source_set_active',
        data: {
          activeKey: current.activeKey,
          activeUpdateTime: current.activeUpdateTime,
        },
      })
    }
  } catch (err) {
    log.warn('push unsynced source changes error', err)
  }
  // eslint-disable-next-line require-atomic-updates
  serverKeys = new Set([
    ...incomingKeys,
    ...current.sources.map(info => info.key),
  ])
}

const checkLocalChanges = async() => {
  const currentBaseline = baseline
  if (!syncSocket?.moduleReadys?.source || !currentBaseline || applying || checking) return
  checking = true
  try {
    const view = await getLocalSourceView()
    const current = new Map<string, string>()
    const now = Date.now()
    for (const entry of view.entries) {
      if (current.has(entry.scriptMD5)) continue
      const sig = buildSig(entry.info)
      current.set(entry.scriptMD5, sig)
      if (currentBaseline.items.get(entry.scriptMD5) !== sig) {
        // 新脚本或元数据（含允许显示更新弹窗）变更，更新本地更新时间
        await setSourceItemUpdateTime(entry.scriptMD5, now)
      }
    }

    const activeKey = getActiveKeyFromEntries(view.entries)
    const meta = await getSourceSyncMeta()
    const apiId = settingState.setting['common.apiSource']
    const wantUserApi = /^user_api/.test(apiId)
    const activeApiExists = wantUserApi && userApiState.list.some(info => info.id == apiId)
    const hasActiveKeyLocally = !!meta.active.key && view.entries.some(entry => entry.key == meta.active.key)
    // 用户主动切换、生效音源脚本被删除、或切回内置音源时，记录新的生效状态；
    // 本机不可用（超限/导入失败）的脚本保持回声，避免错误地清除其他设备的设置
    const needRecordActive = activeChangedByUser ||
      (!!meta.active.key && wantUserApi && !activeApiExists) ||
      (!!meta.active.key && !wantUserApi && hasActiveKeyLocally)
    if (needRecordActive && activeKey != meta.active.key) {
      await setSourceActiveRecord(activeKey, now)
    }
    // eslint-disable-next-line require-atomic-updates
    activeChangedByUser = false

    const data = await getLocalSourceData()
    const added = data.sources.filter(info => currentBaseline.items.get(info.scriptMD5) !== current.get(info.scriptMD5))
    const removedKeys: string[] = []
    for (const scriptMD5 of currentBaseline.items.keys()) {
      if (!current.has(scriptMD5)) removedKeys.push(buildSourceKey(scriptMD5))
    }

    if (added.length) {
      await sendAction({ action: 'source_add', data: added })
      for (const info of added) serverKeys?.add(info.key)
    }
    if (removedKeys.length) {
      await sendAction({ action: 'source_remove', data: removedKeys })
      for (const key of removedKeys) serverKeys?.delete(key)
    }
    if (data.activeKey != currentBaseline.activeKey) {
      await sendAction({
        action: 'source_set_active',
        data: {
          activeKey: data.activeKey,
          activeUpdateTime: data.activeUpdateTime,
        },
      })
    }

    // eslint-disable-next-line require-atomic-updates
    baseline = {
      items: current,
      activeKey: data.activeKey,
    }
    await removeUnusedSourceMeta(new Set(current.keys()))
  } catch (err) {
    log.warn('check source sync local changes error', err)
  } finally {
    // eslint-disable-next-line require-atomic-updates
    checking = false
  }
}

const scheduleCheck = (wait = 300) => {
  if (checkTimeout) clearTimeout(checkTimeout)
  checkTimeout = setTimeout(() => {
    checkTimeout = null
    void checkLocalChanges()
  }, wait)
}

const handleUserApiListChanged = () => {
  scheduleCheck()
}

const handleConfigUpdated = (keys: Array<keyof LX.AppSetting>) => {
  if (!keys.includes('common.apiSource')) return
  activeChangedByUser = true
  scheduleCheck()
}

/**
 * 应用服务端下发的全量音源数据
 */
export const applyLocalSourceData = async(data: LX.Sync.Source.SourceData) => {
  if (applying) return
  applying = true
  const sentKeys = serverKeys
  try {
    await applyRemoteSourceData(data, sentKeys)
  } catch (err) {
    log.warn('apply remote source data error', err)
  } finally {
    // eslint-disable-next-line require-atomic-updates
    applying = false
    // 同步过程中本地新增/切换的变更补发一次
    await pushUnsyncedLocalChanges(data)
    // eslint-disable-next-line require-atomic-updates
    baseline = await buildBaseline()
    scheduleCheck(1000)
  }
}

/**
 * 应用服务端推送的增量动作
 */
export const handleRemoteSourceAction = async(action: LX.Sync.Source.ActionList) => {
  if (!action || typeof action.action != 'string' || applying) return
  applying = true
  try {
    switch (action.action) {
      case 'source_add':
        await applyRemoteSourceAdd(action.data)
        break
      case 'source_remove':
        await applyRemoteSourceRemove(action.data)
        break
      case 'source_set_active':
        await applyRemoteActiveSource(action.data.activeKey, action.data.activeUpdateTime)
        break
      case 'source_data_overwrite':
        await applyRemoteSourceData(action.data, serverKeys)
        break
      default:
        break
    }
  } catch (err) {
    log.warn('handle remote source action error', err)
  } finally {
    // eslint-disable-next-line require-atomic-updates
    applying = false
    if (action.action == 'source_data_overwrite') {
      await pushUnsyncedLocalChanges(action.data)
    } else if (consumeActiveCleared()) {
      // 远端删除了当前生效音源，把“已清除”同步回服务端
      const current = await getLocalSourceData()
      await sendAction({
        action: 'source_set_active',
        data: {
          activeKey: current.activeKey,
          activeUpdateTime: current.activeUpdateTime,
        },
      }).catch(() => {})
    }
    if (action.action == 'source_add') {
      for (const info of action.data) serverKeys?.add(info.key)
    } else if (action.action == 'source_remove') {
      for (const key of action.data) serverKeys?.delete(key)
    }
    // eslint-disable-next-line require-atomic-updates
    baseline = await buildBaseline()
    scheduleCheck(1000)
  }
}

export const registerSourceSyncEvent = async(socket: LX.Sync.Socket) => {
  syncSocket = socket
  if (!listenersRegistered) {
    userApiEvent.on('list_changed', handleUserApiListChanged)
    global.state_event.on('configUpdated', handleConfigUpdated)
    listenersRegistered = true
  }
  baseline = await buildBaseline()
  // eslint-disable-next-line require-atomic-updates
  serverKeys ??= new Set((await getLocalSourceView()).entries.map(entry => entry.key))
  scheduleCheck()
}

export const unregisterSourceSyncEvent = () => {
  if (listenersRegistered) {
    userApiEvent.off('list_changed', handleUserApiListChanged)
    global.state_event.off('configUpdated', handleConfigUpdated)
    listenersRegistered = false
  }
  if (checkTimeout) {
    clearTimeout(checkTimeout)
    checkTimeout = null
  }
  syncSocket = null
  baseline = null
  serverKeys = null
}
