// fork: 自定义音源同步的本地变更推送与远端动作分发
import { event as userApiEvent } from '@/store/userApi/event'
import { SYNC_CLOSE_CODE } from '../constants'
import log from '../log'
import {
  applyRemoteActiveSource,
  applyRemoteSourceAdd,
  applyRemoteSourceData,
  applyRemoteSourceRemove,
  buildSourceKey,
  getActiveKeyFromEntries,
  getLocalSourceData,
  getLocalSourceView,
} from './data'
import {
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
let lastSentKeys: Set<string> | null = null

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
 * 记录本次已上报给服务端的音源 key，供 set_data 时判断哪些本地脚本不应被删除
 */
export const setLastSentSourceData = (data: LX.Sync.Source.SourceData) => {
  lastSentKeys = new Set(data.sources.map(info => info.key))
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
    if (activeKey != currentBaseline.activeKey) await setSourceActiveRecord(activeKey, now)

    const data = await getLocalSourceData()
    const added = data.sources.filter(info => currentBaseline.items.get(info.scriptMD5) !== current.get(info.scriptMD5))
    const removedKeys: string[] = []
    for (const scriptMD5 of currentBaseline.items.keys()) {
      if (!current.has(scriptMD5)) removedKeys.push(buildSourceKey(scriptMD5))
    }

    if (added.length) await sendAction({ action: 'source_add', data: added })
    if (removedKeys.length) await sendAction({ action: 'source_remove', data: removedKeys })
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
  scheduleCheck()
}

/**
 * 应用服务端下发的全量音源数据
 */
export const applyLocalSourceData = async(data: LX.Sync.Source.SourceData) => {
  if (applying) return
  applying = true
  const keepKeys = lastSentKeys
  lastSentKeys = null
  try {
    await applyRemoteSourceData(data, keepKeys)
  } catch (err) {
    log.warn('apply remote source data error', err)
  } finally {
    // eslint-disable-next-line require-atomic-updates
    applying = false
    const current = await getLocalSourceData()
    // 同步过程中新增的脚本（不在服务端返回的数据里）补发一次
    const incomingKeys = new Set((Array.isArray(data.sources) ? data.sources : []).map(info => info.key))
    const extra = current.sources.filter(info => !incomingKeys.has(info.key))
    if (extra.length) await sendAction({ action: 'source_add', data: extra }).catch(() => {})
    // 同步过程中用户又切换了生效音源时补发
    if (current.activeKey != data.activeKey) {
      await sendAction({
        action: 'source_set_active',
        data: {
          activeKey: current.activeKey,
          activeUpdateTime: current.activeUpdateTime,
        },
      }).catch(() => {})
    }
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
        await applyRemoteSourceData(action.data)
        break
      default:
        break
    }
  } catch (err) {
    log.warn('handle remote source action error', err)
  } finally {
    // eslint-disable-next-line require-atomic-updates
    applying = false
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
  lastSentKeys = null
}
