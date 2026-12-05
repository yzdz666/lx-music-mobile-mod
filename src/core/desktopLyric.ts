import {
  hideDesktopLyricView,
  showDesktopLyricView,
  setSendLyricTextEvent,
  setLyric,
  play,
  pause,
  seek,
  setPlaybackRate,
  toggleTranslation,
  toggleRoma,
  toggleLock,
  setColor,
  setAlpha,
  setTextSize,
  setShowToggleAnima,
  setSingleLine,
  setPosition,
  setMaxLineNum,
  setWidth,
  setLyricTextPosition,
  checkOverlayPermission,
  openOverlayPermissionActivity,
  onPositionChange,
} from '@/utils/nativeModules/lyricDesktop'
import settingState from '@/store/setting/state'
import playerState from '@/store/player/state'
import { tranditionalize } from '@/utils/simplify-chinese-main'
import { hasWordTags, stripWordTags, filterWordLyric } from '@/utils/wordLyric'
import { stripLyricPlaceholderLines } from '@/utils/lrcTools'
import { sanitizeLyricText, parseLyricLine } from '@/core/lyricSanitize'
import { getPosition } from '@/plugins/player'
export {
  onLyricLinePlay,
} from '@/utils/nativeModules/lyricDesktop'

/**
 * 组装桌面歌词要用的四份文本。
 *
 * 不能直接用 playerState.musicInfo.lrc：那是音源给的**原始**歌词，
 * 里面带着「录制：Lightroom Studio」「弦乐编曲：…」这类制作名单，
 * 而 App 内歌词走的是 handleSetLyric 清洗后的版本 —— 两边就出现
 * 「App 里干净、桌面歌词在滚制作名单」的不一致。这里统一走同一套清洗。
 */
const buildDesktopLyricText = () => {
  const info = playerState.musicInfo
  const setting = settingState.setting
  const clean = (raw: string | null | undefined, dedupe = true) => sanitizeLyricText(
    stripLyricPlaceholderLines(raw ?? ''),
    { title: info.name, artist: info.singer, dedupe },
  )
  const rawLrc = info.lrc ?? ''
  const inlineWord = hasWordTags(rawLrc)
  /**
   * 顺序必须是「先剥逐字标签、再清洗」。
   *
   * sanitizeLyricText 认的是纯文本形状（「短字段名：短内容」）。逐字格式的行
   * 长这样：`<0,167>录<167,167>制<334,167>：<501,167>Soulboy`，冒号被标签包围，
   * 形状判断和关键词都失效 —— 实测《特别的人》制作名单 15 行全部漏网
   * （清洗后 64 行，正确应为 49 行），桌面歌词会照旧滚制作名单。
   */
  let lrc = clean(inlineWord ? stripWordTags(rawLrc) : rawLrc)
  let tlrc = clean(info.tlrc, false)
  let rlrc = clean(info.rlrc, false)
  let wordLyric = info.lxlrc ?? (inlineWord ? rawLrc : '')
  if (wordLyric) {
    const keptTimes = lrc.split(/\r\n|\n|\r/).map(line => parseLyricLine(line).times[0])
      .filter(time => time != null)
    wordLyric = filterWordLyric(wordLyric, keptTimes)
  }
  if (setting['player.isS2t']) {
    lrc = tranditionalize(lrc)
    tlrc = tranditionalize(tlrc)
    if (wordLyric) wordLyric = tranditionalize(wordLyric)
  }
  return { lrc, tlrc, rlrc, wordLyric }
}

