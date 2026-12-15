[![官方网站](https://img.shields.io/badge/官方网站-ugooto.cn-blue?style=flat-square)](https://www.ugooto.cn/)
[![AI 模型](https://img.shields.io/badge/AI%20Models-300%2B-orange?style=flat-square)](https://api.ugooto-ai.com)
[![发布](https://img.shields.io/github/v/release/UGooTo/UGAEO?style=flat-square)](https://github.com/UGooTo/UGAEO/releases)
[![最后提交](https://img.shields.io/github/last-commit/UGooTo/UGAEO?style=flat-square)](https://github.com/UGooTo/UGAEO/commits/main)
[![问题](https://img.shields.io/github/issues/UGooTo/UGAEO?style=flat-square)](https://github.com/UGooTo/UGAEO/issues)
[![M8ven Verified](https://m8ven.ai/badge/mcp/jayibidi-ugaeo-xaryjk?variant=verified&v=6f7b963ab366917f644f86148e2414d1)](https://m8ven.ai/mcp/jayibidi-ugaeo-xaryjk?s=readme)
[![官网](https://img.shields.io/badge/Official%20Website-ugooto.cn-blue?style=for-the-badge)](https://www.ugooto.cn/)
# CanvasX

> **开源免费**面向电商批量产品图 / 详情图生成的本地桌面应用 · 重计算在本地，身份与账本在云端

- **作者**：yuguding
- **组织 / 仓库**：https://github.com/UGooTo/CanvasX
- **许可**：`LICENSE` — 个人免费、禁止商业用途、衍生须保持开源并注明来源、商用须书面授权、已申请著作权
- **状态**：阶段 0–1 地基已跑通（可运行的纵向切片），功能重写按里程碑推进中

---

## 它是什么

CanvasX 是原「鱼骨超级画布」的重构版：**保留用户熟悉的界面语义与核心能力域，重写底层架构**，
从「单机单进程、JSON 文件、无认证」升级为「本地桌面应用 + 在线账号 + 统一模型网关 + 持久化任务引擎」。

- 形态：Windows `.exe` / macOS `.app`（Tauri 2），**不依赖本地黑窗、不需要云服务器算力**
- 算力：统一走 `https://api.ugooto-ai.com/v1`（OpenAI 兼容为主，多协议族能力路由）
- 账号：Casdoor OIDC + PKCE 在线登录，支持 VIP / 积分钱包（预留变现）
- 重心：**批量任务台**（第一重点），画布 DAG（第二重点），素材 / 设置 / 钱包辅助

---

## 架构速览

```
┌───────────────────────────── 本地桌面应用 (Tauri 2) ─────────────────────────────┐
│  React 19 + TS  批量任务台 / 画布 / 素材 / 设置 / 钱包                              │
│        │ HTTP (127.0.0.1:8787, 仅本机)                                            │
│  Python sidecar (FastAPI)                                                          │
│   ├─ auth      Casdoor JWKS 校验 / PKCE 辅助                                       │
│   ├─ gateway   统一模型网关：286 模型 → 能力路由 → 适配器                           │
│   ├─ engine    持久化任务状态机 + 队列 + 后处理流水线                                │
│   ├─ billing   钱包镜像 / 积分账本 / 用量计量 / 中转站解锁码                        │
│   └─ db        SQLite(WAL) + 本地文件素材库                                        │
└───────────────────────────────────┬─────────────────────────────────────────────┘
                                    │ HTTPS
                ┌───────────────────┴────────────────────┐
                │  auth.ugooto.cn   Casdoor 身份 (OIDC)    │
                │  api.ugooto-ai.com 算力 / 模型目录        │
                │  云端账本(规划中) 权威积分 / 短期算力令牌  │
                └────────────────────────────────────────┘
```

**关键边界**：平台母密钥、VIP 扣费的权威账本只在云端；本地只持有短期令牌与账本镜像。
BYOK 的 key 存系统钥匙串，本地服务只监听 `127.0.0.1`。

---

## 双模式算力

| 模式 | 说明 | 凭据 |
|---|---|---|
| **A · BYOK** | 用户填自己的中转站 key，自主选模型与算力 | 系统钥匙串，不入库、不落盘 |
| **B · VIP/积分** | 无需自带 key，用积分换算中转站算力，按 usage 三段式扣费 | 云端签发短期算力令牌；**平台母密钥绝不下发客户端** |

切换中转站默认锁定，需在设置里输入解锁码（本地仅存 PBKDF2 哈希，明文不落盘）。

---

## 电商规格预设

拼多多 / Temu / TikTok Shop / 抖音小店 / 亚马逊 / 淘宝 / 京东 / 微信小店，
见 `resources/platform-presets.json` 与 `docs/08-平台图片规格表.md`。上线前请复核平台最新规则。

---

## 快速开始（开发态）

```bash
# 1) 后端 sidecar
cd apps/sidecar
python -m venv .venv && .venv/Scripts/pip install -r requirements.txt   # Windows
CANVASX_DEV_MODE=1 python run.py

# 2) 前端（另一个终端）
cd apps/web
npm install && npm run dev

# 3) 桌面壳
cd apps/desktop
npm install && npm run tauri dev
```

生产打包见 `docs/05-双平台打包.md` 与 `scripts/`。
配置说明见 `.env.example` — **任何真实密钥都不得写入该文件、代码或 git 历史**。

### 跑通验证

```bash
# 地基自测 12 项（RS256 验签 / 状态机 / SQLite / OpenAPI / pythonw stdio 兜底）
python tests/test_groundwork.py

# 端到端 15 项（需先启动 sidecar；真实拉模型、真实调用、批量任务闭环）
python tests/test_e2e.py

# 前端类型检查 + 生产构建
cd apps/web && npm run build
```

sidecar 运行只需 `fastapi / uvicorn / httpx` 三个纯 Python 包：Casdoor 令牌校验不强制 `PyJWT`/`cryptography`，缺失时自动走纯标准库 RS256 实现，双平台包无需携带加密二进制。

---

## 目录

```
apps/sidecar/   Python FastAPI 分层服务（数据库 / 网关 / 引擎 / 计费）
apps/web/       React 19 + TS + Vite 前端
apps/desktop/   Tauri 2 Rust 壳 + 打包配置
resources/      平台规格、提示词模板、i18n（从原项目保留的抽象资产）
scripts/        双平台构建 / 开发 / 签名脚本
tests/          地基自测 + 端到端 HTTP 验证（零凭据）
docs/           详细技术设计（ER、接口契约、状态机、里程碑…）
```

---

## 安全与合规

- 本仓库**不含任何明文密码 / API Key**；凭据通过环境变量或系统钥匙串注入
- `.env`、`.venv`、`*.db`、`output/`、`logs/` 已在 `.gitignore` 中排除
- 本许可证属「源码可见的非商业许可」，非 OSI 认证开源许可证；如需严格合规的双许可方案见 `docs/00-技术设计总览.md`
- 衍生作品必须显著署名 CanvasX / yuguding / 仓库地址
