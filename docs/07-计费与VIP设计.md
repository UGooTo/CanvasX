# 07 · 计费 / VIP / 解锁码设计

## 1. 三种凭据，职责严格分离

| 凭据 | 用途 | 存放 | 是否下发客户端 |
|---|---|---|---|
| **解锁码**（用户给定，本轮实测确认用途） | **仅**用于「切换 API 中转站」这一个动作：设置页旁边一个解锁开关，输入后 10 分钟内可改 `base_url`，否则锁定不可改 | 本地只存 PBKDF2 哈希（环境变量注入） | 不参与鉴权、不参与计费、不上传 |
| **BYOK key** | 用户自填本站 key，自主选择模型与算力，直连中转站 | 系统钥匙串（DB 只存引用名） | 只在用户自己机器上 |
| **平台母密钥**（VIP 代付） | 云端账本用积分换算成中转站算力，代用户调用 | **只在云端账本服务**，环境变量注入 | ❌ 绝不下发 |

> 本轮实测：用户给的「解锁码」不是 API 令牌（作为 Bearer 访问 `/v1/models` 返回 Invalid token），
> 与「可用于 VIP 代付的 `sk-` 主令牌」是**两个不同东西**，已按你确认的用途分别处理。
> 主令牌实测 `/v1/chat/completions` 调用成功并返回 `usage`，VIP 代付链路可行。

## 2. 双模式算力

### A · BYOK（自带 Key）

```
用户填 sk- → 系统钥匙串 → GatewayContext.api_key（仅内存）→ 直连 /v1
```
- 本地不扣积分（`mode='byok'` 时 `record_usage` 只记用量，`cost_credits=0`）
- 用户自主选模型与算力，成本自己承担

### B · VIP / 积分代付

```
Casdoor id_token
  → POST 云端账本 /token (grant_type=token-exchange, audience=canvasx-desktop)
  → 短期算力令牌（TTL 分钟级、绑定用户与配额）
  → 云端账本用平台母密钥调用中转站
  → 返回 usage → 三段式扣费
```

**为什么不能纯本地扣费**：本地 SQLite 余额可被篡改，变现闭环会失效。云端账本极轻（1C1G 足够），只做身份校验、余额、令牌签发、流水。

## 3. 三段式扣费

| 步 | 动作 | 本地表现 |
|---|---|---|
| ① 预授权 | 提交任务时按模型/数量估算并冻结积分 | `credit_ledger(type=hold)` |
| ② 结算 | 上游返回 `usage` → 按真实用量换算 → 扣费 | `usage_records` + `consume` 流水 + `wallet` 镜像扣减 |
| ③ 冲正 | 失败/取消 → 退还冻结 | `refund` 流水，幂等键防重复 |

`estimate_credits()` 默认规则（`gateway/usage.py`）：

| 能力 | 计价 |
|---|---|
| chat | prompt 0.002 / token，completion 0.006 / token |
| image_sync | 12 积分 / 张 |
| image_async | 15 积分 / 张 |
| video_async | 3 积分 / 秒 |
| audio | 1.5 积分 / 秒 |
| embedding | 0.001 / token |

与中转站 `/api/status` 实测参数对齐：`quota_per_unit=500000`、`billing_profile_enabled=true`、
`balance_auto_refresh_enabled=true`、充值折扣梯度（10→0.99 … 100000→0.925）。
**上线前需要把本地积分与中转站 quota 做一次汇率校准**（由云端账本统一配置下发）。

## 4. 解锁码实现细节

- `billing/unlock.py`：PBKDF2-HMAC-SHA256，210,000 轮，随机 16 字节 salt，格式
  `pbkdf2_sha256$<iter>$<salt.hex>$<dk.hex>`；`hmac.compare_digest` 常数时间比对。
- 生成：`python scripts/gen_unlock_hash.py`（getpass 不回显，明文不写文件），输出哈希设到 `CANVASX_UNLOCK_HASH`。
- 校验只在 sidecar 进行：前端拿不到哈希，也拿不到明文比对逻辑。
- 解锁状态 **`AppState.unlocked_until` 内存态 10 分钟**，不持久化，避免重启后长期敞口。
- 默认 `provider_profiles.is_locked=1`，`POST /settings/provider` 未解锁直接 403。

## 5. 变现钩子（已预留，未启用收费）

- `users.vip_level` + `wallets.vip_expires_at`：月度 VIP
- `credit_ledger` / `usage_records`：按用户、模型、任务全链路成本归因
- `outbox`：与云端账本对账
- 用户在 `api.ugooto-ai.com` 购买积分 / 月度 VIP → 云端下发权益 → 本地镜像
- 免费开源软件本身不收费，**只对 VIP 与算力消耗收费**

## 6. 上线前必须补的事

1. 部署云端账本服务（阶段 3，建议 Go）并配置 `CANVASX_BILLING_ENDPOINT`；
2. 母密钥只放云端环境变量，客户端零明文；
3. 校准积分 ↔ quota 汇率；
4. 轮换 Casdoor 管理员密码（本轮对话明文出现过）；
5. 对账任务定时化，处理 outbox 积压与冲正。
