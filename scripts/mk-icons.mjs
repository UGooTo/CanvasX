import { Jimp } from 'jimp'
import pngToIco from 'png-to-ico'
import fs from 'node:fs'

const src = 'D:/我的坚果云/.2025年NEW/2x/logo.png'
const outDir = '../desktop/src-tauri/icons'
const img = await Jimp.read(src)
const side = Math.max(img.bitmap.width, img.bitmap.height)
const square = new Jimp({ width: side, height: side, color: 0x00000000 })
square.composite(img, (side - img.bitmap.width) / 2, (side - img.bitmap.height) / 2)

const sizes = [16, 24, 32, 48, 64, 128, 256]
const pngs = []
for (const s of sizes) {
  const buf = await square.clone().resize({ w: s, h: s }).getBuffer('image/png')
  const p = `/tmp/icon-${s}.png`
  fs.writeFileSync(p, buf)
  pngs.push(p)
}
fs.writeFileSync(`${outDir}/icon.ico`, await pngToIco(pngs))
fs.writeFileSync(`${outDir}/icon.png`, await square.clone().resize({ w: 512, h: 512 }).getBuffer('image/png'))
console.log('icons written', fs.statSync(`${outDir}/icon.ico`).size)
