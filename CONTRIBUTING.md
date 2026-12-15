# 贡献指南

## 前提

- 阅读并接受 `LICENSE`：本仓库为**个人免费、禁止商业用途**的源码可见许可
- 你提交的任何代码将成为衍生作品，须保持相同许可证开源并署名 CanvasX / DingYuChun
- 请勿提交任何真实凭据（API Key、密码、token、cookie）

## 开发约定

| 层 | 规范 |
|---|---|
| Python sidecar | Python 3.13，分层 `db / auth / gateway / engine / billing / api`，类型标注，单一职责 |
| 前端 | React 19 + TypeScript strict，组件按 `pages / components / api / store` 组织 |
| 桌面壳 | Tauri 2，Rust 端只做进程管理与系统能力，不写业务逻辑 |
| 数据库 | 所有 schema 变更写入 `apps/sidecar/canvasx/db/schema.sql`，禁止运行时隐式建表 |
| 凭据 | 只用环境变量 / 系统钥匙串；`.env` 永不提交 |
| 文档 | 功能变更同步 `docs/`；**整数版升级（V1.0→V2.0，V1.01 不算）必须更新 `docs/13-操作手册.md`**，构建前 `scripts/sync-manual.mjs` 会同步进应用内《一分钟上手指南》 |
| 图标 | 应用图标由 `scripts/make-circular-icon.py` 生成（圆形）；方形母版保留为 `icon-square.png` |

## 提交流程

1. 从 `main` 建分支；2. 小步提交；3. 附 `docs/` 相应更新；4. PR 描述验收方式。

## 安全披露

发现凭据泄露或鉴权缺陷，请**不要公开提 Issue**，直接通过组织主页联系维护者。
