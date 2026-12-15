"""CanvasX 品牌资产生成（纯标准库，无 PIL / System.Drawing 依赖）。

从 D:\\我的坚果云\\.2025年NEW\\2x\\logo.png 生成：
  - apps/web/public/logo.png            512×512（重采样：最近邻）
  - apps/desktop/src-tauri/icons/icon.png 512×512
  - apps/desktop/src-tauri/icons/icon.ico   [16,24,32,48,64,128,256]（PNG 内嵌 ICO，Vista+）
  - apps/desktop/src-tauri/icons/icon.icns  [16,32,48,128,256,512]（ic09=512, ic08=256, ic07=128, ic04=32, ic05=64? → 用标准编码）

实现要点：
  - PNG 解码：zlib + 手写滤波器（0-4，含 Paeth）+ 调色板/真彩/灰度/alpha
  - PNG 编码：真彩 RGBA + zlib，无 interlace
  - 缩放：最近邻（logo 为色块风，效果足够）
  - ICO：ICONDIR + ICONDIRENTRY + 原始 PNG 数据（256 及以下），PNG-compressed 条目
  - ICNS：icp4/icp5/ic07/ic08/ic09 均为 PNG 数据（现代 macOS 支持）

用法：python scripts/make-branding.py
"""
import os
import struct
import zlib

SRC = r"D:\我的坚果云\.2025年NEW\2x\logo.png"
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUTS = {
    "web": os.path.join(ROOT, "apps", "web", "public", "logo.png"),
    "icon": os.path.join(ROOT, "apps", "desktop", "src-tauri", "icons", "icon.png"),
    "ico": os.path.join(ROOT, "apps", "desktop", "src-tauri", "icons", "icon.ico"),
    "icns": os.path.join(ROOT, "apps", "desktop", "src-tauri", "icons", "icon.icns"),
}


# ── PNG 解码 ──────────────────────────────────────────────────
def decode_png(path):
    data = open(path, "rb").read()
    assert data[:8] == b"\x89PNG\r\n\x1a\n", "not a png"
    pos = 8
    ihdr = None
    plte = None
    trns = None
    idat = b""
    while pos < len(data):
        ln, = struct.unpack(">I", data[pos:pos + 4])
        ct = data[pos + 4:pos + 8]
        ch = data[pos + 8:pos + 8 + ln]
        if ct == b"IHDR":
            ihdr = struct.unpack(">IIBBBBB", ch)
        elif ct == b"PLTE":
            plte = ch
        elif ct == b"tRNS":
            trns = ch
        elif ct == b"IDAT":
            idat += ch
        elif ct == b"IEND":
            break
        pos += 12 + ln
    w, h, bd, ctype, comp, flt, il = ihdr
    assert comp == 0 and bd == 8, f"unsupported png: bitdepth={bd}"
    raw = zlib.decompress(idat)
    bpp = {0: 1, 2: 3, 3: 1, 4: 2, 6: 4}[ctype]
    stride = w * bpp
    out = bytearray()

    def unfilter(line, prev, f):
        for i in range(stride):
            a = line[i - bpp] if i >= bpp else 0
            b = prev[i]
            c = prev[i - bpp] if i >= bpp else 0
            if f == 0:
                v = line[i]
            elif f == 1:
                v = (line[i] + a) & 0xFF
            elif f == 2:
                v = (line[i] + b) & 0xFF
            elif f == 3:
                v = (line[i] + (a + b) // 2) & 0xFF
            else:
                p = a + b - c
                pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
                pr = a if pa <= pb and pa <= pc else b if pb <= pc else c
                v = (line[i] + pr) & 0xFF
            line[i] = v

    if il == 0:
        prev = bytearray(stride)
        for y in range(h):
            f = raw[y * (stride + 1)]
            line = bytearray(raw[y * (stride + 1) + 1:(y + 1) * (stride + 1)])
            unfilter(line, prev, f)
            out += line
            prev = line
    else:
        # Adam7 隔行：7 pass
        pass_def = [(0, 0, 8, 8), (4, 0, 8, 8), (0, 4, 4, 8), (2, 0, 4, 4),
                    (0, 2, 2, 4), (1, 0, 2, 2), (0, 1, 1, 2)]
        img = bytearray(w * h * bpp)
        offset = 0
        for px0, py0, dx, dy in pass_def:
            pw = (w - px0 + dx - 1) // dx
            ph = (h - py0 + dy - 1) // dy
            if not pw or not ph:
                continue
            prev = bytearray(pw * bpp)
            for j in range(ph):
                f = raw[offset]
                line = bytearray(raw[offset + 1:offset + 1 + pw * bpp])
                unfilter(line, prev, f)
                prev = line
                y = py0 + j * dy
                for k in range(pw):
                    x = px0 + k * dx
                    img[(y * w + x) * bpp:(y * w + x + 1) * bpp] = line[k * bpp:(k + 1) * bpp]
                offset += 1 + pw * bpp
        out = img

    # 转 RGBA
    px = bytearray(w * h * 4)
    if ctype == 6:
        px[:] = out
    elif ctype == 2:
        for i in range(w * h):
            px[i * 4:i * 4 + 3] = out[i * 3:i * 3 + 3]
            px[i * 4 + 3] = 255
    elif ctype == 0:
        for i in range(w * h):
            v = out[i]
            px[i * 4:i * 4 + 3] = bytes((v, v, v))
            px[i * 4 + 3] = 255
    elif ctype == 4:
        for i in range(w * h):
            v = out[i * 2]
            px[i * 4:i * 4 + 3] = bytes((v, v, v))
            px[i * 4 + 3] = out[i * 2 + 1]
    else:  # 3 调色板
        assert plte, "palette missing"
        for i in range(w * h):
            idx = out[i]
            px[i * 4:i * 4 + 3] = plte[idx * 3:idx * 3 + 3]
            px[i * 4 + 3] = trns[idx] if trns and idx < len(trns) else 255
    return w, h, bytes(px)


# ── 最近邻缩放 ────────────────────────────────────────────────
def scale(px, w, h, nw, nh):
    out = bytearray(nw * nh * 4)
    for y in range(nh):
        sy = min(h - 1, y * h // nh)
        for x in range(nw):
            sx = min(w - 1, x * w // nw)
            out[(y * nw + x) * 4:(y * nw + x + 1) * 4] = px[(sy * w + sx) * 4:(sy * w + sx + 1) * 4]
    return bytes(out)


# ── PNG 编码 ──────────────────────────────────────────────────
def encode_png(px, w, h):
    def chunk(tag, payload):
        c = tag + payload
        return struct.pack(">I", len(payload)) + c + struct.pack(">I", zlib.crc32(c) & 0xFFFFFFFF)

    ihdr = struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0)
    stride = w * 4
    raw = bytearray()
    for y in range(h):
        raw.append(0)
        raw += px[y * stride:(y + 1) * stride]
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr)
            + chunk(b"IDAT", zlib.compress(bytes(raw), 9)) + chunk(b"IEND", b""))


