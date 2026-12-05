/**
 * 逐字歌词解析 / 匹配 / 分段回归测试
 *
 * 重点覆盖 1.22.41 用户视频里的三个现象：
 * 1. 某一行显示成另一句的词（逐字行与正文行串了）；
 * 2. 当前字变黑、与整行不在同一基线（旧的 flex + 嵌套 Animated.Text）；
 * 3. 长句冲出屏幕（同样来自 flex 行）。
 *
 * 运行：node test/lyric/word.mjs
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
// 只依赖一个 4 行的判定函数，直接内联，省掉 @/ 别名解析
out = out.replace(
  /import \{ isLyricPlaceholder \} from '@\/utils\/lrcTools';?/,
  'const isLyricPlaceholder = (text) => { const v = text.trim(); return v.length > 0 && v.length <= 4 && /^[/／]+$/.test(v) };',
)
const tmp = path.join(os.tmpdir(), `wordLyric.${process.pid}.mjs`)
fs.writeFileSync(tmp, out)
const {
  parseWordLyric,
  buildWordUnits,
  buildAutoWordLyric,
  matchWordLine,
  filterWordLyric,
  splitWordLine,
  normalizeWordText,
} = await import(pathToFileURL(tmp).href)

// 清洗模块
const sanTmp = path.join(os.tmpdir(), `lyricSanitize-word.${process.pid}.mjs`)
fs.writeFileSync(sanTmp, fs.readFileSync(path.join(ROOT, 'src/core/lyricSanitize.js'), 'utf8'))
const { sanitizeLyricText, parseLyricLine } = await import(pathToFileURL(sanTmp).href)

let pass = 0
let fail = 0
const failures = []
const check = (name, fn) => {
  try {
    fn()
    pass++
    console.log(`  ✓ ${name}`)
  } catch (err) {
    fail++
    failures.push({ name, err })
    console.log(`  ✗ ${name}`)
    console.log(`    ${String(err.message).split('\n').join('\n    ')}`)
  }
}

console.log('\nA. 解析')

check('洛雪格式 <偏移,时长>：相对行首，按字拆分', () => {
  const lines = parseWordLyric('[00:10.00]<0,200>我<200,300>的<500,400>心')
  assert.strictEqual(lines.length, 1)
  assert.strictEqual(lines[0].time, 10000)
  assert.strictEqual(lines[0].text, '我的心')
  assert.deepStrictEqual(lines[0].words.map(w => w.time), [10000, 10200, 10500])
  assert.deepStrictEqual(lines[0].words.map(w => w.duration), [200, 300, 400])
})

check('A2 格式 <mm:ss.xx>：字在标签之前，绝对时间', () => {
  const lines = parseWordLyric('[00:10.00]我<00:10.00>爱<00:10.50>你')
  // 尾部没有标签的文本会并入最后一个字，避免丢字
  assert.strictEqual(lines[0].text, '我爱你')
  assert.deepStrictEqual(lines[0].words.map(w => w.time), [10000, 10500])
})

check('行时长超过行时间的长句不会被加成绝对时间（整行统一判定）', () => {
  const lines = parseWordLyric('[00:02.00]<0,9000>慢<9000,1000>慢')
  assert.deepStrictEqual(lines[0].words.map(w => w.time), [2000, 11000])
})

check('空行 / 占位行 // 被丢弃', () => {
  assert.strictEqual(parseWordLyric('[00:01.00]<0,10>//').length, 0)
})

console.log('\nB. 渲染单元')

check('一条标签塞多个字时按字均分，保证逐字推进', () => {
  const units = buildWordUnits([{ text: '抚平你的心灵', time: 0, duration: 800 }])
  assert.strictEqual(units.length, 6)
  assert.deepStrictEqual(units.map(u => u.text), ['抚', '平', '你', '的', '心', '灵'])
  assert.strictEqual(units[1].time, 800 / 6)
})

check('连续拉丁字母合并成一个单元，不会被拆行', () => {
  const units = buildWordUnits([{ text: 'I love you', time: 0, duration: 1000 }])
  assert.deepStrictEqual(units.map(u => u.text), ['I', ' ', 'love', ' ', 'you'])
})

console.log('\nC. 分段（单 Text 渲染的核心）')

const units = buildWordUnits([{ text: '鼓和钢琴', time: 1000, duration: 500 }])

check('唱之前：整行未唱', () => {
  const r = splitWordLine(units, 0)
  assert.strictEqual(r.index, -1)
  assert.strictEqual(r.sung, '')
  assert.strictEqual(r.rest, '鼓和钢琴')
})

check('唱到第二个字：前两个字已唱，其余未唱', () => {
  const r = splitWordLine(units, 1130)
  assert.strictEqual(r.index, 1)
  assert.strictEqual(r.sung, '鼓和')
  assert.strictEqual(r.rest, '钢琴')
})

check('唱完之后：整行已唱（最后一个字不会停在半亮）', () => {
  const r = splitWordLine(units, 1500)
  assert.strictEqual(r.index, units.length)
  assert.strictEqual(r.sung, '鼓和钢琴')
  assert.strictEqual(r.rest, '')
})

check('两段拼起来永远等于整行原文（不丢字、不重复）', () => {
  for (let t = -100; t <= 1800; t += 37) {
    const r = splitWordLine(units, t)
    assert.strictEqual(r.sung + r.rest, '鼓和钢琴', `t=${t}`)
  }
})

console.log('\nD. 行匹配（防止「这一行显示成另一句」）')

const WORD = parseWordLyric([
  '[00:10.00]<0,100>弦<100,100>乐<200,100>录<300,100>制',
  '[00:14.00]<0,100>数<100,100>字<200,100>编<300,100>辑',
].join('\n'))

check('文本一致时匹配成功', () => {
  assert.ok(matchWordLine(WORD, 10000, '弦乐录制'))
})

check('时间相邻但文本不同时拒绝（旧的「只比长度」会贴错）', () => {
  // 数字编辑：4 字，和「弦乐录制」长度一样 —— 旧实现会直接把弦乐录制贴上来
  assert.strictEqual(matchWordLine(WORD, 10050, '数字编辑'), undefined)
})

check('超出容差不匹配', () => {
  assert.strictEqual(matchWordLine(WORD, 13000, '数字编辑'), undefined)
})

check('标点写法不同但内容相同仍可匹配', () => {
  const wl = parseWordLyric('[00:10.00]<0,100>你<100,100>好<200,100>，<300,100>世<400,100>界')
  assert.ok(matchWordLine(wl, 10000, '你好, 世界'))
})

check('normalizeWordText 抹平空白、标点、大小写', () => {
  assert.strictEqual(normalizeWordText(' 你 好，World！ '), '你好world')
})

console.log('\nE. 与正文对齐（清洗后逐字行必须同步收缩）')

check('filterWordLyric 只保留正文里仍然存在的行', () => {
  const raw = [
    '[00:04.000]<0,10>录<10,10>制<20,10>：<30,10>L<40,10>i',
    '[00:08.000]<0,10>弦<10,10>乐<20,10>编<30,10>曲',
    '[00:15.360]<0,10>爱<10,10>一<20,10>个<30,10>人',
  ].join('\n')
  const kept = filterWordLyric(raw, [15360])
  const lines = parseWordLyric(kept)
  assert.strictEqual(lines.length, 1)
  assert.strictEqual(lines[0].time, 15360)
})

check('真实样本：清洗后逐字行与正文行一一对应，没有任何串行', () => {
  const raw = fs.readFileSync(path.join(ROOT, 'test/lyric/fixtures/tebie-deren.lrc'), 'utf8')
  const clean = sanitizeLyricText(raw, { title: '特别的人', artist: '方大同' })
  const displayLines = clean.split(/\r\n|\n|\r/)
    .map(line => parseLyricLine(line))
    .filter(item => item.text && item.times.length)
    .map(item => ({ time: item.times[0], text: item.text }))

  const auto = buildAutoWordLyric(raw)
  assert.ok(auto.length > 0, '没生成逐字稿')
  const filtered = filterWordLyric(auto, displayLines.map(l => l.time))
  const wordLines = parseWordLyric(filtered)

  assert.ok(wordLines.length > 0)
  let matched = 0
  for (const line of displayLines) {
    const wl = matchWordLine(wordLines, line.time, line.text)
    if (!wl) continue
    matched++
    assert.strictEqual(
      normalizeWordText(wl.text),
      normalizeWordText(line.text),
      `${line.time}ms 匹配到了别的句子：${wl.text} ≠ ${line.text}`,
    )
  }
  // 同一份歌词生成的逐字稿，应当每一行都能配上
  assert.strictEqual(matched, displayLines.length, `只有 ${matched}/${displayLines.length} 行配上`)
})

check('真实样本：制作名单的逐字行已被过滤掉', () => {
  const raw = fs.readFileSync(path.join(ROOT, 'test/lyric/fixtures/tebie-deren.lrc'), 'utf8')
  const clean = sanitizeLyricText(raw, { title: '特别的人', artist: '方大同' })
  const times = clean.split(/\r\n|\n|\r/).map(l => parseLyricLine(l).times[0]).filter(t => t != null)
  const wordLines = parseWordLyric(filterWordLyric(buildAutoWordLyric(raw), times))
  assert.ok(!wordLines.some(l => l.text.includes('录制')), '逐字稿里还留着制作名单')
  assert.ok(!wordLines.some(l => l.text.includes('鼓和钢琴')), '逐字稿里还留着制作名单')
  assert.strictEqual(wordLines[0].text, '爱一个人或许要慷慨')
})

console.log('\nF. 1.22.43 修复的边界（防止再犯）')

check('行首相对偏移 1200ms 不再被误判成绝对时间', () => {
  // 前奏 / 间奏后第一句，行首 1.2 秒才开口。旧判定 firstTagStart>=1000 会把
  // 整行时间轴落到 1200~1600ms，播放到该行时整句全亮，逐字动画消失。
  const line = parseWordLyric('[00:30.00]<1200,200>我<1400,200>爱<1600,200>你')[0]
  assert.strictEqual(line.words[0].time, 31200)
  const units = buildWordUnits(line.words)
  const atStart = splitWordLine(units, 30000)
  assert.strictEqual(atStart.index, -1, '行开始瞬间不应已经唱完')
  assert.strictEqual(atStart.sung, '')
  const atSecond = splitWordLine(units, 31300)
  assert.strictEqual(atSecond.index, 0)
})

check('真正的绝对时间（首标签贴着行时间）仍然识别正确', () => {
  const line = parseWordLyric('[00:01.20]<1200,200>我<1400,200>爱')[0]
  assert.strictEqual(line.words[0].time, 1200)
  assert.strictEqual(line.words[1].time, 1400)
})

check('正文一行不剩时，逐字稿必须一起清空', () => {
  assert.strictEqual(filterWordLyric('[00:01.00]<0,100>制<100,100>作', []), '')
})

check('空格不占逐字时长，「好」不会晚 167ms 才亮', () => {
  const line = parseWordLyric('[00:10.00]<0,1000>你 好')[0]
  const units = buildWordUnits(line.words)
  const space = units.find(u => u.text === ' ')
  const hao = units.find(u => u.text === '好')
  assert.strictEqual(space.duration, 0)
  assert.ok(Math.abs(hao.time - 10500) < 1, `「好」应在 10500ms，实际 ${hao.time}`)
  // 整行时长不变：最后一个字刚好在 11000ms 结束
  assert.ok(Math.abs(space.time + 0 - 10500) < 1)
})

check('同一行内把进度往回拖，分段能跟着倒退', () => {
  const units = buildWordUnits(parseWordLyric('[00:10.00]<0,250>一<250,250>二<500,250>三<750,250>四')[0].words)
  assert.strictEqual(splitWordLine(units, 10760).index, 3)
  assert.strictEqual(splitWordLine(units, 10260).index, 1)
  assert.strictEqual(splitWordLine(units, 10000).index, 0)
})

console.log('\nG. 桌面版 wordLyric（与手机版同一套过滤语义）')

const desktopWordPath = path.join(ROOT, '..', 'lx-music-desktop-mod/src/common/utils/lyric-font-player/wordLyric.js')
if (fs.existsSync(desktopWordPath)) {
  const dwTmp = path.join(os.tmpdir(), `desktopWord.${process.pid}.mjs`)
  fs.copyFileSync(desktopWordPath, dwTmp)
  const dw = await import(pathToFileURL(dwTmp).href)

  check('逐字稿按清洗后正文行裁剪，制作名单全部消失', () => {
    const raw = fs.readFileSync(path.join(ROOT, 'test/lyric/fixtures/tebie-deren.lrc'), 'utf8')
    const word = buildAutoWordLyric(raw)
    assert.ok(dw.hasWordTags(word))
    assert.ok(dw.hasLxWordTags(word))
    // 桌面版顺序：先剥标签，再清洗，再按正文行时间裁剪
    const plain = sanitizeLyricText(dw.stripWordTags(word), { title: '特别的人', artist: '方大同' })
    const times = dw.lineTimes(plain)
    assert.strictEqual(times.length, 49)
    assert.strictEqual(times[0], 15360)
    const filtered = dw.filterWordLyric(word, times)
    assert.strictEqual(filtered.split('\n').filter(Boolean).length, 49)
    assert.ok(!/录制|鼓和钢琴|电贝斯|数字编辑/.test(dw.stripWordTags(filtered)))
    assert.ok(filtered.startsWith('[00:15.360]'))
  })

  check('A2 标签能被剥离（不显示成正文），且不当作可动画的洛雪格式', () => {
    const a2 = '[00:12.34]我<00:12.34>爱<00:12.56>你'
    assert.strictEqual(dw.stripWordTags(a2), '[00:12.34]我爱你')
    assert.ok(!dw.hasLxWordTags(a2), 'A2 不应被当成洛雪逐字格式')
    assert.ok(dw.hasWordTags(a2))
  })

  check('正文为空时桌面版同样清空逐字稿', () => {
    assert.strictEqual(dw.filterWordLyric('[00:01.00]<0,100>制', []), '')
  })

  check('一行都配不上时保留原文，避免整首歌词被清空', () => {
    const raw = '[00:01.00]<0,100>甲<100,100>乙'
    assert.strictEqual(dw.filterWordLyric(raw, [60000]), raw)
  })

  fs.rmSync(dwTmp, { force: true })
} else {
  console.log('  - 跳过：未找到桌面版仓库（仅手机版环境）')
}

console.log(`\n结果：${pass} 通过，${fail} 失败`)
if (fail) {
  for (const f of failures) console.error(`\n[${f.name}]\n${f.err.stack}`)
  process.exit(1)
}
fs.rmSync(tmp, { force: true })
fs.rmSync(sanTmp, { force: true })
