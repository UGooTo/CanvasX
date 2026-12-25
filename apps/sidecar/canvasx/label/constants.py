"""标贴套图 · 全局固定参数与默认值。"""
from __future__ import annotations

# 全局设定：所有成品统一 800×800（1:1）
IMAGE_SIZE = "800x800"
IMAGE_SIDE = 800
# 上游生图参数：部分平台（如 Seedream/鱼骨网关）要求图像面积 >= 921600 像素，
# 直接传 800×800（640000）会被拒绝；请求端用 1024×1024，拿到结果后本地等比压到 800×800。
IMAGE_REQUEST_SIZE = "1024x1024"
IMAGE_REQUEST_SIDE = 1024

# 第二步 · 图3 / 图4 规格文字默认值（分号前后为两段文字：数量 + 尺寸）
DEFAULT_FIG3_SPEC = "48 Pcs ；1.8inch 4.5cm"
DEFAULT_FIG4_SPEC = "96 Pcs ；1.8inch 4.5cm"

# 标准设计图（设计贴纸头图）模糊背景版母版提取：中心裁切占画面比例
DESIGN_CENTER_CROP_RATIO = 0.84
