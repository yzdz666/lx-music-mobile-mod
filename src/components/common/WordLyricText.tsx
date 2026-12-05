import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { Text } from 'react-native'
import { setSpText } from '@/utils/pixelRatio'
import { useTextShadow, useTheme } from '@/store/theme/hook'
import { useSettingValue } from '@/store/setting/hook'
import { buildWordUnits, splitWordLine, type WordLyricLine } from '@/utils/wordLyric'
import { useProgress, useIsPlay } from '@/store/player/hook'

interface Props {
  wordLine: WordLyricLine
  size: number
  lineHeight: number
  textAlign: 'left' | 'center' | 'right'
  activeColor: string
  inactiveColor: string
}

/**
 * 把主题色转成带透明度的 rgba。
 *
 * 普通歌词行的未选中态是「c-350 + opacity 0.6」（见 Vertical/Lyric.tsx 的 colors[2]），
 * 而单个 Text 里没法只给其中一段设 opacity —— 给整行设会把已唱的字也一起变淡。
 * 所以这里直接把颜色算成 60% 透明度，让当前行的未唱字和其它行的灰字完全一致。
 */
const withAlpha = (color: string, alpha: number) => {
  if (!color) return color
  let r = 0
  let g = 0
  let b = 0
  if (color[0] == '#') {
    const hex = color.slice(1)
    if (hex.length == 3) {
      r = parseInt(hex[0] + hex[0], 16)
      g = parseInt(hex[1] + hex[1], 16)
      b = parseInt(hex[2] + hex[2], 16)
    } else if (hex.length >= 6) {
      r = parseInt(hex.slice(0, 2), 16)
      g = parseInt(hex.slice(2, 4), 16)
      b = parseInt(hex.slice(4, 6), 16)
    } else return color
  } else {
    const m = /rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/.exec(color)
    if (!m) return color
    r = parseInt(m[1], 10)
    g = parseInt(m[2], 10)
    b = parseInt(m[3], 10)
  }
  return `rgba(${r},${g},${b},${alpha})`
}

/**
 * 逐字歌词渲染（卡拉 OK 式逐字推进）
 *
 * 1.22.41 及以前的实现是「flex 行 + 每个字一个 Text，当前字再套一层 Animated.Text」。
 * 这套结构在 Android 上有三个无法回避的问题，用户视频里全部能看到：
 *
 * 1. 当前字变黑、上下错位：嵌套的 Animated.Text 不继承父 Text 的 color / lineHeight，
 *    字一进入「正在唱」状态就变成默认黑色，并且按自己的字体度量排版，
 *    与左右两边的字不在同一基线（截图里那个单独的「鼓」字）。
 * 2. 整行冲出屏幕：flexWrap 只在「子项之间」换行，遇到一个很宽的英文单元
 *    或者父容器宽度不确定时，整行会按内容宽度排版，左右同时被裁掉。
 * 3. 未唱部分颜色不对：flex 版没有走整行的 opacity，未唱字比别的歌词行深一大截，
 *    看起来像「黑字」而不是灰字。
 *
 * 现在改成**单个 Text + 两段嵌套 Text**：已唱的字一段（主色），未唱的一段（灰色）。
 * 换行、基线、字距、对齐全部交给系统文本排版，物理上不可能再错位或溢出；
 * 每帧只改一次 state（且只在「当前字」变化时才改），开销比原来 60 次 setValue 还低。
 *
 * 时钟仍然是「进度事件校准 + rAF 插值」，保留原有的缓冲检测与漂移纠正逻辑。
 */
