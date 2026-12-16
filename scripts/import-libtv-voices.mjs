//音色目录导入（方案 B：按需拉取 + 本地缓存，仅中文音色）
//数据来源：DX OS 角色素材目录中的 voice 条目（category 含「中文」共 64 条：普通话 58 + 粤语 6）
//仅搬「元数据 + sha256/size」进 resources/online-catalog.json，**不随包分发 mp3**；
//播放时由 sidecar 首次按需向官方分发端点拉取并校验 sha256 → data_dir/voice-cache/<sha>.mp3。
//原有 15 条 Edge 离线样音（edge-voice-*）不受影响，由 scripts/build-voice-catalog.mjs 维护。
//用法：node scripts/import-libtv-voices.mjs [--source <catalog.json>] [--inject out.json]
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const OUT = path.resolve(fileURLToPath(new URL('../resources/online-catalog.json', import.meta.url)))
const REMOTE = 'https://api.dx-os.com/v1/character-assets/catalog?include=voice'
const LOCAL_FALLBACK = 'D:/DXOS-Portable-0.6.8-win-x64/data/resources/character-assets/catalog.json'
const ID_PREFIX = 'libtv-voice-'

const argOf = (name) => {
  const i = process.argv.indexOf(name)
  return i >= 0 && process.argv[i + 1] ? path.resolve(process.argv[i + 1]) : ''
}

async function loadSource() {
  const given = argOf('--source')
  if (given && fs.existsSync(given)) {
    console.log(`source: ${given}（本地文件）`)
    return JSON.parse(fs.readFileSync(given, 'utf-8'))
  }
  try {
    const r = await fetch(REMOTE, { headers: { Accept: 'application/json' } })
    if (!r.ok) throw new Error(`HTTP ${r.status}`)
    const j = await r.json()
    console.log(`source: ${REMOTE}（在线目录，${(j.assets || []).length} 条）`)
    return j
  } catch (err) {
    if (fs.existsSync(LOCAL_FALLBACK)) {
      console.warn(`在线目录不可用（${err.message}），回退本地 ${LOCAL_FALLBACK}`)
      return JSON.parse(fs.readFileSync(LOCAL_FALLBACK, 'utf-8'))
    }
    throw err
  }
}

const GENDER_ZH = { Male: '男声', Female: '女声', Character: '角色音色' }
const AGE_ZH = { Child: '儿童', Youth: '青年', Adult: '成年', Elder: '老年', 'N/A': '不限年龄' }

const src = await loadSource()
const all = Array.isArray(src.assets) ? src.assets : []
const zh = all.filter(a => a && a.kind === 'voice' && String(a.category || '').includes('中文') && a.voice?.voiceId)

const entries = zh.map(a => {
  const v = a.voice
  const g = GENDER_ZH[v.gender] || v.gender || ''
  const age = AGE_ZH[v.ageGroup] || v.ageGroup || ''
  const title = String(a.title || '').trim()
  const demoText = `你好，我是${title}，这是一段试听。`
  return {
    id: a.id,
    kind: 'voice',
    slug: v.voiceId,
    title,
    category: a.category,
    tags: [g, age].filter(Boolean),
    prompt: `${String(a.prompt || `音色 ID：${v.voiceId}\n语言：${a.category}`).trim()}\n演示文本：${demoText}`,
    adult: !!a.adult,
    // 方案 B：音频不随包分发，首次播放由 sidecar 拉取到本地缓存
    demoUrl: `/online-assets/${a.id}/sample`,
    demoText,
    voice: { voiceId: v.voiceId, language: a.category, gender: v.gender, ageGroup: v.ageGroup },
    // 声源与授权信息原样保留，不伪造为自有素材
    license: a.license,
    licenseUrl: a.licenseUrl,
    sourceUrl: a.sourceUrl,
    sample: { sha256: a.original.sha256, size: a.original.size, mime: a.original.mime },
  }
})

// 幂等重放：只替换 libtv-voice-* 条目，其余（含 15 条 edge-voice-*）原样保留
const cat = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, 'utf-8')) : {}
const kept = (cat.assets || []).filter(a => !String(a.id || '').startsWith(ID_PREFIX))
const hasEdge = kept.some(a => a.kind === 'voice' && String(a.id || '').startsWith('edge-voice-'))
cat.format = cat.format || 'dx-character-assets/v1'
cat.assets = [...kept, ...entries]
cat.total = cat.assets.length
cat.generatedAt = Date.now()
cat.voiceOnDemand = {
  count: entries.length,
  provider: 'https://api.dx-os.com/v1/character-assets',
  note: '按需拉取 + 本地缓存（不随安装包分发音频）；授权信息见各条目 license',
}
fs.writeFileSync(OUT, JSON.stringify(cat, null, 0), 'utf-8')

const arg = process.argv.indexOf('--inject')
if (arg >= 0 && process.argv[arg + 1]) {
  fs.writeFileSync(path.resolve(process.argv[arg + 1]), JSON.stringify(cat, null, 2), 'utf-8')
  console.log(`inject written: ${process.argv[arg + 1]}`)
}
const byCat = entries.reduce((m, e) => ((m[e.category] = (m[e.category] || 0) + 1), m), {})
console.log(`libtv 中文音色: ${entries.length} 条写入（${JSON.stringify(byCat)}）`)
console.log(`目录合计 ${cat.total} 条；现有离线 Edge 音色 ${hasEdge ? '保留' : '缺失!需先运行 build-voice-catalog.mjs'}`)
