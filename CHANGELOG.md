# Changelog

## 0.1.0 (2026-12-10) — 地基跑通

- 建立 CanvasX 工程（作者 yuguding），开源仓库 https://github.com/UGooTo/CanvasX
- 技术选型定稿：Tauri 2 (Rust) + React 19 + TS + Python 3.13 sidecar + SQLite(WAL)
- Casdoor：新建 `canvasx-desktop` Desktop 应用（PKCE / `tokenEndpointAuthMethod=none`）
- 统一模型网关：实测中转站 286 个模型、9 大协议族，落地能力路由 + 适配器
- 持久化任务状态机、批量任务台、钱包镜像与用量计量、中转站解锁码（PBKDF2）
- 8 个电商平台规格预设与提示词模板迁移
- 详细技术设计文档（ER / 接口契约 / 状态机 / 目录 / 打包 / 里程碑）
- 端到端跑通：sidecar 启动 → 模型目录 → 真实调用 → 任务状态流转

> 未改动：原项目任何代码；Casdoor 现有 5 个应用配置。
