// [FORK:download] 本地已有文件时选择覆盖替换或创建新版本
import { forwardRef, useImperativeHandle, useRef, useState } from 'react'
import { TouchableOpacity, View } from 'react-native'
import ConfirmAlert, { type ConfirmAlertType } from '@/components/common/ConfirmAlert'
import Text from '@/components/common/Text'
import { Icon } from '@/components/common/Icon'
import { useTheme } from '@/store/theme/hook'
import { useI18n } from '@/lang'
import { createStyle } from '@/utils/tools'
import type { DownloadMode } from '@/core/download'
import type { LocalAudioSummary } from '@/core/download/localFiles'

export interface DownloadModeModalOptions {
  localFile?: LocalAudioSummary
  onChoose: (mode: Exclude<DownloadMode, 'normal'>) => void
}

export interface DownloadModeModalType {
  show: (options: DownloadModeModalOptions) => void
}

export default forwardRef<DownloadModeModalType>((_props, ref) => {
  const theme = useTheme()
  const t = useI18n()
  const alertRef = useRef<ConfirmAlertType>(null)
  const optionsRef = useRef<DownloadModeModalOptions | null>(null)
  const [visible, setVisible] = useState(false)
  const [localFile, setLocalFile] = useState<LocalAudioSummary | undefined>()

  useImperativeHandle(ref, () => ({
    show(options) {
      optionsRef.current = options
      setLocalFile(options.localFile)
      if (visible) {
        alertRef.current?.setVisible(true)
      } else {
        setVisible(true)
        requestAnimationFrame(() => {
          alertRef.current?.setVisible(true)
        })
      }
    },
  }))

  const handleChoose = (mode: Exclude<DownloadMode, 'normal'>) => {
    const options = optionsRef.current
    if (!options) return
    alertRef.current?.setVisible(false)
    requestAnimationFrame(() => {
      options.onChoose(mode)
    })
  }

  const fileSize = localFile?.size == null ? '--' : `${(localFile.size / 1024 / 1024).toFixed(2)} MB`

  return visible
    ? (
        <ConfirmAlert
          ref={alertRef}
          title={t('download_mode_title')}
          cancelText={t('cancel')}
          showConfirm={false}
        >
          <View style={styles.content}>
            <Text size={12} color={theme['c-font-label']} style={styles.tip}>{t('download_mode_tip')}</Text>
            {localFile != null && (
              <View style={styles.fileInfo}>
                <Text size={12} color={theme['c-font']} style={styles.fileLine}>
                  {t('download_mode_file', { name: localFile.fileName, size: fileSize })}
                </Text>
                <Text size={12} color={theme['c-font']} style={styles.fileLine}>
                  {t('download_mode_bitrate')}{localFile.bitrateKbps == null ? t('download_mode_bitrate_unknown') : `${localFile.bitrateKbps} Kbps`}
                </Text>
              </View>
            )}
            <TouchableOpacity
              style={{ ...styles.action, backgroundColor: theme['c-primary-background'] }}
              activeOpacity={0.5}
              onPress={() => { handleChoose('overwrite') }}
            >
              <Icon name="download-2" size={16} color={theme['c-primary-dark-300']} />
              <Text size={14} style={styles.actionText}>{t('download_mode_overwrite')}</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={{ ...styles.action, backgroundColor: theme['c-primary-background'] }}
              activeOpacity={0.5}
              onPress={() => { handleChoose('version') }}
            >
              <Icon name="add-music" size={16} color={theme['c-primary-dark-300']} />
              <Text size={14} style={styles.actionText}>{t('download_mode_new_version')}</Text>
            </TouchableOpacity>
          </View>
        </ConfirmAlert>
      )
    : null
})

const styles = createStyle({
  content: {
    paddingTop: 4,
    paddingBottom: 4,
  },
  tip: {
    marginBottom: 10,
  },
  fileInfo: {
    marginBottom: 10,
  },
  fileLine: {
    marginBottom: 4,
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
})
