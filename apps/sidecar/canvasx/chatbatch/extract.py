"""对话批量任务 · 自然语言参数抽取（严格 JSON，白名单字段）。"""
from __future__ import annotations

import json
import logging
from typing import Any

from ..gateway import Capability, GatewayRequest, UnifiedGateway, normalize, record_usage

logger = logging.getLogger(__name__)

INTENTS = {"update", "confirm", "cancel", "chat"}

FIELD_DOC = """可修改字段（白名单，只有用户明确提到的字段才放进 patch，不要重复输出未变化字段）：
- designCount: 每个主题生成几款设计稿，整数 1–3，默认 1
- sceneCount: 每款场景图数量，整数 0–30，默认 5；0 = 仅批量生成贴纸头图（不生成任何场景图 / 图3 / 图4，场景相关参数不生效）；1–30 时生效张数至少 2 张（含图3/图4 必备规格标注图）
- scenePrompt: 适用场景（自由文本，如「客厅、书房、办公室」）
- applyScene: 应用物料 / 材质 / 材料（自由文本，如「贴杯子、贴牛皮纸袋」）
- fig3Spec: 图3规格尺寸文字（默认「48 Pcs ；1.8inch 4.5cm」，分号前数量、分号后尺寸）
- fig4Spec: 图4规格尺寸文字（默认「96 Pcs ；1.8inch 4.5cm」）
- categories: 目标品类 token 数组（内置 id：spice/coffee_tea/bakery/beauty/candle/stationery/gift/other，或自定义文本）
- motifs: 装饰元素 token 数组（内置 id：ornament/scepter/bird/crown/laurel/shield/vine/star/sun/feather，或自定义文本）
- shape: 贴纸形状，round（圆形）或 square（方形）
- language: 文字语言，en（英文）/ zh（中文）/ bilingual（中英）
- promptExtra: 额外补充要求（自由文本）
- outputDir: 保存文件夹绝对路径（仅当用户明确给出形如 D://目录 或 /path 的绝对路径时填写）
- concurrency: 同时处理主题数，整数 1–3，默认 1
- referenceAssetIds: 参考图资产 id 数组（通常不需要输出）"""

_SYSTEM = f"""你是 CanvasX「贴纸图定制 · 对话批量任务」的参数确认助手。
用户上传了一份清单（每行一个主题），正在通过自然语言确认批量生图参数；也可直接点卡片修改。
请根据当前草稿和用户这句话，判断意图并提取需要修改的字段。

{ FIELD_DOC }

要求：
1. 只输出严格 JSON，不要 markdown 代码块、不要解释。
2. 格式：{{"intent":"update|confirm|cancel|chat","patch":{{...}},"reply":"给用户的简短中文回复"}}
3. 用户明确说「确认/开始/确认开始/开始生成/可以了」等 → intent="confirm"，patch 留空；用户说取消/放弃/停止/不做了 → intent="cancel"；只是闲聊或问问题 → intent="chat"（可回答并引导继续确认）；其余修改参数 → intent="update"。
4. patch 只能包含白名单字段，且只放用户这句话明确要改的字段；数值必须符合范围；不确定的字段不要输出。用户说「只要头图 / 只生成头图 / 不要场景图 / 不需要场景图 / 场景图 0 张」时输出 sceneCount=0；用户要求恢复场景图时给出具体张数（1–30）。
5. 用户没有给出绝对路径时不要输出 outputDir。reply 用简洁中文说明你改了什么（若无修改就回应或追问）。"""


def _parse_json(text: str) -> dict[str, Any] | None:
    raw = str(text or "").strip()
    if raw.startswith("```"):
        raw = raw.strip("`")
        if raw.lower().startswith("json"):
            raw = raw[4:]
    i, j = raw.find("{"), raw.rfind("}")
    if i < 0 or j <= i:
        return None
    try:
        obj = json.loads(raw[i:j + 1])
        return obj if isinstance(obj, dict) else None
    except Exception:
        return None


async def extract_intent(st, model: str, user_sub: str, task_id: str, draft: dict[str, Any],
                         text: str) -> dict[str, Any]:
    """调用对话模型抽取意图/参数补丁；失败返回 {"intent":"chat","patch":{},"reply":""}。"""
    messages = [
        {"role": "system", "content": _SYSTEM},
        {"role": "user", "content": "当前草稿：\n" + json.dumps(draft, ensure_ascii=False) +
                                    "\n\n用户这句话：\n" + text},
    ]
    try:
        res = await UnifiedGateway(st.s).invoke(
            GatewayRequest(capability=Capability.CHAT, model=model, messages=messages,
                           params={"temperature": 0.1, "max_tokens": 500}),
            st.ctx(),
        )
        if not res.ok:
            logger.debug("chatbatch extract failed: %s", res.error)
            return {"intent": "chat", "patch": {}, "reply": "", "failed": True}
        try:
            u = normalize(res.usage)
            if u and (u.prompt_tokens or u.completion_tokens):
                record_usage(user_sub=user_sub, task_id=task_id, item_id=None, model=model,
                             cap=Capability.CHAT, u=res.usage, mode=st.mode)
        except Exception:
            pass
        obj = _parse_json(str(res.data or ""))
        if not obj:
            return {"intent": "chat", "patch": {}, "reply": "", "failed": True}
        intent = str(obj.get("intent") or "chat").lower()
        if intent not in INTENTS:
            intent = "chat"
        patch = obj.get("patch")
        if not isinstance(patch, dict):
            patch = {}
        return {"intent": intent, "patch": patch, "reply": str(obj.get("reply") or "").strip()[:500],
                "failed": False}
    except Exception as exc:
        logger.debug("chatbatch extract error: %s", exc)
        return {"intent": "chat", "patch": {}, "reply": "", "failed": True}
