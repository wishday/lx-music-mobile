// fork: 自定义音源同步（与服务端 src/types/source_sync.d.ts 保持一致）
declare namespace LX {
  namespace Sync {
    interface SourceConfig {
      skipSnapshot: boolean
    }

    interface EnabledFeatures {
      source?: false | SourceConfig
    }

    type ServerSyncSourceActions = WarpPromiseRecord<{
      onSourceSyncAction: (action: LX.Sync.Source.ActionList) => void
    }>

    type ClientSyncSourceActions = WarpPromiseRecord<{
      onSourceSyncAction: (action: LX.Sync.Source.ActionList) => void
      source_sync_get_md5: () => string
      source_sync_get_data: () => LX.Sync.Source.SourceData
      source_sync_set_data: (data: LX.Sync.Source.SourceData) => void
      source_sync_finished: () => void
    }>
    type ClientSyncHandlerSourceActions<Socket> = WarpSyncHandlerActions<Socket, ClientSyncSourceActions>

    namespace Source {
      interface SourceInfo {
        /**
         * 跨设备稳定标识，固定为 `user_api:<scriptMD5>`
         */
        key: string
        name: string
        description: string
        author: string
        homepage: string
        version: string
        allowShowUpdateAlert: boolean
        /**
         * 该脚本在本机被导入/更新的时间，用于元数据冲突时取新
         */
        updateTime: number
        scriptMD5: string
        /**
         * 脚本正文，仅传输与服务器落盘时存在
         */
        script: string
      }

      interface SourceData {
        sources: SourceInfo[]
        /**
         * 生效音源的稳定 key，空字符串表示未设置
         */
        activeKey: string
        activeUpdateTime: number
      }

      interface ActiveSource {
        activeKey: string
        activeUpdateTime: number
      }

      interface SyncActionBase <A> {
        action: A
      }
      interface SyncActionData<A, D> extends SyncActionBase<A> {
        data: D
      }
      type SyncAction<A, D = undefined> = D extends undefined ? SyncActionBase<A> : SyncActionData<A, D>
      type ActionList = SyncAction<'source_data_overwrite', SourceData>
      | SyncAction<'source_add', SourceInfo[]>
      | SyncAction<'source_remove', string[]>
      | SyncAction<'source_set_active', ActiveSource>
    }
  }
}
