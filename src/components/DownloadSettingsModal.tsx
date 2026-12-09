// [FORK:download] 下载设置弹窗：更改保存位置、删除本地文件
import { forwardRef, useImperativeHandle, useRef, useState } from 'react'
import { TouchableOpacity, View } from 'react-native'
import ConfirmAlert, { type ConfirmAlertType } from '@/components/common/ConfirmAlert'
import ChoosePath, { type ChoosePathType } from '@/components/common/ChoosePath'
import Text from '@/components/common/Text'
import { Icon } from '@/components/common/Icon'
import { useTheme } from '@/store/theme/hook'
import { useI18n } from '@/lang'
import { confirmDialog, createStyle, toast } from '@/utils/tools'
import { useUnmounted } from '@/utils/hooks'
import { deleteDownloadedVersion } from '@/core/download'
import { getDownloadedAudioVersions, type LocalAudioFile } from '@/core/download/localFiles'
import { getDownloadConfig, updateDownloadConfig } from '@/core/download/config'

export interface DownloadSettingsModalOptions {
  musicInfo: LX.Music.MusicInfo | LX.Download.ListItem
}

export interface DownloadSettingsModalType {
  show: (options: DownloadSettingsModalOptions) => void
}

export default forwardRef<DownloadSettingsModalType>((_props, ref) => {
  const theme = useTheme()
  const t = useI18n()
  const alertRef = useRef<ConfirmAlertType>(null)
  const choosePathRef = useRef<ChoosePathType>(null)
  const optionsRef = useRef<DownloadSettingsModalOptions | null>(null)
  const [visible, setVisible] = useState(false)
  const [savePath, setSavePath] = useState('')
  const [downloaded, setDownloaded] = useState(false)
  const [view, setView] = useState<'settings' | 'versions'>('settings')
  const [audios, setAudios] = useState<LocalAudioFile[]>([])
  const isUnmounted = useUnmounted()

  const handleShow = async() => {
    alertRef.current?.setVisible(true)
    setView('settings')
    setAudios([])
    const config = await getDownloadConfig()
    if (isUnmounted.current) return
    setSavePath(config.savePath)

    const musicInfo = optionsRef.current?.musicInfo
    if (!musicInfo) return
    setDownloaded(false)
    // 本地歌曲不参与下载文件判断，避免误删同名的下载文件
    const versions = (!('progress' in musicInfo) && musicInfo.source == 'local')
      ? []
      : await getDownloadedAudioVersions(musicInfo).catch(() => [])
    if (!isUnmounted.current) setDownloaded(versions.length > 0)
  }

  useImperativeHandle(ref, () => ({
    show(options) {
      optionsRef.current = options
      if (visible) {
        void handleShow()
      } else {
        setVisible(true)
        requestAnimationFrame(() => {
          void handleShow()
        })
      }
    },
  }))

  const handleChangePath = () => {
    // 先关闭当前弹窗再打开目录选择，避免多个 Modal 叠加
    alertRef.current?.setVisible(false)
    requestAnimationFrame(() => {
      choosePathRef.current?.show({
        title: t('download_settings_change_path'),
        dirOnly: true,
      })
    })
  }

  const handlePathConfirm = async(path: string) => {
    if (!path) return
    await updateDownloadConfig({ savePath: path })
    if (isUnmounted.current) return
    setSavePath(path)
    toast(t('download_settings_path_changed'))
    // 重新扫描新目录，刷新是否已下载的状态
    void handleShow()
  }

  const handleDelete = async() => {
    const musicInfo = optionsRef.current?.musicInfo
    if (!musicInfo) return
    const versions = await getDownloadedAudioVersions(musicInfo).catch(() => [])
    if (isUnmounted.current) return
    if (!versions.length) {
      setDownloaded(false)
      return
    }
    if (versions.length == 1) {
      const confirm = await confirmDialog({ message: t('download_settings_delete_confirm') })
      if (!confirm || isUnmounted.current) return
      await deleteDownloadedVersion(versions[0].path)
      if (isUnmounted.current) return
      setDownloaded(false)
      toast(t('download_settings_deleted'))
      return
    }
    setAudios(versions)
    setView('versions')
  }

  const handleDeleteVersion = async(audio: LocalAudioFile) => {
    const confirm = await confirmDialog({
      message: t('download_settings_delete_version_confirm', { name: `${audio.base}.${audio.ext}` }),
    })
    if (!confirm || isUnmounted.current) return
    await deleteDownloadedVersion(audio.path)
    if (isUnmounted.current) return
    toast(t('download_settings_deleted'))

    const musicInfo = optionsRef.current?.musicInfo
    const remaining = musicInfo ? await getDownloadedAudioVersions(musicInfo).catch(() => []) : []
    if (isUnmounted.current) return
    if (!remaining.length) {
      setDownloaded(false)
      setAudios([])
      setView('settings')
    } else {
      setAudios(remaining)
    }
  }

  return (
    <>
      {visible
        ? (
            <ConfirmAlert
              ref={alertRef}
              title={view == 'versions' ? t('download_settings_delete_select_title') : t('download_settings_title')}
              cancelText={t('close')}
              showConfirm={false}
            >
              {view == 'versions'
                ? (
                    <View style={styles.content}>
                      {audios.map(audio => (
                        <TouchableOpacity
                          key={audio.path}
                          style={{ ...styles.action, ...styles.versionItem, backgroundColor: theme['c-primary-background'] }}
                          activeOpacity={0.5}
                          onPress={() => { void handleDeleteVersion(audio) }}
                        >
                          <Text size={14} numberOfLines={1} style={styles.versionName}>{`${audio.base}.${audio.ext}`}</Text>
                          <Icon name="remove" size={16} color={theme['c-primary-dark-300']} />
                        </TouchableOpacity>
                      ))}
                    </View>
                  )
                : (
                    <View style={styles.content}>
                      <Text size={12} color={theme['c-font-label']}>{t('download_settings_save_path')}</Text>
                      <Text size={13} style={styles.path} numberOfLines={2}>{savePath}</Text>
                      <TouchableOpacity
                        style={{ ...styles.action, backgroundColor: theme['c-primary-background'] }}
                        activeOpacity={0.5}
                        onPress={handleChangePath}
                      >
                        <Icon name="add_folder" size={16} color={theme['c-primary-dark-300']} />
                        <Text size={14} style={styles.actionText}>{t('download_settings_change_path')}</Text>
                      </TouchableOpacity>
                      {downloaded
                        ? (
                            <TouchableOpacity
                              style={{ ...styles.action, backgroundColor: theme['c-primary-background'] }}
                              activeOpacity={0.5}
                              onPress={() => { void handleDelete() }}
                            >
                              <Icon name="remove" size={16} color={theme['c-primary-dark-300']} />
                              <Text size={14} style={styles.actionText}>{t('download_settings_delete')}</Text>
                            </TouchableOpacity>
                          )
                        : null}
                    </View>
                  )}
            </ConfirmAlert>
          )
        : null}
      <ChoosePath ref={choosePathRef} onConfirm={(path) => { void handlePathConfirm(path) }} />
    </>
  )
})

const styles = createStyle({
  content: {
    paddingTop: 4,
    paddingBottom: 4,
  },
  path: {
    marginTop: 4,
    marginBottom: 12,
  },
  action: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingTop: 10,
    paddingBottom: 10,
    paddingLeft: 12,
    paddingRight: 12,
    borderRadius: 4,
    marginBottom: 8,
  },
  actionText: {
    marginLeft: 8,
  },
  versionItem: {
    justifyContent: 'space-between',
  },
  versionName: {
    flex: 1,
  },
})
