// [FORK:download] 下载音质选择弹窗（每次都显示，默认最高可用音质并记住上次选择）
import { forwardRef, useImperativeHandle, useRef, useState } from 'react'
import { TouchableOpacity, View } from 'react-native'
import ConfirmAlert, { type ConfirmAlertType } from '@/components/common/ConfirmAlert'
import Text from '@/components/common/Text'
import { Icon } from '@/components/common/Icon'
import { useTheme } from '@/store/theme/hook'
import { useI18n } from '@/lang'
import { createStyle } from '@/utils/tools'
import { useUnmounted } from '@/utils/hooks'
import { getQualityName, type DownloadQualityItem } from '@/core/download'
import { getDownloadConfig, updateDownloadConfig } from '@/core/download/config'

export interface DownloadQualityModalOptions {
  qualitys: DownloadQualityItem[]
  onConfirm: (quality: LX.Quality) => void
}

export interface DownloadQualityModalType {
  show: (options: DownloadQualityModalOptions) => void
}

export default forwardRef<DownloadQualityModalType>((_props, ref) => {
  const theme = useTheme()
  const t = useI18n()
  const alertRef = useRef<ConfirmAlertType>(null)
  const optionsRef = useRef<DownloadQualityModalOptions | null>(null)
  const [visible, setVisible] = useState(false)
  const [qualitys, setQualitys] = useState<DownloadQualityItem[]>([])
  const [selected, setSelected] = useState<LX.Quality | null>(null)
  const isUnmounted = useUnmounted()

  const handleShow = async() => {
    alertRef.current?.setVisible(true)
    const options = optionsRef.current
    if (!options) return
    const config = await getDownloadConfig()
    if (isUnmounted.current) return
    const lastQuality = config.lastQuality
    const hasLast = lastQuality != null && options.qualitys.some(item => item.quality == lastQuality)
    setSelected(hasLast ? lastQuality : (options.qualitys[0]?.quality ?? null))
  }

  useImperativeHandle(ref, () => ({
    show(options) {
      optionsRef.current = options
      setQualitys(options.qualitys)
      // 先给出最高可用音质，避免配置读取完成前点击确认无效
      setSelected(options.qualitys[0]?.quality ?? null)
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

  const handleConfirm = () => {
    const options = optionsRef.current
    if (!options || !selected) return
    void updateDownloadConfig({ lastQuality: selected })
    alertRef.current?.setVisible(false)
    options.onConfirm(selected)
  }

  return visible
    ? (
        <ConfirmAlert
          ref={alertRef}
          title={t('download_quality_title')}
          onConfirm={handleConfirm}
        >
          <View style={styles.content}>
            <Text size={12} color={theme['c-font-label']} style={styles.tip}>{t('download_quality_tip')}</Text>
            {qualitys.map((item) => {
              const active = selected == item.quality
              const name = getQualityName(item.quality)
              // 码率未知时保留档位后缀，避免 320k / 128k 两行都显示成 MP3 无法区分
              const qualityName = name == 'MP3' && item.bitrateKbps == null ? item.quality : name
              return (
                <TouchableOpacity
                  key={item.quality}
                  style={{ ...styles.item, borderColor: active ? theme['c-primary-dark-300'] : 'transparent' }}
                  activeOpacity={0.5}
                  onPress={() => { setSelected(item.quality) }}
                >
                  <View style={styles.itemInfo}>
                    <Text size={14} color={active ? theme['c-primary-dark-500'] : theme['c-font']} style={styles.name}>{qualityName}{item.bitrateKbps == null ? '' : `--${item.bitrateKbps} Kbps`}</Text>
                    <Text size={14} color={theme['c-font-label']} style={styles.size}>{item.size ?? '--'}</Text>
                  </View>
                  <Icon
                    name={active ? 'checkbox-marked' : 'checkbox-blank-outline'}
                    size={18}
                    color={active ? theme['c-primary-dark-300'] : theme['c-font-label']}
                  />
                </TouchableOpacity>
              )
            })}
          </View>
        </ConfirmAlert>
      )
    : null
})

const styles = createStyle({
  content: {
    paddingTop: 8,
    paddingBottom: 4,
    gap: 6,
  },
  tip: {
    marginBottom: 2,
  },
  item: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderWidth: 2,
    paddingTop: 8,
    paddingBottom: 8,
    paddingLeft: 10,
    paddingRight: 10,
    borderRadius: 4,
  },
  itemInfo: {
    flexDirection: 'row',
    alignItems: 'center',
    flexShrink: 1,
  },
  name: {
    flexShrink: 1,
  },
  size: {
    marginLeft: 10,
  },
})
