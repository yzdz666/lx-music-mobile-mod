/**
 * 暴力压力测试：真实样本《特别的人》全曲逐帧模拟（60fps）
 *
 * 目的：证明「逐字歌词 + 动画」在整个播放时间轴上都不会出问题，而不是只测几个时间点。
 * 每一帧（16ms 步进，覆盖整首歌）都验证 4 条不变量：
 *   1. 当前行文本 === 清洗后正文行文本（逐字稿没有串到别的句子上）
 *   2. sung + rest === 当前行原文（不丢字、不重复、不溢出）
 *   3. 当前字 index 单调不倒退（动画不会跳回/闪回）
 *   4. 制作名单 / 标题行在任何帧都不会被当作歌词渲染
 *
 * 运行：node test/lyric/stress.mjs
 */
import assert from 'node:assert'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const ROOT = path.resolve(new URL('..', import.meta.url).pathname, '..')

let src = fs.readFileSync(path.join(ROOT, 'src/utils/wordLyric.ts'), 'utf8')
let out = ts.transpileModule(src, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 },
}).outputText
out = out.replace(
  /import \{ isLyricPlaceholder \} from '@\/utils\/lrcTools';?/,
  'const isLyricPlaceholder = (text) => { const v = text.trim(); return v.length > 0 && v.length <= 4 && /^[/／]+$/.test(v) };',
)
const tmp = path.join(os.tmpdir(), `wordLyric.stress.${process.pid}.mjs`)
fs.writeFileSync(tmp, out)
const {
  buildAutoWordLyric, parseWordLyric, matchWordLine, buildWordUnits,
  filterWordLyric, splitWordLine, normalizeWordText,
} = await import(pathToFileURL(tmp).href)

const sanTmp = path.join(os.tmpdir(), `lyricSanitize.stress.${process.pid}.mjs`)
fs.writeFileSync(sanTmp, fs.readFileSync(path.join(ROOT, 'src/core/lyricSanitize.js'), 'utf8'))
const { sanitizeLyricText, parseLyricLine } = await import(pathToFileURL(sanTmp).href)

const raw = fs.readFileSync(path.join(ROOT, 'test/lyric/fixtures/tebie-deren.lrc'), 'utf8')
const TITLE = '特别的人', ARTIST = '方大同'

// --- 完整数据链路（与 App 内歌词一致）---
const clean = sanitizeLyricText(raw, { title: TITLE, artist: ARTIST, dedupe: true })
const displayLines = clean.split(/\r\n|\n|\r/)
  .map(parseLyricLine)
  .filter(l => l && l.text && l.times.length)
  .map(l => ({ time: l.times[0], text: l.text }))

// 模拟 1.22.41 的 bug：逐字稿在清洗「之前」就按原始歌词生成 → 含制作名单
const autoRaw = buildAutoWordLyric(raw)
// 修复：按清洗后的正文行时间求交集，再解析
const wordLines = parseWordLyric(filterWordLyric(autoRaw, displayLines.map(l => l.time)))

const CREDIT_WORDS = ['录制', '弦乐编曲', '弦乐总监', '弦乐录制', '鼓和钢琴', '电贝斯', '额外编程', '数字编辑']

const activeAt = (now) => {
  let cur = null
  for (const l of displayLines) { if (l.time <= now) cur = l; else break }
  return cur
}

const STEP = 16                                   // 60fps
const end = displayLines.length ? displayLines[displayLines.length - 1].time + 5000 : 0
let frames = 0, rendered = new Set(), maxIndex = -1, regress = 0, fallbackFrames = 0
let lastIndex = -1, lastLineTime = -1

for (let now = 0; now <= end; now += STEP) {
  frames++
  const line = activeAt(now)
  if (!line) continue
  rendered.add(line.time)

  // 不变量 4：制作名单 / 标题行不得出现
  for (const w of CREDIT_WORDS) assert.ok(!line.text.includes(w), `t=${now} 制作名单泄漏: ${line.text}`)
  assert.ok(!(line.text === TITLE || line.text === ARTIST || line.text === `${TITLE} - ${ARTIST}`),
    `t=${now} 标题行泄漏: ${line.text}`)

  const wl = matchWordLine(wordLines, line.time, line.text)
  if (!wl) { fallbackFrames++; continue }         // 匹配不上 → 整行渲染，不算错误
  // 不变量 1：逐字行不能是别的句子
  assert.strictEqual(
    normalizeWordText(wl.text), normalizeWordText(line.text),
    `t=${now} 逐字行串行: 期望「${line.text}」实得「${wl.text}」`,
  )

  const units = buildWordUnits(wl.words)
  const r = splitWordLine(units, now)
  // 不变量 2：两段拼接恒等于整行原文
  assert.strictEqual(r.sung + r.rest, wl.text, `t=${now} 丢字/重复`)
  // 不变量 3：同一行内当前字只前进不倒退（换行重置）
  if (line.time === lastLineTime && r.index < lastIndex) regress++
  lastIndex = r.index; lastLineTime = line.time
  if (r.index > maxIndex) maxIndex = r.index
}

assert.strictEqual(regress, 0, `出现 ${regress} 次当前字倒退（动画闪回）`)
assert.ok(frames > 10000, `帧数不足: ${frames}`)
assert.ok(rendered.size >= 40, `渲染行数过少: ${rendered.size}`)
assert.strictEqual(fallbackFrames, 0, `有 ${fallbackFrames} 帧逐字稿没配上正文行`)

console.log('暴力压力测试通过 ✓')
console.log(`  真实样本：《特别的人》 ${raw.split('\n').length} 行原始歌词`)
console.log(`  清洗后正文行：${displayLines.length} 句；逐字稿交集过滤后 ${wordLines.length} 行`)
console.log(`  逐帧模拟：60fps / 16ms 步进，共 ${frames} 帧（0 ~ ${end}ms，覆盖全曲 + 尾部 5s）`)
console.log(`  实际渲染过的行：${rendered.size} 句，逐字最大推进到 index=${maxIndex}`)
console.log(`  不变量：文本不串行 / sung+rest 恒等原文 / 当前字 0 次倒退 / 制作名单与标题行 0 次泄漏`)
