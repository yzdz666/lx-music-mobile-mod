/**
 * 歌词数据清洗（在交给 lrc-file-parser 之前执行）
 *
 * 解决三类「看起来像渲染坏了、其实是数据脏」的问题：
 *
 * 1. 制作名单被当成歌词逐句播放
 *    QQ / 网易云等平台返回的 LRC 会把制作信息也打上时间戳，且时间戳是递增的：
 *      [00:00.00]作词 : 方大同
 *      [00:04.00]录制：Lightroom Studio
 *      [00:08.00]弦乐编曲：The Benjamin Wright "String" Orchestra
 *      [00:10.00]弦乐录制：Ritesonian Studio (工程师Reggie Dozie)
 *      [00:11.00]鼓和钢琴：Soulboy
 *    解析器无法区分「这是制作名单」和「这是歌词」，于是前 15 秒就在滚字幕。
 *
 *    1.22.41 及以前靠「角色名白名单」识别，漏一个词就整段漏出来
 *    （录制 / 弦乐编曲 / 弦乐总监 / 弦乐录制 / 鼓和钢琴 / 电贝斯 / 额外编程 / 数字编辑
 *    这 8 行全都不在白名单里，用户截图里滚的正是这 8 行）。
 *
 *    现在改成**结构识别**：只要形如「短字段名：短内容」且内容没有句末标点，
 *    并且连续出现 3 行以上，就判定为制作名单整段删除。白名单只作为
 *    「单行也能删」的补充信号。
 *
 * 2. 歌曲标题行
 *    [00:00.00]特别的人 - 方大同
 *    这是音源把标题当第一句歌词塞进来了，不是歌词，按歌曲名/歌手精确匹配删除。
 *
 * 3. 同一句歌词重复出现两次
 *    音源有时把正文与译文拼进同一份 LRC，或把逐字稿再整行追加一遍，
 *    两行文本一字不差、时间戳只差几十到几百毫秒：
 *      [00:09.00]小时候相信一艘纸船就能到彼岸
 *      [00:09.35]小时候相信一艘纸船就能到彼岸
 *    解析器看成两条独立歌词，界面就是「红色当前句 + 紧跟一条一模一样的黑字」。
 *    这里按「规范化文本相同且时间差在窗口内」合并，窗口外的重复句
 *    （副歌隔 30 秒再唱一遍）保持原样。
 */

/**
 * 制作名单里常见的字段名（精确匹配，冒号前的部分；含繁体与日文汉字写法）
 *
 * 只是补充信号：结构识别已经能覆盖「连续成段」的名单，
 * 这里负责「只有一行制作信息」的歌曲。
 */
const META_KEYS = new Set([
  '作词', '作曲', '词', '曲', '词曲', '编曲', '制作', '制作人', '监制', '出品', '出品人',
  '发行', '发行公司', '录音', '录音师', '录音棚', '录音室', '录制', '混音', '混音师', '母带',
  '母带工程师', '吉他', '贝斯', '电贝斯', '鼓', '钢琴', '键盘', '弦乐', '和声', '和声编写',
  '配唱', '配唱制作人', '人声', '人声编辑', '人声监制', '人声录音', '钢琴演奏',
  '小提琴', '大提琴', '长笛', '萨克斯', '二胡', '古筝', '琵琶', '笛子', '箫',
  '策划', '统筹', '企划', '营销', '推广', '宣传', '设计', '插画', '摄影', '导演',
  '特别鸣谢', '鸣谢', '版权', '版权所有', '专辑', '歌手', '演唱', '原唱', '制作统筹',
  '音乐总监', '艺术总监', '监唱', '配音', '后期', '混音助理', '录音助理', '助理',
  '器乐', '演奏', '合音', '伴唱', '编程', '编写', '编辑', '总监', 'OP', 'SP', 'ISRC', 'MV',
  // 繁体 / 日文写法
  '作詞', '編曲', '製作', '製作人', '監製', '出品人', '發行', '發行公司', '錄音',
  '錄音師', '錄音棚', '錄音室', '錄製', '混音', '混音師', '母帶', '母帶工程師', '貝斯',
  '電貝斯', '鍵盤', '弦樂', '和聲', '和聲編寫', '配唱製作人', '人聲', '人聲編輯',
  '人聲監製', '人聲錄音', '鋼琴', '鋼琴演奏', '長笛', '薩克斯', '古箏', '簫', '策劃',
  '統籌', '企劃', '營銷', '推廣', '宣傳', '設計', '插畫', '攝影', '導演', '特別鳴謝',
  '鳴謝', '版權', '版權所有', '專輯', '歌手', '演唱', '原唱', '製作統籌', '音樂總監',
  '藝術總監', '監唱', '配音', '後期', '混音助理', '錄音助理', '助理', '器樂',
  '演奏', '合音', '伴唱', '編程', '編寫', '編輯', '總監',
])