export const showDesktopLyric = async() => {
  const setting = settingState.setting
  // 原生侧保证：无论窗口是新建还是已存在，这次调用都会 resolve（失败则 reject），
  // 因此这里可以放心 await，不需要额外加超时兜底。
  await showDesktopLyricView({
    isShowToggleAnima: setting['desktopLyric.showToggleAnima'],
    isSingleLine: setting['desktopLyric.isSingleLine'],
    isLock: setting['desktopLyric.isLock'],
    unplayColor: setting['desktopLyric.style.lyricUnplayColor'],
    playedColor: setting['desktopLyric.style.lyricPlayedColor'],
    shadowColor: setting['desktopLyric.style.lyricShadowColor'],
    opacity: setting['desktopLyric.style.opacity'],
    textSize: setting['desktopLyric.style.fontSize'],
    width: setting['desktopLyric.width'],
    maxLineNum: setting['desktopLyric.maxLineNum'],
    positionX: setting['desktopLyric.position.x'],
    positionY: setting['desktopLyric.position.y'],
    textPositionX: setting['desktopLyric.textPosition.x'],
    textPositionY: setting['desktopLyric.textPosition.y'],
  }).catch(err => { console.log('show desktop lyric failed', err) })
  const { lrc, tlrc, rlrc, wordLyric } = buildDesktopLyricText()
  await setLyric(lrc, tlrc, rlrc, wordLyric)
  // 桌面歌词独立控制翻译显示（设置 → 桌面歌词 → 显示翻译）。
  // 注意这里不能带 `&& !!tlrc`：开关是全局状态，一旦因为「当前这首没有翻译」
  // 被置成 false，下一首有翻译的歌也不会再显示翻译了，而且设置页那个开关
  // 看起来还是开着的。有没有翻译由原生按 translationText 是否为空自行判断。
  await toggleTranslation(setting['desktopLyric.showTranslation'])
  if (playerState.isPlay && !global.lx.gettingUrlId) {
    void getPosition().then(position => {
      void play(position * 1000)
    })
  }
}

export const hideDesktopLyric = async() => {
  // 同上：前后台切换会高频调用，调用方全是 void，这里必须自己兜住 reject
  await hideDesktopLyricView().catch(() => {})
}

export const playDesktopLyric = play
export const pauseDesktopLyric = pause
/** 拖动进度条：只定位，不改变播放状态 */
export const seekDesktopLyric = seek
export const setDesktopLyric = setLyric
export const setDesktopLyricPlaybackRate = setPlaybackRate
export const toggleDesktopLyricTranslation = toggleTranslation
export const toggleDesktopLyricRoma = toggleRoma
export const toggleDesktopLyricLock = toggleLock
export const setDesktopLyricColor = async(unplayColor: string | null, playedColor: string | null, shadowColor: string | null) => {
  return setColor(unplayColor ?? settingState.setting['desktopLyric.style.lyricUnplayColor'],
    playedColor ?? settingState.setting['desktopLyric.style.lyricPlayedColor'],
    shadowColor ?? settingState.setting['desktopLyric.style.lyricShadowColor'],
  )
}
export const setDesktopLyricAlpha = setAlpha
export const setDesktopLyricTextSize = setTextSize
export const setShowDesktopLyricToggleAnima = setShowToggleAnima
export const setDesktopLyricSingleLine = setSingleLine
export const setDesktopLyricPosition = setPosition
export const setDesktopLyricMaxLineNum = setMaxLineNum
export const setDesktopLyricWidth = setWidth
export const setDesktopLyricTextPosition = async(x: LX.AppSetting['desktopLyric.textPosition.x'] | null, y: LX.AppSetting['desktopLyric.textPosition.y'] | null) => {
  return setLyricTextPosition(x ?? settingState.setting['desktopLyric.textPosition.x'], y ?? settingState.setting['desktopLyric.textPosition.y'])
}
export const checkDesktopLyricOverlayPermission = checkOverlayPermission
export const openDesktopLyricOverlayPermissionActivity = openOverlayPermissionActivity
export const onDesktopLyricPositionChange = onPositionChange


export const showRemoteLyric = async(isSend: boolean) => {
  await setSendLyricTextEvent(isSend)
  if (isSend) {
    const { lrc, tlrc, rlrc, wordLyric } = buildDesktopLyricText()
    await setLyric(lrc, tlrc, rlrc, wordLyric)
    if (playerState.isPlay && !global.lx.gettingUrlId) {
      void getPosition().then(position => {
        void play(position * 1000)
      })
    }
  }
}
