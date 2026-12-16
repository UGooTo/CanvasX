# -*- coding: utf-8 -*-
"""音色试听样音构建（拆解规范 5.4.2 方案 A：一次做完，离线可播）。

对 resources/online-catalog.json 里每条 kind=voice 的条目：
  1) 用 Edge TTS 合成 demoText（2–4 秒）→ resources/voice-samples/<voiceId>.mp3
  2) 算 sha256 / size，回填 catalog：sample{sha256,size,mime} + demoUrl=/online-assets/<id>/sample

样音随安装包一起分发（resources 会被 PyInstaller 打进 exe），
因此试听不依赖网络、不依赖用户机器上的 TTS。

用法：
  py scripts/build-voice-samples.py            # 只补缺失项（幂等）
  py scripts/build-voice-samples.py --force    # 全部重合成
  py scripts/build-voice-samples.py --report   # 只打印报告，不动文件
"""
from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CATALOG = ROOT / "resources" / "online-catalog.json"
SAMPLE_DIR = ROOT / "resources" / "voice-samples"
MIME = "audio/mpeg"


def sha256_file(p: Path) -> str:
    h = hashlib.sha256()
    with p.open("rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


async def synth(text: str, voice_id: str, out: Path) -> None:
    import edge_tts
    out.parent.mkdir(parents=True, exist_ok=True)
    tmp = out.with_suffix(".part")
    await edge_tts.Communicate(text, voice_id).save(str(tmp))
    if tmp.stat().st_size == 0:
        tmp.unlink(missing_ok=True)
        raise RuntimeError("合成结果为空")
    tmp.replace(out)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--force", action="store_true", help="全部重新合成（默认幂等跳过已有文件）")
    ap.add_argument("--report", action="store_true", help="只输出报告")
    args = ap.parse_args()

    if not CATALOG.exists():
        print(f"目录不存在：{CATALOG}")
        return 2
    cat = json.loads(CATALOG.read_text(encoding="utf-8"))
    assets = cat.get("assets", [])
    voices = [a for a in assets if a.get("kind") == "voice"]
    if not voices:
        print("目录里没有 kind=voice 的条目")
        return 1

    made = skipped = failed = 0
    errors: list[str] = []
    SAMPLE_DIR.mkdir(parents=True, exist_ok=True)

    for a in voices:
        vid = (a.get("voice") or {}).get("voiceId", "")
        if not vid:
            failed += 1
            errors.append(f"{a.get('id')}: 缺少 voice.voiceId")
            continue
        out = SAMPLE_DIR / f"{vid}.mp3"
        need = args.force or not out.exists() or out.stat().st_size == 0
        if need and not args.report:
            text = str(a.get("demoText") or f"你好，我是{a.get('title', '这个音色')}，这是一段试听。")
            try:
                asyncio.run(synth(text, vid, out))
                made += 1
                print(f"  合成 {vid}  {out.stat().st_size} B")
            except Exception as exc:  # 单条失败不影响其它
                failed += 1
                errors.append(f"{vid}: {exc}")
                print(f"  失败 {vid}: {exc}")
                continue
        elif out.exists() and out.stat().st_size > 0:
            skipped += 1

        if out.exists() and out.stat().st_size > 0:
            sha = sha256_file(out)
            size = out.stat().st_size
            a["sample"] = {"sha256": sha, "size": size, "mime": MIME}
            a["demoUrl"] = f"/online-assets/{a.get('id')}/sample"

    if not args.report:
        cat["assets"] = assets
        cat["voiceSamples"] = {"count": len(voices), "mime": MIME,
                               "builtAt": int(__import__("time").time() * 1000)}
        CATALOG.write_text(json.dumps(cat, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")

    total = sum((SAMPLE_DIR / f"{(a.get('voice') or {}).get('voiceId')}.mp3").stat().st_size
                for a in voices
                if (SAMPLE_DIR / f"{(a.get('voice') or {}).get('voiceId')}.mp3").exists())
    print(f"\n报告：音色 {len(voices)} 条 · 合成 {made} · 跳过 {skipped} · 失败 {failed} · 合计 {total/1024:.1f} KB")
    for e in errors:
        print(f"  - {e}")
    return 0 if failed == 0 else 3


if __name__ == "__main__":
    sys.exit(main())
