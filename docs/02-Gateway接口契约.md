# 02 · 统一模型网关接口契约

## 1. 为什么需要能力路由

`/v1/models` 实测 **286 个模型**，按 `supported_endpoint_types` 分布（前 10）：

| 端点族 | 数量 | 归并 capability |
|---|---:|---|
| `openai` | 162 | `chat` |
| `openai-response` | 36 | `chat` |
| `gemini` | 30 | `chat`（对话）/ `image_sync`（*-image） |
| `anthropic` | 29 | `chat` |
| `image-generation` | 17 | `image_sync` |
| `OpenAI image edit` | 10 | `image_sync` |
| `MJ action` / `MJ imagine` / `MJ blend` | ~14 | `image_async` |
| `dall-e-3` / `images-generations` | 7 | `image_sync` |
| 异步视频族（Vidu / Wan / Kling / hailuo / omni-video …） | ~30 | `video_async` |
| TTS / Speech / Suno / Sound | ~20 | `audio` |
| `Embedding` / `rerank` / `Image recognition` | 5 | `embedding` |

**结论**：业务层只面向 6 类 `Capability`，不感知上游是哪家协议。`UnifiedGateway` 按模型声明的端点族选适配器，加一家新模型只需补一条映射，不改业务代码（替代原项目 8 套协议硬编码在 19000 行里）。

## 2. Capability → 适配器矩阵

| Capability | 适配器 | 上游路径 | 返回 |
|---|---|---|---|
| `chat` | `OpenAIChatAdapter` | `POST /v1/chat/completions` | 文本 + `usage` tokens |
| `image_sync` | `OpenAIImageAdapter` | `POST /v1/images/generations` | `data[].url` / `b64_json` |
| `image_async` | `AsyncGenerationAdapter` | `POST /v1/tasks` → 轮询 | task_id → 结果 |
| `video_async` | `AsyncGenerationAdapter` | 同上（按族细化路径） | 视频 URL |
| `audio` | `AsyncGenerationAdapter` | 同上 | 音频 URL |
| `embedding` | `AsyncGenerationAdapter` | 同上 / `/embeddings` | 向量 |

> 中转站对 `gemini` / `anthropic` 声明的模型多数同时支持 `openai` 端点，因此**优先走 OpenAI 兼容路径**，这是「最最快最方便」的接法；只有纯原生端点族才落到对应适配器。异步族的 submit/poll 路径按上游协议族在阶段 4 细化，上层状态机不变。

## 3. 内部契约（Python）

```python
GatewayRequest(capability, model, prompt, messages, images, params, stream)
GatewayResult(ok, data, usage: Usage, error, raw)
Usage(prompt_tokens, completion_tokens, images, seconds, raw)
GatewayContext(base_url, api_key, mode='vip'|'byok', timeout=120)  # api_key 仅内存
```

`UnifiedGateway.list_models(ctx)` → 拉目录 → 归一 → 写 `model_catalog`；
`UnifiedGateway.invoke(req, ctx)` → `select_adapter(spec)` → `adapter.invoke()`。

## 4. HTTP 接口契约（sidecar，127.0.0.1:8787/api）

除 `/health`、`/config`、`/auth/pkce` 外全部需 `Authorization: Bearer <Casdoor id_token>`（开发态 `CANVASX_DEV_MODE=1` 免登录）。

| 方法 | 路径 | 入参 | 出参 |
|---|---|---|---|
| GET | `/health` | — | app/version/dev_mode/provider_locked/worker/db |
| GET | `/config` | — | casdoor / provider / billing / platforms 公开配置 |
| POST | `/auth/pkce` | — | `state`, `challenge`, `verifier`, `authorize_url` |
| POST | `/auth/callback` | `{code, verifier}` | Casdoor tokens |
| GET | `/me` | — | 当前用户 |
| GET | `/models?refresh=&capability=` | — | `total`, `capabilities{}`, `models[]` |
| GET | `/platform-presets?platform=` | — | `presets[]` |
| GET | `/templates` | — | `templates[]` |
| POST | `/settings/unlock` | `{code}` | `{unlocked, expires_in}` |
| POST | `/settings/provider` | `{base_url}` | 需已解锁 |
| POST | `/settings/credential` | `{key, mode}` | 切换 BYOK / VIP |
| GET | `/settings/unlock-hash?code=` | — | 开发态生成 PBKDF2 哈希 |
| GET | `/wallet` | — | 余额 + 统计 |
| POST | `/wallet/grant` | `{amount, note}` | 本地充值镜像 |
| GET | `/usage` | `limit` | `ledger[]`, `usage[]` |
| GET | `/assets` | `limit` | 素材列表 |
| POST | `/batches` | `{name, platform, template_id, model, capability, items[]}` | `batch_id`, `task_id`, `total` |
| GET | `/batches` | `limit` | 批量任务列表 |
| GET | `/batches/{id}` | — | batch + tasks + items（含 result/error） |
| POST | `/batches/{id}/cancel` | — | `{cancelled}` |
| GET | `/tasks/{id}` | — | 任务状态 |
| POST | `/invoke` | `{model, capability, prompt, params}` | 单次直调（调试 / 画布节点） |

`items[]` 单项：`{sku, prompt, params:{size, n, ...}, images[]}`。

## 5. 上游调用约定

- Base URL 默认 `https://api.ugooto-ai.com/v1`（`provider_profiles` 可解锁修改）。
- 鉴权 `Authorization: Bearer <key>`。
- **BYOK**：用户自填 key → 存系统钥匙串 → 本地直连。
- **VIP**：`token-exchange` 换短期算力令牌 → 云端账本代付；**平台母密钥绝不下发**。
- 超时 120s（异步任务单独配置轮询上限）；错误统一成 `GatewayResult(ok=False, error=...)`，不抛到业务层。
- 用量以响应 `usage` 为准（实测 `qwen-flash` 返回 `prompt_tokens=16, completion_tokens=4`），写入 `usage_records` 并换算积分。

## 6. 错误码

| 场景 | HTTP | 处理 |
|---|---|---|
| 未登录 / 令牌无效 | 401 | 前端跳 Casdoor 登录 |
| 未配置算力凭据 | 503 | 引导 BYOK 或 VIP |
| 模型目录拉取失败 | 502 | 回退本地 `model_catalog` 缓存 |
| 解锁码错误 / 未解锁改地址 | 403 | 前端提示 |
| 上游 4xx/5xx | 200 + `ok:false` | 任务项标 failed，可重试 |
| 参数非法 | 400 | 直接返回 detail |
