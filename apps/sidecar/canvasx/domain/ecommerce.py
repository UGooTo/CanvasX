"""电商领域模型：8 平台图片规格预设 + 批量任务台提示词模板。

抽象资产保留自原项目（九宫格多机位 / 白底主图 / 卖点详情长图等），
代码独立重写；规格上线前须复核平台最新规则。
"""
from __future__ import annotations

import json


def _c(**kw) -> str:
    return json.dumps(kw, ensure_ascii=False)


PLATFORM_PRESETS: list[dict] = [
    # 拼多多
    {"id": "pdd-main", "platform": "拼多多", "shot_type": "商品主图", "width": 800, "height": 800,
     "ratio": "1:1", "background": "白底或场景", "constraints": _c(max_mb=1, note="首图建议白底，避免牛皮癣")},
    {"id": "pdd-detail", "platform": "拼多多", "shot_type": "详情长图", "width": 750, "height": 2000,
     "ratio": "3:8", "background": "自由", "constraints": _c(note="宽度固定 750，单张高度建议 ≤2000")},
    # Temu
    {"id": "temu-apparel", "platform": "Temu", "shot_type": "服装主图", "width": 1340, "height": 1785,
     "ratio": "3:4", "background": "纯白", "constraints": _c(min_px="1340x1785", note="服装类强制 3:4")},
    {"id": "temu-main", "platform": "Temu", "shot_type": "商品主图", "width": 1600, "height": 1600,
     "ratio": "1:1", "background": "纯白", "constraints": _c(note="严禁文字、水印、边框")},
    # TikTok Shop
    {"id": "tiktok-main", "platform": "TikTok Shop", "shot_type": "商品主图", "width": 1080, "height": 1080,
     "ratio": "1:1", "background": "纯白", "constraints": _c(note="纯白底、商品占比 ≥70%")},
    {"id": "tiktok-detail", "platform": "TikTok Shop", "shot_type": "详情图", "width": 1080, "height": 1440,
     "ratio": "3:4", "background": "自由", "constraints": _c(note="避免非英文营销文案")},
    # 抖音小店
    {"id": "douyin-main", "platform": "抖音小店", "shot_type": "商品主图", "width": 800, "height": 800,
     "ratio": "1:1", "background": "白底", "constraints": _c(note="首图白底，禁止拼图")},
    {"id": "douyin-portrait", "platform": "抖音小店", "shot_type": "竖版主图", "width": 750, "height": 1000,
     "ratio": "3:4", "background": "自由", "constraints": _c(note="信息流展示用")},
    # 亚马逊
    {"id": "amazon-main", "platform": "亚马逊", "shot_type": "主图 MAIN", "width": 1600, "height": 1600,
     "ratio": "1:1", "background": "绝对纯白 RGB(255,255,255)",
     "constraints": _c(note="严禁文字/水印/Logo/边框/模特（部分类目），商品占比 ≥85%", strict=True)},
    {"id": "amazon-detail", "platform": "亚马逊", "shot_type": "副图/详情", "width": 1600, "height": 1600,
     "ratio": "1:1", "background": "自由", "constraints": _c(note="可含场景与信息图")},
    # 淘宝
    {"id": "taobao-main", "platform": "淘宝", "shot_type": "商品主图", "width": 800, "height": 800,
     "ratio": "1:1", "background": "自由", "constraints": _c(note="第 5 张建议白底")},
    {"id": "taobao-white", "platform": "淘宝", "shot_type": "第5张白底图", "width": 800, "height": 800,
     "ratio": "1:1", "background": "白底", "constraints": _c(note="用于活动流量入口")},
    # 京东
    {"id": "jd-main", "platform": "京东", "shot_type": "商品主图", "width": 800, "height": 800,
     "ratio": "1:1", "background": "白底", "constraints": _c(note="主图白底，禁止水印")},
    {"id": "jd-detail-pc", "platform": "京东", "shot_type": "PC 详情", "width": 790, "height": 2000,
     "ratio": "790固定宽", "background": "自由", "constraints": _c(note="PC 端宽度 790")},
    {"id": "jd-detail-mobile", "platform": "京东", "shot_type": "移动详情", "width": 750, "height": 2000,
     "ratio": "750固定宽", "background": "自由", "constraints": _c(note="移动端宽度 750")},
    # 微信小店
    {"id": "wechat-main", "platform": "微信小店", "shot_type": "商品主图", "width": 800, "height": 800,
     "ratio": "1:1", "background": "自由", "constraints": _c(note="避免牛皮癣")},
    {"id": "wechat-detail", "platform": "微信小店", "shot_type": "详情长图", "width": 750, "height": 2000,
     "ratio": "3:8", "background": "自由", "constraints": _c(note="宽 750，单张 ≤2000px，严禁站外引流信息")},
]

PROMPT_TEMPLATES: list[dict] = [
    {"id": "tpl-white-main", "name": "白底主图 · 标准", "category": "ecommerce",
     "content": "电商产品白底主图，{{product}}，纯白无缝背景，柔和均匀棚拍光，商品居中占比 80%，"
                "高清细节、材质真实、无阴影噪点、无文字无水印，{{platform}} 平台 {{size}} 规格。",
     "variables": json.dumps(["product", "platform", "size"], ensure_ascii=False)},
    {"id": "tpl-selling-point", "name": "卖点详情图", "category": "ecommerce",
     "content": "为 {{product}} 生成一张电商卖点详情图，突出 {{selling_points}}，"
                "版式整洁、留白充足、字体层级清晰，{{platform}} 详情图 {{size}} 规格。",
     "variables": json.dumps(["product", "selling_points", "platform", "size"], ensure_ascii=False)},
    {"id": "tpl-nine-grid", "name": "九宫格多机位", "category": "ecommerce",
     "content": "为 {{product}} 生成 3x3 九宫格多机位产品图：正面、45°、侧面、俯视、背面、"
                "细节特写、使用场景、尺寸对比、包装展示。风格统一、光线一致，{{platform}} 规格。",
     "variables": json.dumps(["product", "platform"], ensure_ascii=False)},
    {"id": "tpl-scene", "name": "场景氛围图", "category": "ecommerce",
     "content": "{{product}} 置于 {{scene}} 场景中，自然光、生活化构图、真实质感，"
                "突出使用情境，不出现文字与水印，{{platform}} {{size}}。",
     "variables": json.dumps(["product", "scene", "platform", "size"], ensure_ascii=False)},
    {"id": "tpl-detail-long", "name": "详情长图 · 分段", "category": "ecommerce",
     "content": "为 {{product}} 生成竖版详情长图，从上到下依次：核心卖点、材质细节、尺寸参数、"
                "使用场景、包装清单。每段留白清晰，{{platform}} {{size}}。",
     "variables": json.dumps(["product", "platform", "size"], ensure_ascii=False)},
]

PLATFORMS = sorted({p["platform"] for p in PLATFORM_PRESETS})


def presets_for(platform: str) -> list[dict]:
    return [p for p in PLATFORM_PRESETS if p["platform"] == platform]
