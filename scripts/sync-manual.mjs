// 把 docs/13-操作手册.md 同步为前端内嵌文档（《一分钟上手指南》）。
// 触发：npm run dev / build 前置（predev / prebuild），或手动 `npm run sync:manual`。
// 约定：整数版升级时更新 docs/13 后重新构建即同步进 UI。
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const src = resolve(root, 'docs/13-操作手册.md')
const out = resolve(root, 'apps/web/src/content/manual.md')

const text = readFileSync(src, 'utf8')
const banner = [
  '<!-- 本文件由 scripts/sync-manual.mjs 从 docs/13-操作手册.md 生成，请勿手改。 -->',
  '<!-- 修改流程：改 docs/13 → npm run sync:manual（或直接 build，prebuild 会自动执行）。 -->',
  '',
].join('\n')

mkdirSync(dirname(out), { recursive: true })
writeFileSync(out, banner + text, 'utf8')
console.log(`[manual] synced ${src} -> ${out} (${text.length} chars)`)