# ── ICO 打包 ──────────────────────────────────────────────────
def make_ico(pngs):  # pngs: list[(size, bytes)]
    entries = []
    offset = 6 + 16 * len(pngs)
    for size, data in pngs:
        entries.append(struct.pack("<BBBBHHII", size % 256, size % 256, 0, 0, 1, 32, len(data), offset))
        offset += len(data)
    header = struct.pack("<HHH", 0, 1, len(pngs))
    return header + b"".join(entries) + b"".join(d for _, d in pngs)


# ── ICNS 打包 ─────────────────────────────────────────────────
def make_icns(pngs):  # pngs: list[(ostype, bytes)]
    body = b""
    for ost, data in pngs:
        body += ost + struct.pack(">I", len(data) + 8) + data
    return b"icns" + struct.pack(">I", len(body) + 8) + body


def main():
    w, h, px = decode_png(SRC)
    print(f"source: {w}x{h} RGBA")

    sizes = [16, 24, 32, 48, 64, 128, 256, 512]
    pngs = {s: encode_png(scale(px, w, h, s, s), s, s) for s in sizes}

    # icon.png（512）+ web logo（512）
    for key in ("icon", "web"):
        open(OUTS[key], "wb").write(pngs[512])
        print(f"wrote {OUTS[key]} (512)")

    # ICO：16..256 全嵌
    ico = make_ico([(s, pngs[s]) for s in sizes if s <= 256])
    open(OUTS["ico"], "wb").write(ico)
    print(f"wrote {OUTS['ico']} ({len(ico)} bytes, {len([s for s in sizes if s <= 256])} images)")

    # ICNS：ic09=512 ic08=256 ic07=128 icp6=64 icp5=32 icp4=16
    icns_entries = [(b"ic09", pngs[512]), (b"ic08", pngs[256]), (b"ic07", pngs[128]),
                    (b"icp6", pngs[64]), (b"icp5", pngs[32]), (b"icp4", pngs[16])]
    icns = make_icns(icns_entries)
    open(OUTS["icns"], "wb").write(icns)
    print(f"wrote {OUTS['icns']} ({len(icns)} bytes)")

    print("done")


if __name__ == "__main__":
    main()
