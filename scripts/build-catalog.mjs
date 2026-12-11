#!/usr/bin/env node
// 在线资产库目录构建（metadata-only）
// 数据来源：anhao/ai-pose-gallery-zh（MIT 仅覆盖代码；img/thumbs/data 的图片与原始数据
// 版权归原作者，禁止商用/倒卖）。本脚本只产出「元数据索引」，不下载任何图片。
// 用法：node scripts/build-catalog.mjs   （需先已把三个 data/*-zh.json 放到 /tmp 或本目录）
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const SRC = process.env.CATALOG_SRC_DIR || '/tmp'
const OUT = path.resolve(fileURLToPath(new URL('../resources/online-catalog.json', import.meta.url)))

const LICENSE = '仅供个人学习与合法创作，版权归原作者（ギア @giaaibusi 等），禁止商用与倒卖'
const LICENSE_URL = 'https://github.com/anhao/ai-pose-gallery-zh#readme'
const RAW = 'https://raw.githubusercontent.com/anhao/ai-pose-gallery-zh/main/'

function read(name) {
  const p = path.join(SRC, name)
  return JSON.parse(fs.readFileSync(p, 'utf-8'))
}

function norm(s) { return String(s || '').trim() }

const assets = []

for (const p of read('pose-zh.json')) {
  const slug = norm(p.姿势编号) || norm(p.id)
  assets.push({
    id: `pose:${norm(p.id)}`, kind: 'pose', slug, angle: norm(p.角度),
    title: `${norm(p.姿势名称) || slug}（${norm(p.角度)}）`,
    category: norm(p.分类), tags: [norm(p.体系)].filter(Boolean),
    prompt: norm(p.检索), adult: false,
    thumbUrl: RAW + norm(p.缩略图), imageUrl: RAW + norm(p.原图),
    license: LICENSE, licenseUrl: LICENSE_URL,
    sourceUrl: `https://github.com/anhao/ai-pose-gallery-zh/blob/main/img/${norm(p.原图)}`,
  })
}

for (const c of read('costume-zh.json')) {
  assets.push({
    id: `costume:${norm(c.id)}`, kind: 'costume', slug: norm(c.id),
    title: norm(c.服装名称), category: norm(c.分类),
    tags: (norm(c.标签) || '').split(/[,，]/).map(s => s.trim()).filter(Boolean).slice(0, 4),
    prompt: norm(c.检索), adult: false,
    thumbUrl: RAW + norm(c.缩略图), imageUrl: RAW + norm(c.原图),
    license: LICENSE, licenseUrl: LICENSE_URL,
    sourceUrl: `https://github.com/anhao/ai-pose-gallery-zh/blob/main/img/${norm(c.原图)}`,
  })
}

for (const r of read('portrait-zh.json')) {
  assets.push({
    id: `portrait:${norm(r.id)}`, kind: 'portrait', slug: norm(r.id),
    title: norm(r.标题) || norm(r.发型名称), category: `${norm(r.分区)}/${norm(r.发长)}`,
    tags: [norm(r.发型名称)].filter(Boolean),
    prompt: norm(r.检索), adult: false,
    thumbUrl: RAW + norm(r.缩略图), imageUrl: RAW + norm(r.原图),
    license: LICENSE, licenseUrl: LICENSE_URL,
    sourceUrl: `https://github.com/anhao/ai-pose-gallery-zh/blob/main/img/${norm(r.原图)}`,
  })
}

const catalog = {
  format: 'dx-character-assets/v1',
  generatedAt: Date.now(),
  source: 'https://github.com/anhao/ai-pose-gallery-zh',
  license: LICENSE,
  licenseUrl: LICENSE_URL,
  metadataOnly: true,
  total: assets.length,
  assets,
}
fs.mkdirSync(path.dirname(OUT), { recursive: true })
fs.writeFileSync(OUT, JSON.stringify(catalog, null, 0), 'utf-8')
console.log(`catalog written: ${OUT} · ${assets.length} 条（metadata-only，无图片）`)
