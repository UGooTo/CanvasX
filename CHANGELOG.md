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
- 地基自测 12 项 + 端到端 15 项 + 前端 `tsc/vite build` 全部通过
- 零加密二进制依赖：纯标准库 RS256 验签（PyJWT 可选优先）
- 修复：便携 Python 的 `sys.path` 兜底、pythonw 无控制台 stdio 兜底、
  `bundle.resources` 打包完整 Python runtime、SQLite 参数序列化

> 未完成：完整 `tauri build` / 签名公证（需证书与 Rust 首次编译）；
> `.github/workflows/release.yml` 因凭据缺 `workflow` scope 未推送，配置存于 `ci/release.yml`，
> 需按 `docs/05-双平台打包.md` 手动启用。

> 未改动：原项目任何代码；Casdoor 现有 5 个应用配置。
