//音色目录构建（voice kind）—— 数据来源：Microsoft Edge TTS 在线音色（免费、无密钥）
//拆解规范见 docs/音色资产库-实现拆解.md：
//仅收录可长期引用的公开 voiceId 元数据，kind='voice'，voice{voiceId,language,gender,ageGroup}；
//thumbnail = original（音色无缩略图，试听音频由服务端按需合成 files/<sha256> 一份）；
//合成音频版权说明：Edge TTS 为公开演示接口，试听样本仅作本地试听，请遵守微软服务条款。
//用法：node scripts/build-voice-catalog.mjs [--inject out.json]
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const OUT = path.resolve(fileURLToPath(new URL('../resources/online-catalog.json', import.meta.url)))

const LIC = '微软 Edge 在线语音演示接口（免费试听），音色与样本仅限本地试听'
const LIC_URL = 'https://github.com/rany2/edge-tts'

// 中文音色（Edge TTS 稳定 voiceId）：name / voiceId / gender / ageGroup
const VOICES = [
  ['晓晓（女声·普通话）', 'zh-CN-XiaoxiaoNeural', 'Female', 'Adult'],
  ['晓伊（女声·活泼）', 'zh-CN-XiaoyiNeural', 'Female', 'Adult'],
  ['云健（男声·沉稳）', 'zh-CN-YunjianNeural', 'Male', 'Adult'],
  ['云希（男声·阳光）', 'zh-CN-YunxiNeural', 'Male', 'Adult'],
  ['云夏（男声·少年）', 'zh-CN-YunxiaNeural', 'Male', 'Youth'],
  ['云扬（男声·播报）', 'zh-CN-YunyangNeural', 'Male', 'Adult'],
  ['晓辰（女声·温情）', 'zh-CN-XiaochenNeural', 'Female', 'Adult'],
  ['晓涵（女声·温柔）', 'zh-CN-XiaohanNeural', 'Female', 'Adult'],
  ['晓墨（女声·知性）', 'zh-CN-XiaomoNeural', 'Female', 'Adult'],
  ['晓秋（女声·成熟）', 'zh-CN-XiaoqiuNeural', 'Female', 'Adult'],
  ['晓睿（女声·磁性）', 'zh-CN-XiaoruiNeural', 'Female', 'Adult'],
  ['晓双（女声·童趣）', 'zh-CN-XiaoshuangNeural', 'Female', 'Youth'],
  ['晓萱（女声·清新）', 'zh-CN-XiaoxuanNeural', 'Female', 'Adult'],
  ['晓颜（女声·柔美）', 'zh-CN-XiaoyanNeural', 'Female', 'Adult'],
  ['晓悠（女声·轻快）', 'zh-CN-XiaoyouNeural', 'Female', 'Adult'],
  ['晓甄（女声·亲和）', 'zh-CN-XiaozhenNeural', 'Female', 'Adult'],
  ['云枫（男声·粤语）', 'zh-HK-WanLungNeural', 'Male', 'Adult'],
  ['粤语晓曼（女声·粤语）', 'zh-HK-HiuMaanNeural', 'Female', 'Adult'],
  ['湾湾晓臻（女声·台普）', 'zh-TW-HsiaoChenNeural', 'Female', 'Adult'],
  ['湾湾云哲（男声·台普）', 'zh-TW-YunJheNeural', 'Male', 'Adult'],
  ['晓臻（女声·东北）', 'zh-CN-liaoning-XiaobeiNeural', 'Female', 'Adult'],
  ['陕西晓妮（女声·陕普）', 'zh-CN-shaanxi-XiaoniNeural', 'Female', 'Adult'],
]

const DEMO_TEXT = '你好，我是音色演示样本，欢迎在画布中使用这个声音进行创作。'

const voices = VOICES.map(([name, voiceId, gender, ageGroup], i) => {
  const lang = voiceId.startsWith('zh-CN-') && !voiceId.startsWith('zh-CN-liaoning') && !voiceId.startsWith('zh-CN-shaanxi')
    ? '中文(普通话)' : voiceId.startsWith('zh-CN-liaoning') ? '中文(东北话)' : voiceId.startsWith('zh-CN-shaanxi') ? '中文(陕西话)'
    : voiceId.startsWith('zh-HK') ? '中文(粤语)' : '中文(台湾)'
  const g = gender === 'Male' ? '男声' : gender === 'Female' ? '女声' : '角色音色'
  const age = ageGroup === 'Youth' ? '青年' : ageGroup === 'Adult' ? '成年' : '不限年龄'
  return {
    id: `edge-voice-${voiceId}`,
    kind: 'voice',
    slug: voiceId,
    title: name,
    category: lang,
    tags: [g, age],
    prompt: `音色 ID：${voiceId}\n语言：${lang}\n演示文本：${DEMO_TEXT}`,
    adult: false,
    // 试听样本：服务端按需合成（Edge TTS 在线接口），files/<sha256> 只存一份
    demoUrl: `/api/online-assets/${voiceId}/preview`,
    demoText: DEMO_TEXT,
    voice: { voiceId, language: lang, gender, ageGroup },
    license: LIC,
    licenseUrl: LIC_URL,
    sourceUrl: 'https://github.com/rany2/edge-tts',
  }
})

// 合并进已有目录（保留角色/服装/姿势），voice 覆盖重放
const cat = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, 'utf-8')) : {}
const existing = (cat.assets || []).filter(a => a.kind !== 'voice')
cat.format = 'dx-character-assets/v1'
cat.assets = [...existing, ...voices]
cat.total = cat.assets.length
cat.generatedAt = Date.now()
fs.writeFileSync(OUT, JSON.stringify(cat, null, 0), 'utf-8')

const arg = process.argv.indexOf('--inject')
if (arg >= 0 && process.argv[arg + 1]) {
  fs.writeFileSync(path.resolve(process.argv[arg + 1]), JSON.stringify(cat, null, 2), 'utf-8')
  console.log(`inject written: ${process.argv[arg + 1]}`)
}
console.log(`voice catalog: ${voices.length} 条写入 ${OUT}（合计 ${cat.total} 条）`)
