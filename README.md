[![官方网站](https://img.shields.io/badge/官方网站-ugooto.cn-blue?style=flat-square)](https://www.ugooto.cn/)
[![AI 模型](https://img.shields.io/badge/AI%20Models-300%2B-orange?style=flat-square)](https://api.ugooto-ai.com)
[![发布](https://img.shields.io/github/v/release/UGooTo/CanvasX?style=flat-square)](https://github.com/UGooTo/CanvasX/releases)
[![最后提交](https://img.shields.io/github/last-commit/UGooTo/CanvasX?style=flat-square)](https://github.com/UGooTo/CanvasX/commits/main)
[![问题](https://img.shields.io/github/issues/UGooTo/CanvasX?style=flat-square)](https://github.com/UGooTo/CanvasX/issues)
[![M8ven Verified](https://m8ven.ai/badge/mcp/jayibidi-ugaeo-xaryjk?variant=verified&v=6f7b963ab366917f644f86148e2414d1)](https://m8ven.ai/mcp/jayibidi-ugaeo-xaryjk?s=readme)
[![官网](https://img.shields.io/badge/Official%20Website-ugooto.cn-blue?style=for-the-badge)](https://www.ugooto.cn/)
# CanvasX · 安装与部署说明

> **开源免费** · 电商批量产品图 / 详情图生成 · 本地桌面工作台（Tauri 2 + Python sidecar）
>
> 版本基线：**v1.0.4 正式版 · 鱼骨无限画布全能版** · 平台：Windows x64 / macOS（Apple Silicon + Intel）/ Linux x64
>
> 本文件只讲**安装、升级、卸载、排障与开发环境**。功能怎么用见 [`docs/13-操作手册.md`](docs/13-操作手册.md)。

---

## 1. 它是什么

CanvasX 是一个**装在本机的桌面应用**：

- 界面与画布在本地（Tauri + WebView2），不依赖浏览器、不开命令行黑窗；
- 模型调用由本地 sidecar（Python FastAPI，仅监听 `127.0.0.1`）统一转发到算力池；
- 账号（可选）走 Casdoor OIDC；不配置云端账本时自动进入本机模式，免登录可用；
- 图片、画布、任务数据全部落在本机 `%APPDATA%\CanvasX`，不上传第三方。

主要能力：**AI 对话中心**（文本对话 / 图片生成 / 批量生图，支持附件分析、贴纸/电商/跨境三专家、通用技能；协同蓝色「＋」菜单带灰线分组）、**红绿书爆款图文**（主题 → 可编辑大纲 → 封面优先并发生成 3:4 图文 → 发布文案 → 一键发射画布）、**批量任务台**（工作区二级栏：**电商批量图** / **贴纸图定制**；贴纸图定制：参考图 + 可增删装饰元素 → 圆形/方形模糊背景标准贴纸图（1–10 或自定义 1–100）→ 手动确认 → 场景数量、适用场景与物料材质（历史标签、后台对话模型静默理解）、图3/图4 规格尺寸与设计语言 → 模糊背景主图 + 场景贴图 → 卡片算力消耗 / 四步回退 / 带日期 ZIP 与文件夹（自选路径）/ 画布 / Temu 直发定制提示；全链路执行 **省算力标准 v1**）、无限画布（节点连线编排、生成历史与复现、回收站多选 / 清理所选 / 全部清理）、素材库（本地 + 在线）、多平台图片规格（8 平台 17 条）。

**v1.0.4 注册/登录窗口修复**：
- 修复 API 设置里点击注册后窗口白屏且关不掉：限制为在 Windows 下同步命令于主线程创建 WebView 导致死锁，改为异步命令创建内置注册/登录窗口；窗口直达 `https://api.ugooto-ai.com/console`，右下角常驻「↻ 刷新」「控制台」按钮。
- 注册区右侧改为两个按钮：「注册/登录」（应用内弹窗）与「去控制台操作」（默认浏览器打开 `https://api.ugooto-ai.com`）。

**v1.0.3 仅头图批量 + 头图即下**：
- 贴纸图定制「选稿及套图规划」每张设计稿卡片新增「**下载**」按钮（预览 / 下载 / 重绘）：生成完头图即可直接下载该款标准贴纸头图（模糊背景 800×800 PNG）到本机「下载」文件夹并提示路径，后面的场景套图流程不变。
- 对话批量任务「场景图数量」支持填 **0** = **仅批量生成贴纸头图**：不生成模糊背景主图副本 / 图3 / 图4 / 场景图，只导出每款头图 + manifest（`mode: head_only`）；卡片中适用场景、应用物料 / 材质、图3 / 图4 规格四个场景参数自动置灰不可改；自然语言「只要头图 / 不要场景图」等价于填 0；预估调用量、对话确认回复与文档同步提示「仅头图」。

**v1.0.2 对话批量任务**：
- 对话「＋」菜单在「选择本地文件夹」下方新增「**添加批量任务 ›**」二级菜单，自动列出批量任务台工作区模块（电商批量图 / 贴纸图定制…），后续新增模块自动同步。
- **贴纸图定制 · 对话批量自动工作流**：上传 `.txt` / `.md` 清单（一行一个主题，最多 500 行）→ 对话参数确认卡（每主题设计稿数 1–3 默认 1、场景图默认 5、适用场景、物料材质、图3/图4 规格、品类/装饰元素多选自定义、形状、语言、保存目录默认「下载」文件夹，可自选）→ 支持自然语言修改与「确认开始」短句触发 → 后台逐主题自动完成设计稿→自动全选→模糊背景主图+图3/图4 必备标注+场景图→按主题导出本地目录（图片 + manifest + run-summary）；运行卡实时进度、取消、失败重试（只补跑失败项）、应用重启后继续生成、打开输出文件夹。
- 新增 `docs/17-对话批量任务-开发方案.md`；操作手册与 README 同步（含 0.6 对话批量任务、3.6 章节与 FAQ）。

**v1.0.1 修复增强**：
- 修复贴纸图定制生图 `size` 报错：上游请求 `1024×1024`（满足最小面积 921600 像素），本地压回成品 `800×800`；第 2 步批量场景图同步生效。
- 标准设计图数量默认改为 **1 张**；目标品类支持**多选 / 自定义增删 / 本地记忆**；输入页生成按钮固定右下角。
- **第 1 张主图改为模糊背景（非纯白底）**：优先复用第一步模糊背景设计稿，旧纯白底/缺失时本地 Pillow 以标贴主色生成虚化渐变 + 散景背景再居中合成，零额外算力。\n- **图3 / 图4 必备规格标注图**：始终生成（只选 3 张场景也包含）并先于其他场景并行完成；主体占画面约 3/5，数量在上居中、尺寸在下居中，超大粗体 + 强对比色块标签；所有图片禁止「AI生成」字样与水印（提示词 + `watermark=false`）；设计图按当前时节与任务哈希自动轮换潮流风格/材质质感方向。
- API 设置注册区右侧按钮「注册/登录」在应用内打开无头极简注册登录窗口（直达 `https://api.ugooto-ai.com/console`，窗口右下角带「↻ 刷新」「控制台」小工具条）；「去控制台操作」用默认浏览器打开 `https://api.ugooto-ai.com`。

**v1.0.0 正式版更新**：
- **品牌升级**：窗口标题 `CanvasX · 无限画布UGT | 所有AI创作入口 | 开源免费 | 纯本地 | 从词到图到片到剧全链路 | 实体经济AI场景应用 | 新电商-新媒体-影视传媒-平面设计-新一代创作入口`；侧栏副标题 `鱼骨无限画布全能版`。
- **界面精修**：对话中心「＋」改协同蓝色微 3D；下拉菜单与专家/技能二级菜单新增灰色分隔线；明亮模式左侧导航字重与对比度增强；回收站支持多选、全选、清理所选与全部清理（同步移除文档与封面）。
- **贴纸图定制**：全局 800×800；第一步生成模糊虚化背景标准贴纸图；第二步新增图3 / 图4 规格尺寸与「画面中文字 + 设计语言」；「适用场景」「应用物料 / 材质 / 材料」更名；参考图拼版缓存、母版单次编码复用、智能质检仅图3/图4 不自动重绘（详见 `docs/16` 第 12 节）。
- **许可协议**：著作权人 `DingYuChun（丁玉春）`，安装页标题 14pt / 正文 11pt。
- 操作手册与安装包同步至 v1.0.0；详细变更见 `CHANGELOG.md`。

---

## 2. 系统要求

| 项 | 要求 |
|---|---|
| 操作系统 | Windows 10 1809+ / 11（x64）；macOS 11+（Apple Silicon / Intel）；Linux x64（主流发行版） |
| 运行库 | WebView2 Runtime（Windows，Win11 自带）；macOS / Linux 用系统 WebView |
| 内存 | 最低 4 GB，建议 8 GB（批量出图与画布同时开） |
| 磁盘 | 程序约 150 MB；素材按实际图片占用增长，建议预留 2 GB |
| 网络 | 首次拉模型目录、生成图片需要联网；断网可打开已有画布与素材 |
| 权限 | Windows 普通用户即可安装（安装向导可选「仅为我安装」或「所有用户」） |

> 不需要预装 Python、Node.js 或任何运行环境 —— sidecar 已用 PyInstaller 打包成**自包含单文件程序**（`canvasx-sidecar`）随安装包分发。

---

## 3. 安装

### 3.1 获取安装包

按平台从 GitHub Releases 取对应产物：

| 平台 | 产物 |
|---|---|
| Windows x64 | `CanvasX_<版本>_x64-setup.exe`（NSIS 安装向导，含 MultiUser 安装模式 + 许可协议 + 品牌横幅） |
| macOS（Apple Silicon / Intel） | `CanvasX_<版本>_aarch64.dmg` / `CanvasX_<版本>_x64.dmg`（ad-hoc 签名） |
| Linux x64 | `CanvasX_<版本>_amd64.deb` / `.AppImage` |

**务必核对 SHA256**（防下载损坏 / 被替换）——版本记录中的 SHA256 即为正确值，或对 Windows 安装包用：

```powershell
certutil -hashfile CanvasX_<版本>_x64-setup.exe SHA256
```

不一致就重新下载，不要安装。

### 3.2 安装（Windows）

1. 双击 `CanvasX_<版本>_x64-setup.exe`。
2. 若弹出 SmartScreen「Windows 已保护你的电脑」：点「更多信息」→「仍要运行」。安装包未做商业代码签名，属正常提示。
3. 选择语言（简体中文 / English）。
4. 阅读并接受许可协议（源码可见的非商业许可，详见第 9 节）。
5. 选择安装模式：
   - **仅为我安装**（默认，无需管理员权限，装在 `%LOCALAPPDATA%\Programs\CanvasX`）；
   - **为所有用户安装**（需管理员，装在 `Program Files\CanvasX`）。
6. 选择开始菜单文件夹（默认 `CanvasX`），点「安装」。
7. 完成后可直接勾选启动。

### 3.3 安装（macOS）

1. 打开 `CanvasX_<版本>_*.dmg`，把 `CanvasX` 拖入「应用程序」。
2. 首次打开若提示「无法验证开发者」：右键（或 Ctrl+点击）应用图标 →「打开」→ 再点「打开」。安装包用 ad-hoc 签名（未公证），属预期提示。
3. sidecar 首次启动需 3–8 秒（自包含程序解压启动），顶栏状态点变绿即就绪。

### 3.4 安装（Linux）

1. `.deb`：`sudo dpkg -i CanvasX_<版本>_amd64.deb`（依赖 WebKitGTK，发行版一般自带）。
2. `.AppImage`：`chmod +x CanvasX_<版本>_amd64.AppImage && ./CanvasX_<版本>_amd64.AppImage`。

### 3.5 首次启动

1. 双击 CanvasX（Windows/macOS）或运行 AppImage。
2. 窗口打开后，顶栏状态点应为绿色并显示「就绪」。首次启动 sidecar 需要 2–5 秒，若显示「未就绪」见第 7 节。
3. 打开「设置 → API Key」，粘贴你的算力池 Key（必填，否则无法拉模型与出图），保存后模型列表会自动刷新。
4. 回到「批量任务台」或「＋ 新对话」，即可开始使用。
5. 随时点左下角 **《一分钟上手指南》** 打开操作手册。

> API Key 只保存在本机、不写入日志：v0.1.32 起 Windows 用系统 DPAPI 加密保存到 `%APPDATA%\CanvasX\byok.dat`，**更新 / 重启后自动恢复、无需重填**；在「设置 → API Key」点「清除」即可删除本机 Key。

---

## 4. 数据放在哪

| 路径 | 内容 |
|---|---|
| `%APPDATA%\CanvasX\canvasx.db` | SQLite 数据库（任务、用量、素材索引、设置） |
| `%APPDATA%\CanvasX\canvases.json` | 画布索引（标题、分组、体积、封面更新时间） |
| `%APPDATA%\CanvasX\canvas-<id>.json` | 单张画布完整文档（节点、连线、viewpoint、生成记录） |
| `%APPDATA%\CanvasX\canvas-<id>.cover` | 画布封面缩略图（dataURL） |
| `%APPDATA%\CanvasX\assets\` | 上传/生成的素材文件 |
| `%APPDATA%\CanvasX\output\` | 导出产物 |
| `%APPDATA%\CanvasX\sidecar.log` | 后端运行日志（排障第一入口） |
| `%APPDATA%\CanvasX\byok.dat` | API Key 的 DPAPI 加密密文（仅当前 Windows 用户可解密） |

**备份**：退出应用后，整目录复制即为完整备份（含画布、素材、设置）。恢复时整目录覆盖回原位。

**迁移到另一台机器**：复制整个 `CanvasX` 目录到新机器的同位置即可；`byok.dat` 与当前 Windows 用户绑定，换机后 API Key 需重新填写。

---

## 5. 升级

- **自动更新（v0.1.29+）**：应用启动约 4 秒后静默检查 GitHub Release 的 `latest.json`，发现新版本弹窗确认 → 下载并校验 minisign 签名 → 安装并重启；也可在「设置 → 更多设置 → 版本更新 · 检查更新」手动检查。更新只替换程序文件，`%APPDATA%\CanvasX` 数据与 API Key 保留。
- 直接运行新版本安装包覆盖安装，**数据不丢**（数据在 `%APPDATA%`，卸载不删）。
- Windows 安装前会自动结束残留的 sidecar 进程（`canvasx-sidecar.exe`），避免旧版文件占用导致覆盖失败。
- 覆盖安装后首次启动会做一次数据库结构补齐（只增表，不改旧表）。
- 想保留旧版回退：安装前把整个 `CanvasX` 数据目录复制一份即可。

---

## 6. 卸载

- **Windows**：设置 → 应用 → CanvasX → 卸载；或开始菜单 `CanvasX` 文件夹中的卸载入口。
- **macOS**：把「应用程序」里的 `CanvasX` 拖入废纸篓。
- **Linux**：`sudo dpkg -r canvasx`（deb）。

说明：

- 卸载只移除**程序文件**，`%APPDATA%\CanvasX`（Windows）/ `~/Library/Application Support/CanvasX`（macOS）/ `~/.local/share/CanvasX`（Linux）里的画布、素材、设置**默认保留**。
- 如需彻底清除：卸载后手动删除上述数据目录（此操作不可恢复，建议先备份）。
- 若卸载时报「文件被占用」，通常是 sidecar 尚未退出；等 10 秒重试，或任务管理器结束 `canvasx-sidecar.exe` 后再卸载。

---

## 7. 常见问题

| 现象 | 原因 | 处理 |
|---|---|---|
| 顶栏红点「未就绪」 | sidecar 未起来 / 端口占用 / 被安全软件拦截 | 看 `%APPDATA%\CanvasX\sidecar.log` 末尾；关闭安全软件对 `canvasx-sidecar` 的拦截；重开应用 |
| 提示「请用 CanvasX 桌面应用打开」 | 用浏览器直接开了前端 | 必须从桌面应用启动 |
| 安装时提示文件被占用 | 旧版 sidecar 未退出 | 任务管理器结束 `canvasx-sidecar.exe`，或重启后重装 |
| 模型列表为空 | 未填 Key / 网络不通 / Key 失效 | 设置里重填 Key；确认可访问 `api.ugooto-ai.com` |
| 生成一直「排队中」 | 上游任务排队或异步未返回 | 等 10 分钟自动超时；可用任务队列里取消后重试 |
| 画布缩略图不显示 | 保存时导出快照失败 | 不影响数据；重新保存一次即可生成封面 |
| 中文乱码 / 界面英文 | 语言设置 | 设置 → 语言，切换后重启界面 |
| 杀毒软件报毒 | 未签名 exe + 本地起子进程 | 加白名单；核对 SHA256 确认来源 |
| 检查更新失败 / 下载失败 | 访问不到 GitHub 或 `latest.json` 未发布 | 确认可访问 GitHub Releases；也可直接到 Release 页手动下载新安装包覆盖安装 |

> 注：v0.1.22 及更早版本 sidecar 是「随包 Python 解释器」，在未装 Python / VC 运行库的干净机器上可能报「后端未就绪（os error 10061）」。v0.1.23 起 sidecar 已用 PyInstaller 打包为**自包含单文件程序**，彻底解决此问题，无需再预装任何运行环境。

日志排查顺序：`sidecar.log` → 数据目录下 `canvasx.db`（可用任意 SQLite 工具只读查看）→ 应用内「设置 → 说明」。

---

## 8. 开发环境（源码运行）

### 8.1 依赖

- Node.js 20+
- Rust stable + VS Build Tools（MSVC，Windows）
- Python 3.13（仅开发态；发布时用 PyInstaller 打成自包含单文件，不再复制解释器）
- WebView2 Runtime（Windows）

### 8.2 一键启动（Windows）

```powershell
powershell -ExecutionPolicy Bypass -File scripts/dev.ps1
```

脚本会：建 venv 并装 sidecar 依赖 → 后台以无窗口方式起 sidecar（127.0.0.1:8787）→ 启动前端 dev server。

### 8.3 手动启动（三终端）

```bash
# 1) 后端
cd apps/sidecar
python -m venv .venv && .venv/Scripts/pip install -r requirements.txt pyinstaller
set CANVASX_DEV_MODE=1 && python run.py

# 2) 前端
cd apps/web
npm install && npm run dev

# 3) 桌面壳
cd apps/desktop
npm install && npm run tauri dev
```

CSP 已放行 `127.0.0.1:8787` 与 `1420`；不要把 sidecar 暴露到 `0.0.0.0`。

### 8.4 构建安装包

```powershell
powershell -ExecutionPolicy Bypass -File scripts/build-windows.ps1
```

流程：构建前端 → PyInstaller 打包 sidecar 为 `canvasx-sidecar.exe`（`apps/sidecar/canvasx-sidecar.spec`）→ 复制进 `runtime/` → `tauri build --bundles nsis` → 产物在
`apps/desktop/src-tauri/target/release/bundle/nsis/CanvasX_<版本>_x64-setup.exe`。

发版前版本号必须同步：`apps/desktop/src-tauri/tauri.conf.json`、`apps/desktop/package.json`、`apps/web/package.json`、`Cargo.toml`（以及 `apps/sidecar/canvasx/config.py` 的 `APP_VERSION`）。

> 本地构建提示：`bundle.createUpdaterArtifacts=true` 时需要先设置 `TAURI_SIGNING_PRIVATE_KEY`（`~/.tauri/canvasx.key` 的内容）与 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`（无密码留空）；建议同时设置 `RUST_MIN_STACK=134217728`（避免 fat LTO 下 rustc 崩溃）。安装包与 updater `.sig` 位于 `apps/desktop/src-tauri/target/release/bundle/nsis/`；完整本地流程：前端构建 → PyInstaller 打包 sidecar → 复制进 `runtime/` → Tauri NSIS 打包。

**日常发布走 CI，不本地构建**。GitHub Actions（`.github/workflows/release.yml`）在 push `v*` tag（或手动 `workflow_dispatch`）时，三平台并行构建：

- Windows x64：PyInstaller sidecar + Tauri NSIS（`CanvasX_<版本>_x64-setup.exe`）
- macOS（Apple Silicon + Intel）：PyInstaller sidecar（ad-hoc 签名）+ Tauri DMG，应用本体用 `codesign --sign -` 做 ad-hoc 签名
- Linux x64：PyInstaller sidecar + Tauri deb / AppImage

tag 触发时自动创建/更新对应 Release 并上传各平台产物与 updater `.sig`。仓库 Secrets 配置 `TAURI_SIGNING_PRIVATE_KEY`（私钥，无密码时密码可留空）后，三平台会同时产出 updater 签名；未配置时工作流会自动关闭 updater 产物，保证安装包仍能构建成功。

### 8.5 自测

```bash
python tests/test_groundwork.py     # 地基 12 项（无需网络/凭据）
python tests/test_redbook.py        # 红绿书数据层+大纲 58 项（离线，mock 网关）
python tests/test_redbook_p2.py     # 红绿书生成编排 41 项（离线，mock 网关）
python tests/test_label.py          # 标贴套图全流程 65 项（离线，mock 网关）
python tests/test_e2e.py            # 端到端 15 项（需先起 sidecar）
cd apps/web && npm run build        # 类型检查 + 生产构建
```

---

## 9. 许可与署名

- 许可：`LICENSE` —— 个人免费使用，**禁止商业用途**；衍生作品须保持开源并注明来源；商用需书面授权。
- 作者：DingYuChun · 仓库：https://github.com/UGooTo/CanvasX
- 版权：Copyright © 2026 DingYuChun（丁玉春）
- 平台图片规格数据查自各平台 2026 年公开规则，**上线前请以平台官方最新规则复核**。

---

## 10. 目录速览（源码）

```
apps/sidecar/   Python FastAPI：路由 / 网关 / 任务引擎 / 计费 / 数据库
apps/web/       React 19 + TS + Vite：批量台 / 画布 / 素材 / 设置
apps/desktop/   Tauri 2 壳 + 打包配置（NSIS / 图标 / 安装钩子）
resources/      平台规格、提示词模板、在线目录、i18n
scripts/        开发启动 / 双平台构建 / 品牌资产生成
tests/          地基自测 + 端到端验证
docs/           设计文档（含 12-插件落地方案、13-操作手册）
release/        已构建的安装包（不入库）
```

---

## 11. 版本记录与产物

| 版本 | 主要变化 | 产物 |
|---|---|---|
| **1.0.4** | **修复注册/登录内置窗口白屏关不掉**（WebView2 创建改异步命令）；窗口右下角常驻「↻ 刷新」「控制台」；API 设置注册区改双按钮「注册/登录」（应用内直达 `api.ugooto-ai.com/console`）与「去控制台操作」（默认浏览器 `api.ugooto-ai.com`） | `CanvasX_1.0.4_x64-setup.exe` + `.sig`、macOS `.dmg` / `.app.tar.gz`（x64 + arm64）、Linux `.deb` / `.AppImage` + `latest.json` |
| **1.0.3** | **头图即下 + 对话批量仅头图**：选稿卡片新增头图「下载」；对话批量场景图数量支持 0（仅头图，场景参数置灰，只导出头图 + manifest） | `CanvasX_1.0.3_x64-setup.exe` + `.sig`（本地测试包，并入 1.0.4） |
| **1.0.2** | **对话「＋」添加批量任务 + 贴纸图定制对话批量自动工作流**（工作区模块自动同步；txt/md 清单对话确认参数 → 批量生成导出本地） | GitHub Release `v1.0.2`（Windows/Linux 资产 + `latest.json`） |
| **1.0.1** | **1.0 正式版修复增强**：修复上游生图 size 最小面积（请求 1024 → 输出 800）；标准设计图默认 1 张；目标品类多选/自定义增删；生成按钮右下角；应用内极简注册登录窗口（api.ugooto-ai.com/login） | `CanvasX_1.0.1_x64-setup.exe` + `.sig`（本地测试包，待确认后发布 GitHub） |
| 1.0.0 | 品牌升级（窗口标题 / 鱼骨无限画布全能版）；协同蓝「＋」、下拉菜单灰线、明亮导航增强、回收站多选与全部清理；贴纸图定制省算力标准 v1；许可协议作者中文名与 14/11pt；手册与 README 同步 | 草稿（由 1.0.1 替代发布） |
| 0.1.40 | 贴纸图定制省算力标准 v1（参考图单主图 512px、多参考拼版缓存、母版一次编码复用、智能质检仅图3/4 不自动重绘、提示词压缩、线程池并发） | 本地构建未推送（并入 1.0.0） |
| 0.1.39 | 全局 800×800 生图、差异化记忆、模糊背景标准贴纸图、图3/图4 规格尺寸、标签更名、悬浮栏穿透修复 | 本地构建未推送（并入 1.0.0） |
| 0.1.38 | 贴纸图定制：逐张算力消耗、四步回退与覆盖重绘、ZIP/文件夹双导出（自选路径+日期命名）、场景/材料历史标签、过程直播、装饰元素自定义增删、圆形/方形形状；安装许可协议字号缩小（首屏 6 行+） | `CanvasX_0.1.38_x64-setup.exe` + `.sig`（本地构建，未推送 GitHub） |
| 0.1.37 | 贴纸图定制流程升级：标准贴纸图（欧美装饰元素/数量 1–10+自定义）、手动确认后填写场景与载体（静默调用对话模型理解）、场景数 3–10+自定义、Temu 草稿箱预留接口+卖家后台小按钮；修复工作区栏与页面间距 | `CanvasX_0.1.37_x64-setup.exe` + `.sig`（本地构建，未推送 GitHub） |
| 0.1.36 | 批量任务台工作区二级栏（**电商批量图 / 贴纸图定制**，可扩展）；贴纸图定制设计稿数量改为 1–10 张点选；修复「＋ 新建」无反应；明亮模式聊天窗口视觉修复 | `CanvasX_0.1.36_x64-setup.exe` + `.sig`（本地构建，未推送 GitHub） |
| 0.1.35 | **标贴套图工作台**（批量任务台样式二：参考图→N 款设计稿→选稿→白底主图+场景贴图→ZIP/画布）；VIP 移入设置；＋菜单「添加本地文件」；默认窗口 1680×1060 | `CanvasX_0.1.35_x64-setup.exe` + `.sig`（本地构建，未推送 GitHub） |
| 0.1.34 | 三类模型默认绑定（deepseek-v4.1-flash-1214 / doubao-seedream-5-5-261028 / wan3.0-video）；主导航调整并改用书本图标；对话中心「＋」按钮微 3D 与专家/技能二级菜单；专家/技能徽章显示中文名 | `CanvasX_0.1.34_x64-setup.exe` + `.sig`（本地构建，未推送 GitHub） |
| 0.1.33 | **红绿书爆款图文生成器**（RedInk 技术流复刻：可编辑大纲、封面优先并发生图、Style Bible、发布文案、单页重绘/取消/恢复、画布批量投放）+ 内嵌手册新增红绿书章节 | `CanvasX_0.1.33_x64-setup.exe` + `.sig`（本地构建，未推送 GitHub） |
| 0.1.32 | API Key 本地 DPAPI 加密持久化（更新/重启免重填） | `CanvasX_0.1.32_x64-setup.exe` + `.sig` + `latest.json`（三平台 CI 构建） |
| 0.1.31 | 修复模型拉取为空；检查更新改系统对话框 + 手动下载兜底 | `CanvasX_0.1.31_x64-setup.exe` |
| 0.1.30 | 模型按官方定价目录精确分类（对话 146 / 图像 48 / 音视频 73） | `CanvasX_0.1.30_x64-setup.exe` |
| 0.1.29 | Tauri 2 GitHub Release 自动更新（签名 + `latest.json`）；模型三类分组 | `CanvasX_0.1.29_x64-setup.exe` + `.sig` |
| 0.1.23 | sidecar 改 PyInstaller 自包含单文件（修复 10061）+ AI 对话中心收尾（结果卡三键/参考图套图/上下文滑动窗口/结果缓存/省钱助手/30 天清理）+ macOS/Linux 构建 | Windows/macOS/Linux 三平台 |
| 0.1.22 | AI 对话中心 P3–P5：附件分析 + 图片生成 + 批量生图 | `CanvasX_0.1.22_x64-setup.exe` |
| 0.1.10 | 插件 P0（协议/校验/存储）+ 许可字体排版 + 指南按钮 | `release/CanvasX_0.1.10_x64-setup.exe` |

完整变更见 [`CHANGELOG.md`](CHANGELOG.md)。

🤝 **联系我们**
*   **邮箱**：dyc@ugooto.cn
*   **Phoen**：190 06600 5584
*   **WeChat**：yuguding
*   
🤝 **联系我们**
*   **邮箱**：dyc@ugooto.cn
*   **Phoen**：190 06600 5584
*   **WeChat**：yuguding
  
**个人号**

<img src="https://image.zhongzhuan.chat/2026/09/7b00b5226149.png" width="320" />

**加入技术交流群**

<img src="https://chn.picui.cn/15274/2026/12/28/6b31443e5f584.png" width="320" />

*   商务合作与技术交流，欢迎提交 Issues 或通过官网联系我们。
