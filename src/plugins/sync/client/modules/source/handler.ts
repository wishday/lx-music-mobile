// fork: 自定义音源同步，这个文件导出的方法将暴露给服务端调用，第一个参数固定为当前 socket 对象
import log from '../../../log'
import { buildSourceDataKey, getLocalSourceData } from '../../../source/data'
import {
  applyLocalSourceData,
  handleRemoteSourceAction,
  registerSourceSyncEvent,
  setLastSentSourceData,
  unregisterSourceSyncEvent,
} from '../../../source/event'

const logInfo = (eventName: string) => {
  log.info(`[${eventName}]${eventName.replace('source:sync:source_sync_', '').replace(/_/g, ' ')}`)
}

const handler: LX.Sync.ClientSyncHandlerSourceActions<LX.Sync.Socket> = {
  async onSourceSyncAction(socket, action) {
    if (!socket.moduleReadys?.source) return
    await handleRemoteSourceAction(action)
  },

  async source_sync_get_md5(socket) {
    logInfo('source:sync:source_sync_get_md5')
    return buildSourceDataKey(await getLocalSourceData())
  },

  async source_sync_get_data(socket) {
    logInfo('source:sync:source_sync_get_data')
    const data = await getLocalSourceData()
    setLastSentSourceData(data)
    return data
  },

  async source_sync_set_data(socket, data) {
    logInfo('source:sync:source_sync_set_data')
    await applyLocalSourceData(data)
  },

  async source_sync_finished(socket) {
    logInfo('source:sync:finished')
    socket.moduleReadys.source = true
    await registerSourceSyncEvent(socket)
    socket.onClose(() => {
      unregisterSourceSyncEvent()
    })
  },
}

export default handler
