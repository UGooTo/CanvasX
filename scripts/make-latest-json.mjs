// 生成 latest.json（Tauri updater 的 GitHub Release 索引）
// 用法：node scripts/make-latest-json.mjs <version> [--notes "更新说明"]
// 输入：release/CanvasX_<ver>_x64-setup.exe 与其 .sig（tauri build 带签名产出）
// 输出：release/latest.json（上传到 GitHub Release 资产，endpoint 指向 /releases/latest/download/latest.json）
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
const ver = process.argv[2]
if (!ver) { console.error('用法: node scripts/make-latest-json.mjs <version>'); process.exit(1) }
const ni = process.argv.indexOf('--notes')
const notes = ni >= 0 && process.argv[ni + 1] ? process.argv[ni + 1] : `CanvasX ${ver}`

const rel = path.join(ROOT, 'release')
const targets = [
  path.join(ROOT, 'apps/desktop/src-tauri/target/release/bundle/nsis', `CanvasX_${ver}_x64-setup.exe.sig`),
  path.join(rel, `CanvasX_${ver}_x64-setup.exe.sig`),
]
const sigPath = targets.find(p => fs.existsSync(p))
if (!sigPath) { console.error('找不到 .sig（确认 tauri build 已设置 TAURI_SIGNING_PRIVATE_KEY 且 bundle.createUpdaterArtifacts=true）'); process.exit(1) }
const signature = fs.readFileSync(sigPath, 'utf-8').trim()
const asset = `CanvasX_${ver}_x64-setup.exe`
const url = `https://github.com/UGooTo/CanvasX/releases/download/v${ver}/${asset}`
const out = {
  version: ver,
  notes,
  pub_date: new Date().toISOString(),
  platforms: {
    'windows-x86_64': { signature, url },
  },
}
fs.writeFileSync(path.join(rel, 'latest.json'), JSON.stringify(out, null, 2), 'utf-8')
fs.copyFileSync(sigPath, path.join(rel, `${asset}.sig`))
console.log('latest.json written:', url)