export default memo(({ wordLine, size, lineHeight, textAlign, activeColor, inactiveColor }: Props) => {
  const { nowPlayTime } = useProgress()
  const isPlay = useIsPlay()
  const theme = useTheme()
  const textShadow = useTextShadow()
  const playbackRate = useSettingValue('player.playbackRate')

  const units = useMemo(() => buildWordUnits(wordLine.words), [wordLine])

  const [activeIndex, setActiveIndex] = useState(-1)
  const baseRef = useRef({ time: 0, at: 0, playing: false, rate: 1 })
  const rateRef = useRef(playbackRate)
  const rafRef = useRef<number | null>(null)
  const indexRef = useRef(-1)
  // 上一次进度采样的「位置 + 到达时刻」，用来判断音频是不是在缓冲（位置没前进）
  const sampleRef = useRef({ pos: 0, at: 0 })
  // 上一帧的歌曲时间：用来识别「用户把进度条往回拖」
  const nowRef = useRef(0)
  const unitsRef = useRef(units)
  unitsRef.current = units

  const readClock = () => {
    const base = baseRef.current
    return base.playing ? base.time + (Date.now() - base.at) * base.rate : base.time
  }

  /** 只在「当前字」真的变化时 setState，避免每帧触发 React 渲染 */
  const applyIndex = (index: number) => {
    if (indexRef.current == index) return
    indexRef.current = index
    setActiveIndex(index)
  }

  // 每帧：把本地时钟换算成「唱到第几个字」
  const frameRef = useRef<(now: number) => void>(() => {})
  frameRef.current = (now: number) => {
    const list = unitsRef.current
    if (!list.length) return
    // 先记下本帧时间，再判断是否比上一帧明显回退（用户把进度条往回拖）
    const prevNow = nowRef.current
    nowRef.current = now

    /**
     * 行末收尾：最后一个字的时长走完，整行必须处于「全部已唱」。
     *
     * 歌词行什么时候切走由 lrc-file-parser 决定，它和这里的逐字时钟不是同一个源，
     * 切行最多可能早几十毫秒。没有这一步，最后一个字就会永远停在半亮状态。
     */
    let last = list[list.length - 1]
    for (let i = list.length - 1; i >= 0; i--) {
      if (list[i].duration > 0) {
        last = list[i]
        break
      }
    }
    const lineEnd = last.time + Math.max(1, last.duration)
    /**
     * 时钟根本不在这一行附近：切歌瞬间 store 里的进度还是上一首的位置
     * （可能差几分钟），拿它去比，新歌第一行会被直接判成「整行已唱」。
     * 这里不推进，等下一次进度事件把时钟基准拉回来。
     */
    if (now > lineEnd + 3000 && indexRef.current < 0) return
    if (now >= lineEnd) {
      applyIndex(list.length)
      return
    }

    const { index } = splitWordLine(list, now)
    // 逐字只前进，不倒退：进度采样是异步的，时钟一抖动 index 就会往回退一格，
    // 用户看到的是「唱过的字又灭了」。只有换行才由下面的 effect 重置。
    //
    // 但「用户把进度条往回拖」必须允许倒退：现在时间比上一帧早 250ms 以上，
    // 就不是采样抖动，而是真的往回走了，否则同一句里拖回去，后半句仍然全亮。
    if (index > indexRef.current) applyIndex(index)
    else if (index < indexRef.current && now < prevNow - 250) applyIndex(index)
  }

  // 进度事件 → 校准本地时钟
  useEffect(() => {
    const ts = Date.now()
    const now = nowPlayTime * 1000
    const base = baseRef.current
    const rateChanged = rateRef.current != playbackRate
    rateRef.current = playbackRate

    if (rateChanged) {
      baseRef.current = { time: now, at: ts, playing: isPlay, rate: playbackRate }
    } else if (!isPlay) {
      // 刚按下暂停时不能直接用 nowPlayTime：进度事件 1s 一次，暂停瞬间它最多落后 1 秒，
      // 直接对齐会让逐字往回跳一下。这里沿用本地预测值。
      const cur = base.playing ? base.time + (ts - base.at) * base.rate : now
      baseRef.current = { time: cur, at: ts, playing: false, rate: playbackRate }
    } else if (!base.playing) {
      // 从暂停恢复
      baseRef.current = { time: now, at: ts, playing: true, rate: playbackRate }
    } else {
      const predicted = base.time + (ts - base.at) * base.rate
      const diff = now - predicted
      /**
       * 缓冲 / 卡顿检测：看「进度采样前进了多少」和「墙钟过了多少」是否匹配。
       * 音频缓冲时 getPosition 会停住不动，而本地时钟仍在按 Date.now() 往前插值，
       * 缓冲 1.2 秒，时钟就白白多跑 1.2 秒，之后整首歌的逐字都比人声快。
       */
      const prev = sampleRef.current
      const dPos = now - prev.pos
      const dTs = ts - prev.at
      const stalled = prev.at > 0 && dTs > 400 && dPos < dTs * 0.7

      if (stalled) {
        baseRef.current = { time: now, at: ts, playing: true, rate: playbackRate }
      } else if (diff > 400) {
        // 目标位置明显更靠前（拖进度条往后 / 缓冲结束后追上）：直接对齐
        baseRef.current = { time: now, at: ts, playing: true, rate: playbackRate }
      } else if (diff > 30) {
        // 目标略靠前：按一半权重追上，1~2 次事件内收敛，肉眼看不到跳变
        baseRef.current = { time: predicted + diff * 0.5, at: ts, playing: true, rate: playbackRate }
      } else if (diff < -1500) {
        // 明显超前（不是采样延迟能解释的量）：切歌残留 / 长时间卡顿后的残差
        baseRef.current = { time: now, at: ts, playing: true, rate: playbackRate }
      }
      // -1500 <= diff <= 30 且没在缓冲：采样位置比本地时钟靠后，是 getPosition 的
      // 异步延迟造成的「样本旧」，不是播放位置真的退了，保持本地时钟不动。

      if (dTs > 0) sampleRef.current = { pos: now, at: ts }
    }

    frameRef.current(readClock())
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nowPlayTime, isPlay, playbackRate, units])

  // 换行 / 切歌：渲染单元变了，逐字进度必须从头开始
  useEffect(() => {
    indexRef.current = -1
    setActiveIndex(-1)
    // 切歌瞬间 nowPlayTime 还是上一首的位置，先别急着重算，
    // 等进度事件把时钟基准拉到新歌再推进（否则第一行会被误判成已唱完）
    const t = nowPlayTime * 1000
    const lineStart = units.length ? units[0].time : 0
    if (Math.abs(t - lineStart) > 5000) return
    frameRef.current(readClock())
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [units])

  // 播放中才跑 rAF：暂停时逐字进度是静止的，没必要每秒烧 60 帧
  useEffect(() => {
    if (!isPlay) return
    let lastAt = 0
    const loop = () => {
      const now = Date.now()
      // 限到 ~60fps。高刷屏下 rAF 每秒 90~120 次，多出来的帧不会让画面更细腻，
      // 只会把 JS 线程占满，让进度回调变旧。
      if (now - lastAt >= 16) {
        lastAt = now
        frameRef.current(readClock())
      }
      rafRef.current = requestAnimationFrame(loop)
    }
    rafRef.current = requestAnimationFrame(loop)
    return () => {
      if (rafRef.current != null) {
        cancelAnimationFrame(rafRef.current)
        rafRef.current = null
      }
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isPlay, units])

  const segments = useMemo(() => {
    if (activeIndex >= units.length) return { sung: units.map(u => u.text).join(''), rest: '' }
    if (activeIndex < 0) return { sung: '', rest: units.map(u => u.text).join('') }
    return {
      sung: units.slice(0, activeIndex + 1).map(u => u.text).join(''),
      rest: units.slice(activeIndex + 1).map(u => u.text).join(''),
    }
  }, [units, activeIndex])

  if (!units.length) return null

  const fontSize = setSpText(size)
  const fontFamily = theme['c-font-family']
  // 未唱部分与普通歌词行的「未选中」保持一致：60% 透明度
  const mutedInactive = withAlpha(inactiveColor, 0.6)
  const shadowStyle = textShadow
    ? {
        textShadowColor: theme['c-primary-dark-300-alpha-800'],
        textShadowOffset: { width: 0.2, height: 0.2 },
        textShadowRadius: 2,
      }
    : null

  // 整行一个 Text：换行、基线、字距、对齐全部由系统排版决定。
  // 两段嵌套 Text 只负责颜色，不改字号/行高，所以不会出现某个字单独偏移。
  return (
    <Text
      style={{
        fontSize,
        lineHeight,
        fontFamily,
        textAlign,
        color: mutedInactive,
        ...shadowStyle,
      }}
    >
      {segments.sung ? <Text style={{ color: activeColor }}>{segments.sung}</Text> : null}
      {segments.rest}
    </Text>
  )
}, (prev, next) => {
  return prev.wordLine === next.wordLine &&
    prev.size == next.size &&
    prev.lineHeight == next.lineHeight &&
    prev.textAlign == next.textAlign &&
    prev.activeColor == next.activeColor &&
    prev.inactiveColor == next.inactiveColor
})
