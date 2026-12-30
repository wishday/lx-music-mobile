// [FORK:refresh-url] 手动重新向当前音源获取播放地址并从头播放
import playerState from '@/store/player/state'
import { pause, setMusicUrl } from '@/core/player/player'

export const canRefreshCurrentMusic = (musicInfo: LX.Music.MusicInfo | LX.Download.ListItem | null | undefined) => {
  return musicInfo != null && !('progress' in musicInfo) && musicInfo.source != 'local'
}

export const refreshCurrentMusicUrl = async() => {
  const musicInfo = playerState.playMusicInfo.musicInfo
  if (!canRefreshCurrentMusic(musicInfo)) return false
  // 正在获取播放地址时不重复触发，避免暂停并清零进度后 setMusicUrl 被跳过
  if (global.lx.gettingUrlId) return false
  if (playerState.playMusicInfo.musicInfo !== musicInfo) return false
  // 先暂停并清零进度，避免异步取地址期间旧播放进度继续推进；
  // setMusicUrl(..., true) 会跳过当前音质的 URL 缓存重新请求，
  // 成功后 setResource 会按 nowPlayTime(0) 从头播放
  await pause()
  global.app_event.pause()
  global.app_event.setProgress(0)
  setMusicUrl(musicInfo, true)
  return true
}