/**
 * 后缀白名单：应付「同期录音师」「弦乐编曲」「额外编程」这类带前缀的写法。
 * 只认这几个足够长的词，短词（如「曲」）走精确匹配，避免误伤歌词。
 */
const META_SUFFIX = [
  '录音师', '录音棚', '录音室', '混音师', '母带师', '工程师', '制作人', '录音', '录制',
  '编曲', '编程', '编辑', '总监', '监制', '制作', '演奏', '编写', '统筹', '企划',
  '策划', '设计', '摄影', '导演', '鸣谢', '助理', '推广', '宣传', '出品', '发行',
  '混音', '母带', '和声', '配唱', '弦乐', '贝斯', '吉他', '钢琴',
  '錄音師', '錄音棚', '錄音室', '混音師', '母帶師', '工程師', '製作人', '錄音', '錄製',
  '編曲', '編程', '編輯', '總監', '監製', '製作', '演奏', '編寫', '統籌', '企劃',
  '策劃', '設計', '攝影', '導演', '鳴謝', '助理', '推廣', '宣傳', '出品', '發行',
  '混音', '母帶', '和聲', '配唱', '弦樂', '貝斯', '吉他', '鋼琴',
]

/** 行首连续的 [mm:ss.xx] 标签 */
const TIME_TAG_HEAD = /^\s*\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/
/** LRC 的 ID 标签行：[ti:xxx] [ar:xxx] [offset:0] */
const ID_TAG_LINE = /^\[[a-zA-Z#]+:/
/** 只在这个时间点之前识别「单行」制作名单；之后的「曲：」一律当歌词 */
const META_SCAN_MS = 90_000
/** 结构识别的扫描范围：制作名单几乎都在开头，扫全曲会误伤中段的对白式歌词 */
const CREDIT_SCAN_MS = 120_000
/** 结构识别认为「连续几行」才算制作名单 */
const CREDIT_RUN_MIN = 3

const toMs = (min, sec, frac) => {
  const m = parseInt(min, 10)
  const s = parseInt(sec, 10)
  // 与 lrc-file-parser 的 formatTimeLabel 保持一致：小数位右补到 3 位
  const f = frac ? parseInt(String(frac).padEnd(3, '0').slice(0, 3), 10) : 0
  return m * 60_000 + s * 1000 + f
}

/**
 * 拆出一行的全部时间标签与正文
 * @param {string} line
 * @returns {{ times: number[], text: string }}
 */
export const parseLyricLine = (line) => {
  const times = []
  let rest = line
  for (;;) {
    const m = TIME_TAG_HEAD.exec(rest)
    if (!m) break
    times.push(toMs(m[1], m[2], m[3]))
    rest = rest.slice(m[0].length)
  }
  return { times, text: rest.trim() }
}

/**
 * 判断一行正文是否是制作名单（白名单信号）
 * @param {string} text 已经去掉时间标签的正文
 */
export const isMetadataLine = (text) => {
  if (!text) return false
  const m = /^([\u4e00-\u9fa5A-Za-z][\u4e00-\u9fa5A-Za-z0-9·\s]{0,11})[：:]\s*(.{1,60})$/.exec(text)
  if (!m) return false
  const key = m[1].replace(/\s+/g, '')
  const value = m[2].trim()
  if (!value) return false
  // 带句末标点的更像歌词（「他说：我不知道。」），制作名单不会这么写
  if (/[。！？!?]/.test(value)) return false
  if (META_KEYS.has(key)) return true
  return META_SUFFIX.some(suffix => key.endsWith(suffix) && key.length <= suffix.length + 6)
}

/**
 * 结构判定：「短字段名：短内容」的形态
 *
 * 不看具体是哪一种角色 —— 这正是 1.22.41 的漏洞所在（白名单永远漏）。
 * 只要求：
 * - 冒号前 1~16 个字符，且不含标点；
 * - 冒号后 1~90 个字符，且没有句末标点；
 * - 整行不是「http://」这类含协议头的文本。
 */
export const creditKeyOf = (text) => {
  const first = text.indexOf('：') >= 0 ? text.indexOf('：') : text.indexOf(':')
  return first > 0 ? text.slice(0, first).replace(/\s+/g, '') : ''
}

export const isCreditShaped = (text) => {
  if (!text) return false
  // 冒号只能出现一次，「他说：我不知道：真的」这种更像歌词
  const first = text.indexOf('：') >= 0 ? text.indexOf('：') : text.indexOf(':')
  if (first <= 0) return false
  const colon = text[first]
  if (text.indexOf(colon, first + 1) >= 0) return false
  const key = text.slice(0, first).trim()
  const value = text.slice(first + 1).trim()
  if (!key || !value) return false
  if (key.length > 16 || value.length > 90) return false
  if (/[，。！？、,.!?…—]/.test(key)) return false
  if (/[。！？!?]/.test(value)) return false
  if (!/[\u4e00-\u9fa5A-Za-z]/.test(key)) return false
  if (/^(https?|ftp)$/i.test(key)) return false
  return true
}

/**
 * 找出「连续成段」的制作名单行号
 *
 * 只合并**相邻**的 credit 行（空行不算断档）：制作名单在 LRC 里几乎总是连着的，
 * 一旦中间隔了一句正常歌词就结束。要求至少 CREDIT_RUN_MIN 行，
 * 避免把「他说：我不知道」这种单句对白误判成名单。
 *
 * @param {string[]} lines
 * @returns {Set<number>} 需要删除的行号
 */
export const findCreditRuns = (lines) => {
  const drop = new Set()
  let run = []
  const flush = () => {
    if (run.length >= CREDIT_RUN_MIN) {
      /**
       * 制作名单的字段名是各不相同的（作词 / 作曲 / 录制 / 弦乐编曲…），
       * 而「他说：…」这种重复对白字段名都一样。要求至少 6 成字段名不重复，
       * 避免把连续三句同主语的对白当成制作名单删掉。
       */
      const keys = new Set(run.map(index => creditKeyOf(parseLyricLine(lines[index]).text)))
      if (keys.size >= Math.ceil(run.length * 0.6)) {
        for (const index of run) drop.add(index)
      }
    }
    run = []
  }
  for (let i = 0; i < lines.length; i++) {
    const { text, times } = parseLyricLine(lines[i])
    if (!text || !times.length) continue // 空行/标签行不打断
    if (Math.min(...times) > CREDIT_SCAN_MS) {
      flush()
      break
    }
    if (isCreditShaped(text)) {
      run.push(i)
    } else {
      flush()
    }
  }
  flush()
  return drop
}

/**
 * 歌曲标题行（「特别的人 - 方大同」）
 *
 * 音源常把标题、歌手当成第一句歌词打上时间戳。只在开头 10 秒内、
 * 且与歌曲名/歌手完全一致时删除，避免误删歌词里出现的歌名。
 */
export const isTitleLine = (text, meta) => {
  if (!text || !meta) return false
  const norm = (s) => String(s).toLowerCase()
    .replace(/[\s\-—_·・,，.。()（）[\]【】《》<>「」『』/\\]/g, '')
  const t = norm(text)
  if (!t) return false
  const name = norm(meta.title || '')
  const artist = norm(meta.artist || '')
  if (name && t === name) return true
  if (artist && t === artist) return true
  if (name && artist) {
    if (t === name + artist || t === artist + name) return true
  }
  return false
}

/**
 * 删除制作名单与标题行
 *
 * 1. 结构识别：开头 2 分钟内连续 3 行以上的「字段名：内容」整段删除；
 * 2. 白名单：开头 90 秒内的单行制作信息；
 * 3. 标题行：开头 10 秒内与歌曲名/歌手一致的整行。
 *
 * [ti:] / [ar:] / [offset:] 这类元信息标签解析器还要用，原样保留。
 *
 * @param {string[]} lines
 * @param {{ title?: string, artist?: string }} [meta]
 */
export const stripLeadingMetadata = (lines, meta) => {
  const drop = new Set()
  for (const i of findCreditRuns(lines)) drop.add(i)

  const limit = Math.min(lines.length, 260)
  for (let i = 0; i < limit; i++) {
    const { times, text } = parseLyricLine(lines[i])
    if (!text) continue
    if (ID_TAG_LINE.test(text)) continue
    if (!times.length) continue
    const time = Math.min(...times)
    if (time > META_SCAN_MS) continue
    if (isMetadataLine(text)) {
      drop.add(i)
      continue
    }
    if (time <= 10_000 && isTitleLine(text, meta)) drop.add(i)
  }
  if (!drop.size) return lines
  return lines.filter((_, i) => !drop.has(i))
}

/**
 * 规范化用于比较的文本：去掉空白、标点与大小写差异
 *
 * 只用于「判断两行是不是同一句」，不参与展示。
 */
export const normalizeLyricText = (text) => text
  .replace(/[\s\u3000]/g, '')
  .replace(/[，。！？、,.!?~～…—－·"'“”‘’()（）\u005B\u005D【】《》<>「」『』]/g, '')
  .toLowerCase()

/**
 * 合并时间相邻的重复行
 *
 * @param {string[]} lines
 * @param {number} windowMs 只看这个时间窗内的重复；窗口外的重复句保留
 */
export const dedupeAdjacentLines = (lines, windowMs = 2000) => {
  const out = []
  let last = null
  for (const line of lines) {
    const { times, text } = parseLyricLine(line)
    if (!text || !times.length) {
      out.push(line)
      continue
    }
    const key = normalizeLyricText(text)
    const time = times[0]
    if (last && key && key === last.key && Math.abs(time - last.time) <= windowMs) {
      // 丢弃后一条；若它带多个时间标签，说明是副歌复用行，保留第一个时间点即可
      continue
    }
    out.push(line)
    last = { key, time }
  }
  return out
}

/**
 * 清洗整份歌词文本
 * @param {string} raw
 * @param {{ stripMeta?: boolean, dedupe?: boolean, windowMs?: number, title?: string, artist?: string }} [options]
 */
export const sanitizeLyricText = (raw, options = {}) => {
  if (!raw) return raw ?? ''
  const { stripMeta = true, dedupe = true, windowMs = 2000, title, artist } = options
  let lines = String(raw).split(/\r\n|\n|\r/)
  if (stripMeta) lines = stripLeadingMetadata(lines, title || artist ? { title, artist } : undefined)
  if (dedupe) lines = dedupeAdjacentLines(lines, windowMs)
  return lines.join('\n')
}

/**
 * 返回清洗前后的统计，供测试与日志使用
 * @param {string} raw
 * @param {{ title?: string, artist?: string }} [meta]
 */
export const inspectLyricText = (raw, meta) => {
  if (!raw) return { before: 0, after: 0, removedMeta: 0, removedDup: 0 }
  const lines = String(raw).split(/\r\n|\n|\r/)
  const noMeta = stripLeadingMetadata(lines, meta)
  const final = dedupeAdjacentLines(noMeta)
  return {
    before: lines.length,
    after: final.length,
    removedMeta: lines.length - noMeta.length,
    removedDup: noMeta.length - final.length,
  }
}
