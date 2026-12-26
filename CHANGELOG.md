# Changelog

## 1.0.4 (2026-12-26) — 修复注册/登录内置窗口白屏关不掉 + 注册区双按钮改版

- **修复白屏/关不掉（根因）**：`cx_open_auth_window` 原为同步命令（在 Windows 主线程执行），内部 `WebviewWindowBuilder::build()` 会阻塞等待主线程消息循环创建 WebView2 → 死锁，窗口空白且无法关闭。改为 `async fn`（在异步线程执行，创建请求回到主线程处理），输入框/注册页均可正常加载与关闭；默认直达改为 `https://api.ugooto-ai.com/console`。
- **窗口内刷新**：新建内置窗口时通过 `initialization_script` 注入右下角悬浮工具条（不依赖页面 CSP、随每次导航自动挂载）：「↻ 刷新」`location.reload()`、「控制台」返回 `https://api.ugooto-ai.com/console`。
- **设置页注册区改版**：去掉右侧 `api.ugooto-ai.com/login ↗` 文字链接；右侧改为上下两个按钮——「**注册/登录**」（应用内弹出注册登录页，失败自动回退系统浏览器并提示）、「**去控制台操作**」（默认浏览器打开 `https://api.ugooto-ai.com`）；左侧标题改为「还没有 API Key？」并保留操作步骤说明。
- **文档**：`docs/13-操作手册.md` 第 3.1 节与 FAQ 同步并同步应用内 `manual.md`；README 增加 v1.0.4 说明。
- **发布构建**：`release/CanvasX_1.0.4_x64-setup.exe`（39.43 MiB，41,344,856 字节，SHA256 `b15c8da718a1f4000fa8f40394563992bfde5a2a65f634c048b705b5f4ef1e51`）+ `.sig` + `latest.json`（GitHub Release `v1.0.4`）；macOS（x64 / arm64 `.dmg`、`.app.tar.gz` + `.sig`）与 Linux（`.deb`、`.AppImage` + `.sig`）由 CI `CanvasX Release`（run 51974961940）补构建，经新增的 `Publish Release Assets` 工作流补传到同一 Release。

## 1.0.3 (2026-12-26) — 头图即下 / 对话批量仅头图模式（场景图数量 = 0）

- **批量任务台「选稿及套图规划」头图下载**：每张已生成标准设计图卡片的操作行新增「**下载**」（预览 / 下载 / 重绘）；点击调用 `labelApi.assetData` + `cx_export_file` 直接把该款标准贴纸头图（模糊背景 800×800 PNG）保存到本机「下载」文件夹，文件名 `label-head-<任务号>-<序号>-<YYMMDD-HHmm>.png`，顶部提示完整路径；下载中按钮防重复点击；后面的场景图生成、确认选稿、套图导出流程完全不变。
- **对话批量任务 · 仅头图模式**：`LabelBatchDraft.sceneCount` 范围扩为 **0–30**（`chatbatch/modules/label.py` 校验、`public_meta.limits.sceneCount.min=0`、`extract.py` 白名单说明与规则同步）；`sceneCount = 0` 时 `run_item` 在设计稿全部生成并自动全选后**跳过套图渲染**（不生成模糊背景主图副本 / 图3 / 图4 / 场景图，零额外生图调用），直接调用新增的 `exporter.export_heads_to_dir` 导出每款头图 `NN_标题_head_日期.png` + `manifest.json`（`mode: head_only`）；label_job 保持 `review` 阶段、`scene_count=0`，可在批量任务台历史里继续手动选稿配场景。
- **参数确认卡**：场景图数量输入框 `min=0`；填 0 时「适用场景 / 应用物料 / 材质 / 材料 / 图3规格尺寸 / 图4规格尺寸」四个场景字段自动置灰禁用（`.auto-field.off`，暗/亮模式同步），提示「0 = 仅批量生成贴纸头图；不生成场景图 / 图3 / 图4，下方场景参数已停用」；预估区、已完成卡摘要、运行提示与自然语言提示同步改为仅头图口径（每主题 = 设计稿数 × 1 次生图调用）。
- **对话与摘要**：自然语言「只要头图 / 只生成头图 / 不要场景图 / 场景图 0 张」→ `sceneCount=0`；变更回显「场景图数量：0（仅生成头图，不生成场景图）」；确认开始回复追加「本次仅生成贴纸头图（不生成场景图）」。
- **文档与手册**：更新 `docs/13-操作手册.md`（0.5 / 0.6 / 3.6 / 第 4 节选稿页 / FAQ）并同步应用内 `manual.md`；`docs/17`、README 同步仅头图与头图下载说明。
- **测试**：`tests/test_chat_batch.py` 扩充至 58 项全过（含仅头图模式：校验允许 0、拒绝 -1/31、自然语言「只要头图」→ 0、2 主题 × 2 款仅头图完整跑批只导出头图 + manifest、仅 4 次生图调用、无场景图记录）；`tests/test_label.py` 163 项全过。
- **本地构建（未推送 GitHub，等待实机验收）**：`release/CanvasX_1.0.3_x64-setup.exe`（39.43 MiB，41,343,633 字节，SHA256 `1822a4e46fca1a687ef068e7e1021630faf5b7158f0d7ac934b60c5140c41227`）+ `.sig`；sidecar 冒烟返回 `limits.sceneCount = {min:0,max:30}` 与仅头图说明。

## 1.0.2 (2026-12-26) — 对话「添加批量任务」/ 贴纸图定制对话批量自动工作流

- **对话「＋」菜单**：在「选择本地文件夹」下方新增「添加批量任务 ›」二级菜单；条目来自共享工作区注册表 `apps/web/src/batch/workspaces.tsx`（批量任务台与＋菜单共用），以后新增工作区模块自动同步；后端 `/api/chat/batch/modules` 标注支持的模块，未支持模块置灰「即将支持」。
- **对话批量任务框架**（`apps/sidecar/canvasx/chatbatch/`）：新增 `chat_auto_tasks / chat_batch_runs / chat_batch_items / chat_batch_events` 4 张表；通用模块协议 `ChatBatchModule`、清单解析 `parser.py`、运行调度 `runner.py`、自然语言抽取 `extract.py`、业务服务 `service.py`、API `api/chat_batch.py`；主程序注册路由并在启动时 `recover_runs()`。
- **贴纸图定制模块**：`modules/label.py` 复用 label 编排/存储/导出：每主题自动建任务 → 设计稿 → 自动全选 → 渲染（模糊背景主图 + 图3/图4 必备规格标注 + 其他场景）→ 导出本地目录；沿用省算力标准 v1、差异化记忆、潮流自动轮换、智能质检与 watermark=false；`label/exporter.py` 抽出共用导出逻辑（ZIP/文件夹导出行为不变）。
- **清单解析**：`.txt` / `.md` 一行一主题；UTF-8/UTF-16 BOM/GB18030；跳过空行、`#` 标题、代码围栏、`//` 与 `<!-- -->` 注释；去 `- ` / `1. ` 等列表前缀；精确去重；最多 500 行、单行 ≤120 字、≤2MB；错误带行号中文提示。
- **参数确认卡**：每主题设计稿 1–3（默认 1）、场景图 1–30（默认 5，生效张数含图3/图4 至少 2 张）、适用场景、物料材质、图3/图4 规格、目标品类/装饰元素多选+自定义、形状、语言、补充要求、并发 1–3（默认 1）；**保存目录默认本机「下载」文件夹**（`Downloads`），可调系统文件夹选择框或用默认；卡片实时显示预计生图调用量（>1000 提醒）；可解除任务。
- **对话内确认**：待确认阶段 `/chat/stream` 拦截，短句「确认开始/开始生成」直接启动，「取消/解除任务」放弃；其余自然语言交给当前对话模型做严格 JSON 白名单抽取并更新卡片、回显变更；未绑定对话模型时回退卡片手动编辑；运行中可回复「取消」中止，也能正常问进度（零算力状态注入）。
- **运行卡与本地导出**：生成 `auto_run` 消息，运行卡 1.8s 轮询显示进度条、成功/失败/进行中/等待、逐主题状态与错误、取消生成、重试失败/取消项（只补跑未成功项）、打开输出文件夹（Rust 新命令 `cx_open_folder`）；输出 `<保存目录>/CanvasX-贴纸图批量-YYMMDD-xxxx/NNN_主题/图片+manifest.json` + 根目录 `run-summary.json/csv`，重名加 `-2`；应用重启中断自动标为 `paused` 可继续生成；全局同一时间只允许 1 个批量 run。
- **文档**：更新 `docs/13-操作手册.md`（0.6 对话批量任务、3.2 菜单 6 项、3.6 章节、10.1 FAQ、修正残留「白底主图」为「模糊背景主图」）并同步应用内 `manual.md`；README 增加 v1.0.2 说明；新增 `docs/17-对话批量任务-开发方案.md`。
- **测试**：新增 `tests/test_chat_batch.py` 45 项全过（模块/解析/绑定/校验/自然语言抽取/3 主题完整跑批导出/失败继续与重试/对话确认/取消/恢复/解绑）；全部 17 个离线单测文件通过；前端 build、`cargo check` 通过。
- **发布**：`release/CanvasX_1.0.2_x64-setup.exe`（39.42 MiB，41,339,032 字节，SHA256 `cca435fc6ee7248353d25f85fad4af9bba88168a46184bd9196b920fa9fc90ed`）+ `.sig`；已推送 main、打 tag `v1.0.2`、发布 Release 并更新 `latest.json`。

## 1.0.1 (2026-12-25) — 生图尺寸修复 / 默认 1 张 / 目标品类多选自定义 / 按钮右置 / 应用内注册登录窗口

- **生图 `size` 报错修复（关键）**：上游要求「图像面积至少 921600 像素」，800×800（640000）被拒。改为请求端传 `1024x1024`（满足 ≥921600），拿到结果后本地 `normalize_output` 居中压回 **800×800**；设计贴纸头图、单张/批量场景图、单张重绘全链路统一（第 2 步批量生图同步修复）。`meta.costPolicy` 新增 `imageRequestSize`，输入页提示同步。
- **默认标准设计图 1 张**：`LabelJobIn.designCount`、`meta.defaults.designCount`、DB 默认值、前端 fallback/草稿默认均改为 **1**；下拉仍可选 1–10 或自定义 1–100。
- **目标品类多选 + 自定义增删**：输入页目标品类改为与装饰元素一致的标签库（默认 8 个内置品类，可多选、`×` 删除、自定义添加、恢复默认、本地持久化）；后端 `label_jobs.categories_json` 持久化（旧库自动迁移），`category` 取首个内置品类作为场景库主类目，自定义品类原样进入规划 / 设计 / 场景理解提示词；任务序列化返回 `categories`。
- **生成按钮右下角**：输入页底部操作栏补齐 `.lb-footbar-inner` 与占位，摘要左侧、操作按钮固定整个 UI 右下角；不再因缺少 flex 容器堆叠到左下。
- **API 设置「点此注册」**：链接指向 `https://api.ugooto-ai.com/login`，点击在应用内打开极简注册/登录窗口（Rust 命令 `cx_open_auth_window`，WebView 直接加载远程页，无浏览器地址栏 / 工具栏，右上角仅系统标准最小化 / 最大化还原 / 关闭；重复点击聚焦已有窗口；桌面端失败才回退系统浏览器）。
- **通用生图兜底**：网关层 `gateway/image_sizes.py` 自动把低于最小面积（<921600）的请求按原宽高比放大后提交；批量任务落盘时再压回平台目标规格（`PostProcessor.persist_images`），保证其它批量生图同样不再触发 size 错误。
- **第 1 张主图改为模糊背景（非纯白底）**：`orchestrator._compose_white` 优先复用第一步生成的标准设计图（模型已含虚化氛围背景，`media.is_white_background` 检测旧纯白底）；缺失或纯白底时用 `media.compose_blur_bg` 本地以标贴主色生成虚化渐变 + 柔和散景并居中合成；卡片 / 事件 / 导出 / 手册文案统一改为「模糊背景主图」。
- **状态：本地测试包，暂不发布 GitHub（等待用户全量测试确认）。**
- **去除「AI生成」字样**：设计图 / 场景图 / 质检提示词统一禁止「AI生成」「AI 生成」、平台角标与水印；所有生图请求参数新增 `watermark: false`（网关 `OpenAIImageAdapter` 透传）。
- **图3 / 图4 必备规格标注图（优先于其他场景）**：场景总数 = max(2, 所选场景数)；前 2 张固定为图3（`fig3Spec`）与图4（`fig4Spec`）规格标注图（基于品类预设载体，不占用用户指定场景），以独立角色 `role=fig3/fig4` 落库；渲染时先并行完成图3/图4（`gather`）再并行生成其余场景；单款 3 张场景也必含两张；智能质检按角色触发（不再依赖序号）；前端卡片徽章/标题与导出/手册同步。
- **图3 / 图4 强对比构图**：主体标贴严格占画面约 3/5（60%）居中略偏上；数量文字在上方左右居中、尺寸文字在下方左右居中；超大粗体（约 12% / 10% 画面高）+ 高饱和实色胶囊/标注条 + 反色文字或亮色大字 + 深色厚描边，强烈色彩反差、一眼可读；禁止与主体重叠、禁止低对比半透明。
- **风格自动潮流轮换**：新增 14 组潮流方向（新中式、静奢极简、复古药剂师、北欧 Hygge、Cottagecore、多巴胺、Y2K、暗黑学院、北欧小森林、Riso 孔版、日系手账、海岸复古、节庆暖调等），按「当前时节 + 日期 + 任务 id/主题 + 款式序号」哈希自动轮换并注入设计提示词（含材质/色彩/字体/质感要求，同批各款不同、每批自动变化）。
- **测试**：`tests/test_label.py` 163 项通过；全部单测与构建通过。
- **本地构建（未推送 GitHub）**：`release/CanvasX_1.0.1_x64-setup.exe`（39.35 MiB，41,266,365 字节，SHA256 `f1f8b3867f0cb25b8a2dab66ac09244e9c8ed3c4dbc49fcd4950b579384d2d7a`）+ `.sig`。

## 1.0.0 (2026-12-24) — 正式版：品牌升级 / 界面细节精修 / 回收站批量清理 / 省算力标准 v1 固化 / 许可协议

- **品牌升级**：窗口标题改为「CanvasX · 无限画布UGT | 所有AI创作入口 | 开源免费 | 纯本地 | 从词到图到片到剧全链路 | 实体经济AI场景应用 | 新电商-新媒体-影视传媒-平面设计-新一代创作入口」；侧栏副标题「本地电商出图工作台」改为「鱼骨无限画布全能版」；页面 title、安装描述、服务健康接口版本与作者（`DingYuChun（丁玉春）`）同步，正式版本号 **1.0.0**。
- **对话中心「＋」按钮**：由醒目红色改为协同主题蓝色渐变 + 微 3D 高光 / 投影 / 按压下沉（暗黑与明亮模式同步）。
- **下拉菜单分隔线**：「＋」主菜单 5 项之间及专家 / 技能二级菜单条目之间新增灰色细线分隔；`添加本地文件` / `选择本地文件夹`、专家 / 技能、历史对话分组清晰。
- **明亮模式左侧导航**：导航项与分组标题加深、加粗、微增字号，悬停 / 选中对比度与图标清晰度提升。
- **全部画布 · 回收站**：新增「多选」模式（卡片勾选 / 全选 / 取消全选 / 清理所选（N））与「全部清理」按钮，二次确认后批量彻底清理；后端新增 `POST /api/canvases/trash/clear`（`ids` 缺省=全部，仅作用于已删除画布），彻底删除同步移除画布文档与封面文件（单删同步修复封面清理）。
- **许可协议**：著作权人改为 `DingYuChun（丁玉春）`；安装页标题 14pt（`\fs28`）、正文 11pt（`\fs22`），适配安装向导首屏阅读。
- **贴纸图定制 · 省算力标准 v1**（0.1.40 内测转正）：全局 800×800、主参考单图 512px、多参考拼版分析并缓存、母版每款单次编码复用、智能质检仅图3/图4且不自动重绘、场景理解复用、单款跳过变体规划、结构化短提示词、Pillow 线程池与并发 3；`meta.costPolicy` 与输入页展示。
- **文档**：更新《一分钟上手指南》（`docs/13` 同步进应用内 `manual.md`）与 `README.md` 至 v1.0.0；新增 `tests/test_trash.py` 覆盖回收站多选清理与版本接口。
- **本地构建（已发布 GitHub）**：`release/CanvasX_1.0.0_x64-setup.exe`（39.34 MiB，41,249,908 字节，SHA256 `dc4173f4e8f374f33a104d5197da8801fde4a78b349005f70b249484ead5e6a1`）+ `.sig`。

## 0.1.40 (2026-12-24) — 省算力标准 v1：贴纸图生成链路全量降本增效（核心固化）

把「少调用、少传图、少重绘、可复用」固化为贴纸图定制的核心标准（`label/cost_policy.py`，并通过 `/api/label/meta.costPolicy` 暴露、输入页展示）：

- **参考图输入预算（图像 token 最大降幅 ~94%）**：设计稿生图不再直传最多 4 张 1024px 参考图，只直传 **1 张 512px 主参考**（`directRefImages=1`，JPEG 质量自适应 ≤360KB）；其余参考图由本地 2×2 拼版成 **1 张 640px 拼版图**，只做一次视觉风格分析。
- **参考图风格摘要持久化缓存**：新增 `label_ref_cache` 表，同一批参考图 + 同一视觉模型的风格摘要跨任务、跨重启零算力复用（`GET` 命中不再调用视觉模型）。
- **母版参考一次编码复用**：每款设计稿的透明母版只编码一次低分辨率 data URL（512px / ≤420KB），复用给该款全部场景图，不再每张场景重复读盘、重采样与 JPEG 编码；场景数据块输入像素面积降低 ~59%。
- **级联智能质检（VLM 质检调用 -60%，最坏生图调用 -50%）**：常规场景只做本地 Pillow 零算力校验（可解码、尺寸、非纯色/空白）；视觉模型仅对带强制文字标注的 **图3 / 图4** 触发（`CANVASX_LABEL_QA_MODE=smart|all|off` 可调）；**质检不通过不再自动重绘**（消除最坏 2 倍生图突刺），问题以「QA 提示」展示，由用户决定是否单张重绘。
- **质检输入极限压缩**：视觉质检输入母版 384px / 场景 512px（原 640 / 768），进一步降低 VLM 图像 token。
- **对话规划省算力**：`scene_guide` 后台理解结果在场景/物料未变化时复用（`scene_guide_reused` 事件）；`designCount=1` 时跳过多余的变体规划对话调用，直接用确定性变体并保留历史记忆。
- **提示词压缩与结构化**：设计图 / 场景图 / 变体规划 / 场景规划 / 场景理解 / 质检提示词统一改为紧凑结构化短句（保留差异化记忆、模糊背景、图3/4 规格标注等全部硬约束），记忆清单按维度限额裁短，减少输入 token 与注意力稀释。
- **多线程与并发**：母版提取、白底合成、参考拼版、本地校验等 Pillow 处理改走 `asyncio.to_thread` 线程池，不阻塞事件循环；全局生图并发默认由 2 提到 3（`CANVASX_LABEL_CONCURRENCY` 可覆盖 1–6）。
- **稳定性**：场景失败保留已落盘资产；本地图片校验兜底损坏 / 空白图；新增省算力专项测试（拼版尺寸、单图直传、缓存命中、母版复用、场景理解复用、单款跳过规划、智能质检）。
- **测试**：`tests/test_label.py` 137 项全通过；仓库全部单测（chat / label / redbook / groundwork / plugins 等）通过；`npm --prefix apps/web run build` 通过。
- **本地构建（未推送 GitHub / 未更新 latest.json）**：`release/CanvasX_0.1.40_x64-setup.exe`（39.34 MiB，41,252,158 字节，SHA256 `d00acf0d1f8c78d7c9d8001770478420a3edcd7313950e66f8d6dc1c2bdeecdb`）+ `.sig`。

## 0.1.39 (2026-12-24) — 全局 800×800 生图 / 差异化记忆 / 模糊背景标准图 / 图3图4规格标注 / 悬浮栏修复

- **全局 800×800 P 分辨率**：贴纸图定制全部模型生图（设计贴纸头图、场景套图）统一请求 `800x800`，母版提取 800×800、白底主图本地合成 800×800、元数据仅提供 800×800（旧草稿历史尺寸自动归一）。
- **差异化记忆（避免同质化）**：设计稿记忆扩展至往期款名 / 主体元素 / 构图 / 纸张 / 字体 / 标贴文字，并注入每张设计图生图提示词（含同批次其他款）；场景规划记忆往期已完成场景名 / key / 载体 / 镜头，近期已用预设自动降级为「新视角」变体，同批次多款之间也共享场景记忆；场景规格文本进入提示词。
- **第一步 · 模糊背景标准贴纸图**：`design_image_prompt.md` 改为非纯白的柔和虚化主题氛围背景（模糊色块 / 散景 bokeh，无清晰物体与道具），标贴居中约 86% 并与背景分离；设计稿卡片与预览改为展示完整模糊背景图，母版按中心 84% 裁切提取（圆形 / 方形遮罩保持透明底）。输入页文案同步。
- **第二步 · 图3 / 图4 规格尺寸与设计语言**：选稿页新增「图3规格尺寸请填入：」「图4规格尺寸请填入：」两个编辑框，默认 `48 Pcs ；1.8inch 4.5cm` / `96 Pcs ；1.8inch 4.5cm`；场景第 3、4 张自动追加「画面中文字 + 设计语言」提示词：两段文字逐字准确，上方胶囊毛玻璃色块 + 反色文字标注，下方尺寸标注条（细线 / 刻度 / 端点 + 文字），均压在主体之上并与背景分离；字段落库 `fig3_spec` / `fig4_spec` 并进入导出 manifest（旧库自动迁移）。
- **文案更名**：第二步「场景提示词（手动输入）」→「适用场景（手动输入）」；「应用场景 / 材料（手动输入）」→「应用物料 / 材质 / 材料（手动输入）」；后台/规划提示词同步更名。点击「发送到 Temu 草稿箱」提示改为「Temu自动直发接口需单独定制，请联系平台微信号【yuguding】申请之」（面板说明同步）。
- **滚动悬浮栏穿透修复**：批量任务台内容区去除外层内边距，`工作区` 二级栏粘性顶栏实底紧贴内容顶部，滚动时不再露出下方标题文字；第二步底部「确认设计图并生成场景套图」操作栏改为固定悬浮于窗口底部（左让位侧栏、实底 + 顶边线 + 阴影），并预留等高占位，滚动内容不再从下方穿透。
- **测试**：`tests/test_label.py` 119 项全通过（新增 800 尺寸、模糊母版裁切、设计/场景记忆去重、图3/图4 规格提示词、Temu 文案断言）。
- **本地构建（未推送 GitHub / 未更新 latest.json）**：`release/CanvasX_0.1.39_x64-setup.exe`（39.33 MiB，41,240,538 字节，SHA256 `5438e8874e189c30242806d1bc6049300efb607dd12fc166f6786d8c5139a9f2`）+ `.sig`。

## 0.1.38 (2026-12-24) — 算力透明 / 四步回退 / 双导出 / 历史标签 / 过程直播 / 自定义装饰与形状

- **逐张算力消耗**：图像适配器解析上游 usage（tokens / 平台计费字段），编排器每次生图累计写入 `label_designs.usage_json` / `label_images.usage_json`（旧库自动补列）；卡片显示 `已消耗 ✧ …`（平台计费优先，其次 tokens / 次数，悬停看明细），任务头部显示累计消耗；白底主图标注「本地合成 · 不耗算力」。
- **四步可回退**：步骤更名 **设计贴纸头图 → 选稿及套图规划 → 套图生成 → 审核导图**；顶部已完成步骤可点击回退，各页提供「← 上一步」。新增 `POST /api/label/jobs/{id}/revise` 支持回退到第一步修改输入并以原任务 ID 重新生成；`RenderIn.resetExisting` 支持修改场景设置后覆盖重绘已有套图。
- **导出升级**：ZIP 与文件夹双导出，均弹出系统对话框自选保存路径；文件名 / 文件夹名与每张图片带日期码（`YYMMDD`，如 `261224`）；新增 `GET /jobs/{id}/export-folder` 与 Rust 命令 `cx_write_file` / `cx_export_folder`。
- **场景 / 材料历史标签**：确认设计图页手动输入场景提示词与应用场景/材料；失焦或提交后自动记住最近文字（最多 12 条、去重、可点选免输入、右上角 × 删除、本地持久化）。
- **过程直播**：编排器补充风格分析 / 变体规划 / 场景规划 / 后台理解 / 白底合成 / 场景生图等过程事件；前端轮询事件流展示阶段步骤 + 时间戳日志 + 动画点 + 卡片流光，避免误以为卡死。
- **装饰元素可自定义增删 & 形状**：默认 10 个装饰元素（花纹/权杖/飞鸟/皇冠/月桂叶/盾徽/藤蔓/星芒/太阳纹/羽饰），支持输入自定义元素、单个删除、恢复默认，本地持久化；后端接受自定义元素并注入提示词；新增 **方形贴纸（备选，默认圆形）**，提示词与母版提取（方形直角透明底 / 圆形椭圆）同步适配。
- **安装许可协议**：`icons/nsis/LICENSE.rtf` 标题 15pt、正文 12pt（初次过小后回调），安装页清晰易读。
- **文档与测试**：`docs/13`、内嵌手册、`docs/16`、README 同步；`tests/test_label.py` 105 项通过（新增用量、回退 revise、覆盖重绘、日期导出/文件夹、方形母版、自定义装饰元素用例）。
- **验证**：`test_label` 105 项通过；回归 `test_redbook` 58 通过；`npm --prefix apps/web run build`（tsc + vite）通过；打包 sidecar 冒烟通过（shapes 含 square、装饰元素 10、非法形状 400、方形 + 自定义元素校验、usage 列迁移）。
- **发布构建**：`release/CanvasX_0.1.38_x64-setup.exe`（39.32 MiB，41,230,263 字节，SHA256 `bfc90677ff187ed68ca4e4f6021e3543888b1efea9be186e3e441e819f0661ae`）+ `.sig`；已推送 main、打 tag `v0.1.38` 并更新 `latest.json`。

## 0.1.37 (2026-12-23) — 贴纸图定制流程升级（标准贴纸图 / 场景与载体理解 / Temu 草稿箱预留）

- **界面间距**：批量任务台全宽工作区栏与下方内容区留白加大（`.batch-body` padding-top 22 → 34px；贴纸页右侧栏 sticky 偏移同步），不再贴在一起。
- **第一步 · 标准贴纸图**
  - 提示词强化「纯净圆形标贴 + 纯白背景、无场景/道具/阴影/样机」。
  - 新增 `resources/label/motifs.json` 10 个欧美常用装饰元素（欧式花纹 / 权杖 / 飞鸟 / 皇冠 / 月桂叶 / 盾徽 / 藤蔓 / 星芒 / 太阳纹 / 羽饰），输入页多选按钮，写入设计图提示词前；`label_jobs.motifs_json` 持久化。
  - 标准设计图数量改为下拉 1–10 张 + 「自定义数量…」1–100 张；旧草稿自动收敛 1–100；后端 `designCount` 校验 1–100、规划器同步 clamp。
- **第二步 · 确认设计图与场景设置**
  - 选稿页改为「确认用于场景」手动确认；场景数量与要求从输入页移到确认页：场景图数量下拉 3–10 张 + 自定义 1–30 张/款；新增「场景提示词」（客厅/书房/办公室…）与「应用场景 / 载体」（贴杯子/书本/信封/礼品盒/牛皮纸袋…）。
  - 提交渲染时携带 `sceneCount/scenePrompt/applyScene` 落库（`label_jobs.scene_prompt/apply_scene`）；渲染前 `planner.plan_scene_guidance()` **静默调用当前对话模型**（沿用新对话文本模型绑定）把场景+载体整理为场景指南（`scene_guide_json`，记账不外显），再按指南规划场景并注入生图提示词（用户指定场景优先为首场景，其余补齐）。
  - 场景规划兜底支持 >5 张：用户指定场景 + 品类预设 + 自动扩展变体（最多 30 张），不再受内置 5 场景限制；场景页/审核页展示场景要求摘要。
- **Temu 对接预留**
  - 新增 `label/integrations.py` 与 `POST /api/label/jobs/{id}/temu-draft`；`/api/label/meta` 返回 `integrations.temu`。
  - 未配置网关时返回「接口已预留」提示与卖家后台地址；配置 `CANVASX_TEMU_API_URL`（可选 `CANVASX_TEMU_API_TOKEN` / `CANVASX_TEMU_MODE=api|mcp`）后可把任务与套图清单 POST 到 API / MCP 网关写入草稿箱。
  - 审核页新增 Temu 面板：「📤 发送到 Temu 草稿箱」+ 小按钮「打开 Temu 卖家后台 ↗」（`https://seller.temu.com/`）。
- **数据迁移**：`connection.init_db()` 为已有库自动 `ALTER TABLE label_jobs` 增补 `motifs_json/scene_prompt/apply_scene/scene_guide_json`。
- **文档与测试**：`docs/13`（0.5、4.5、FAQ）、内嵌手册、`docs/16`、README 同步；`tests/test_label.py` 84 项全通过（含装饰元素、数量边界、自定义场景/后台理解/Temu 预留断言）。
- **验证**：`test_label` 84 项全通过；回归 `test_redbook` 58、`test_redbook_p2` 41、`test_groundwork` 12 通过；`npm --prefix apps/web run build`（tsc + vite）通过；打包 sidecar 冒烟通过（meta motifs/limits/temu、designCount 101 与 sceneCount 31 → 422）。
- **本地构建（未推送 GitHub / 未更新 latest.json）**：`release/CanvasX_0.1.37_x64-setup.exe`（39.30 MiB，41,212,008 字节，SHA256 `ef3589f50f82755ca91c477e7e4c42bab96c668358639d1849f0137318278bf4`）+ `.sig`。

## 0.1.36 (2026-12-23) — 批量任务台工作区栏重构 + 贴纸图定制数量/新建修复 + 明亮模式聊天窗口修复

- **批量任务台工作区二级栏（全新 UI）**：顶栏「批量任务台 · 本地环境就绪 · 本机模式」保持不动，下方新增全宽第二栏（左侧 `WORKSPACE / 工作区` 标识 + 卡片式标签，带图标块、主标题、说明副标题、选中态高亮与底部指示条）；原「通用批量 / 标贴套图」更名为 **「电商批量图 / 贴纸图定制」**。配置数组 `WORKSPACE_TABS` 驱动，后续新功能只需在右侧追加；选择结果持久化到 `localStorage`。
- **贴纸图定制 · 设计稿数量 1–10 张**：原 2–20 滑杆改为 1–10 张直接点选（默认 10），底部摘要与按钮实时显示当前张数；后端 `LabelJobIn.designCount` 校验改为 `1..10`，规划器同步 clamp，旧本地草稿自动收敛到 1–10；测试补充 1 / 10 合法与 0 / 11 拒绝用例。
- **修复贴纸图定制「＋ 新建」无反应**：原实现重新读取本地草稿导致在输入页点击看不到变化；现改为清空草稿、加载空白默认表单并提示「已新建空白任务…」，从选稿/审核页点击也会正确进入空白输入页（历史任务与「返回当前任务」不受影响）。
- **明亮模式聊天窗口视觉修复**：`chat.css` 误用不存在的 `--card` / `--border` 变量导致回退成暗色，已统一改用 `--panel` / `--line` / `--bg`；修复 AI 气泡、输入框、工具按钮、下拉框、＋菜单/二级菜单、专家与技能徽章、错误气泡、历史抽屉在明亮主题下的对比度与悬停态；补充明亮主题专属阴影与遮罩。
- **手册与文档**：`docs/13-操作手册.md`（及内嵌《一分钟上手指南》）同步工作区栏命名、1–10 张选择与 FAQ；`docs/16`、README 同步。
- **验证**：`test_label` 68 项全通过；`npm --prefix apps/web run build`（tsc + vite）通过；打包 sidecar 冒烟与本地安装包 0.1.36 见下。
- **本地构建（未推送 GitHub / 未更新 latest.json）**：`release/CanvasX_0.1.36_x64-setup.exe`（39.28 MiB，41,188,364 字节，SHA256 `c89d101e3dea461f4148abbb38fc7ca41202365f9015b395b6896322e11e1abf`）+ `CanvasX_0.1.36_x64-setup.exe.sig`；打包 sidecar 冒烟通过（health / label meta / designCount 0、11 → 422 / 1 通过校验）。

## 0.1.35 (2026-12-23) — 标贴套图工作台（批量任务台 · 样式二）+ 三项交互微调

- **标贴套图工作台（docs/16）**：面向不干胶圆标商家的固定流水线「参考标贴图 → N 款设计稿变体 → 选稿 → 每款 1 张白底主图 + 4–5 张场景贴图 → 审核导出」。
  - 后端新增 4 表：`label_jobs / label_designs / label_images / label_events`；`apps/sidecar/canvasx/label/`（models / parser / prompts / store / media / planner / orchestrator）；`/api/label/*` 接口（meta、jobs CRUD、cancel、events、designs 选稿/单款重绘、render、单张重绘、ZIP export）。
  - 变体规划：CHAT（可选 Vision 读参考图风格）+ 规则兜底；按主体元素/构图/纸张/字体轴差异化，注入同品类历史已用款名/元素避免同质化；无参考图也可生成。
  - 设计稿生成：`UnifiedGateway(IMAGE_SYNC)` 带参考图生成，并发默认 2（`CANVASX_LABEL_CONCURRENCY`），失败隔离/取消/中断恢复；Pillow 提取圆形透明底母版（1024 PNG）。
  - 白底主图：本地确定性合成（纯白四角、标贴居中占 78%、默认 1600×1600），**不改文字、零算力**；支持 1080/2048 与单张重绘。
  - 场景匹配：Chat 规划 4–5 个互补场景（核心使用/收纳陈列/礼品包装/生活方式/零售季节）+ 8 品类内置场景库兜底（香料、咖啡茶饮、烘焙、护肤、香薰、文具、手工礼品、通用）；以母版为参考 AI 贴标生成；可选 Vision 质检（不通过带问题自动重绘 1 次并保留 QA 提示）。
  - 前端：`BatchBoard` 顶部「通用批量 / 标贴套图」切换；`apps/web/src/label/*` 四阶段工作台（输入与参考图、设计稿选稿、套图进度、审核导出）+ 历史任务抽屉；灯箱、单张重绘、下载、打包 ZIP、发射画布（按款序批量投放）；新增 `GET /api/assets/{id}/thumb` 缩略图缓存供网格快速加载。
  - 资源：`resources/label/` 5 个提示词模板 + `variant_axes.json` + `scene_presets.json`。
- **交互微调**：
  - 主导航移除「VIP 与积分」，移入「设置 → VIP 与积分」（位于「账号」之后）。
  - 对话中心 ＋ 菜单「添加文件」改为「添加本地文件」。
  - 应用默认启动窗口尺寸调整为 1680×1060。
- **操作手册**：`docs/13` 新增 4.5 标贴套图章节并同步内嵌手册；README 同步能力/自测/版本记录。
- **验证**：`test_label` 65 项全通过；回归 `test_redbook` 58、`test_redbook_p2` 41、`test_groundwork` 12、`test_chat_p1` 14、`test_chat_p45` 15、`test_plugins_p4` 16、`test_plugins_p5` 44；前端 `tsc --noEmit + vite build` 通过；打包 sidecar 冒烟（健康、`/api/label/meta`、无 Key 503、四张 label 表）通过。
- **本地构建（未推送 GitHub / 未更新 latest.json）**：`release/CanvasX_0.1.35_x64-setup.exe`（39.28 MiB，41,187,261 字节，SHA256 `791d0cffc1428de60447613fbfe47493b536f5879e47e95a3cdb399f4bdc8df5`）+ `.sig`。真实生图模型 E2E 需安装后用有效 API Key 走查。

## 0.1.34 (2026-12-23) — 模型默认绑定 + 导航/对话中心体验微调

- **模型列表默认绑定**：`SettingsPanel` 增加 `DEFAULT_MODELS`（对话 `deepseek-v4.1-flash-1214` / 图像 `doubao-seedream-5-5-261028` / 音视频 `wan3.0-video`）。拉取模型后若对应类别尚未绑定且目录中存在该模型，自动预选并静默保存；已有绑定保持不变，目录中不存在则留空。
- **主导航**：顺序调整为「新对话 → 全部画布 → 批量任务台 → 红绿书爆款」；红绿书入口图标改为书本样式 `📖`。
- **AI 对话中心「＋」按钮与菜单**：
  - 「＋」按钮加大加粗并改为微 3D 立体样式（渐变高光 + 内阴影 + 投影 + 按压下沉）。
  - 菜单项修正为「添加文件 / 选择本地文件夹 / 添加专家 / 添加技能 / 添加历史对话」；「添加专家」「添加技能」右侧显示箭头，点击在右侧展开二级菜单：专家含 贴纸设计专家 / 电商运营专家 / 跨境外贸专家，技能含 6 个通用技能（可多选、带勾选态与完成按钮）。
  - 选中专家 / 技能后，输入框下方徽章显示对应中文名称（专家如「贴纸设计专家」，技能多个用「、」连接），不再显示 `sticker-expert` 等英文 ID；点击徽章打开原选择器切换 / 取消的逻辑保持不变。
- **操作手册**：`docs/13-操作手册.md` 同步更新适用版本、模型默认绑定说明、导航顺序与「＋」菜单章节（并写入内嵌手册）。
- **验证**：`npm --prefix apps/web run build`（tsc + vite）通过；`test_groundwork` 12、`test_plugins_p4` 16、`test_redbook` 58 全通过。
- **本地构建（未推送 GitHub / 未更新 latest.json）**：`release/CanvasX_0.1.34_x64-setup.exe`（38.15 MiB，40,001,747 字节，SHA256 `95abd3ec6c27a11cc1dba22ebd0c6151f34ad1723a54ab992f9ffe7dd04fd780`）+ `CanvasX_0.1.34_x64-setup.exe.sig`。

## 0.1.33 (2026-12-23) — 红绿书爆款图文生成器（RedInk 技术流复刻）+ 画布批量投放

- **内置工作台（侧边栏「红绿书爆款」）**：五阶段流程「输入主题 → 确认大纲 → 生成图文 → 结果与发布 → 历史会话」。
  - 输入：主题（≤500 字）、页数 2–18、5 种视觉风格（清新治愈 / 极简杂志 / 杂志封面感 / 手账笔记 / 科技质感）、参考图最多 4 张（本地上传或资产库选择）、草稿本地保存。
  - 大纲：可编辑总标题/副标题/关键词与每页标题、副标题、页面文案、配图建议；增删页、上下移动、设为封面；700ms 防抖自动保存 + 串行队列 + 生成前强制落库；支持「重新生成大纲」。
  - 生成：封面优先生成并压缩 ≤200KB 作为其余页风格参考，内容页 `asyncio.Semaphore` 并行（默认 2，`CANVASX_REDBOOK_CONCURRENCY=1..4` 可配）；进度/失败隔离/取消（保留已完成页）；刷新或重启后中断页自动标记可重试；可选视觉 QA（绑定 vision 模型时）失败自动纠正重绘 1 次。
  - 结果：灯箱预览（← → / Esc）、单页重绘/重试/下载、全部重绘、生成未完成页；发布文案（3 组备选标题、正文、话题标签，逐项/一键复制）；风格设定（Style Bible）；「发射到画布」按页序 4 列落图片节点、全部选中并自动适配视口（旧单图加入画布逻辑不变）。
  - 历史会话抽屉：封面缩略图、阶段标签、恢复编辑、删除（不影响资产库与画布）。
- **后端**：新增 `redbook_sessions` / `redbook_pages` / `redbook_events` 三表（`IF NOT EXISTS`）与 `apps/sidecar/canvasx/redbook/`（models / parser / prompts / store / service / media / cache / orchestrator）；新增 `/api/redbook/*` 路由：
  - `GET /meta`（风格预设、页数范围）、`POST /sessions`、`GET /sessions`、`GET/PATCH/DELETE /sessions/{id}`、`GET /sessions/{id}/events`；
  - `POST /sessions/{id}/generate`、`POST /sessions/{id}/pages/{idx}/regenerate`、`POST /sessions/{id}/content`、`POST /sessions/{id}/cancel`、`POST /sessions/{id}/outline/retry`；
  - `GET/PATCH /sessions/{id}` 返回 `generating` / `contentRunning` 运行态；启动时 `recover_stale_sessions()` 清理中断任务。
  - 提示词与资源：`resources/redbook/` 6 个模板（大纲/文案/图片/短图片/Style Bible/QA）+ `patterns.json` 爆款模板 + `style_presets.json` 5 风格；沿用 `UnifiedGateway`（CHAT / IMAGE_SYNC）、资产库、`generation_cache` 7 天缓存与 `usage_records` 记账。
- **桌面/构建**：版本号统一 **0.1.33**（`tauri.conf.json` / `apps/desktop/package.json` / `apps/web/package.json` / `Cargo.toml` / `config.py APP_VERSION`）；`docs/13-操作手册.md` 新增「0.4 与 3.5 红绿书爆款图文」并同步到应用内嵌手册；README 版本记录与开发自测同步更新。
- **验证**：
  - 后端离线自测全通过：`test_groundwork` 12、`test_chat_p1` 14、`test_chat_p2` 14、`test_chat_p3` 12、`test_chat_p45` 15、`test_plugins*` 共 131、`test_redbook` 58、`test_redbook_p2` 41（0 失败）。
  - 前端 `npm --prefix apps/web run build`（tsc --noEmit + vite build）通过。
  - 打包 sidecar 启动冒烟通过：`/api/health`、`/api/redbook/meta`（5 风格）、无 Key 创建会话 503、资产上传/读取往返、三张红绿书表自动创建。
- **本地构建（未推送 GitHub / 未更新 latest.json）**：`release/CanvasX_0.1.33_x64-setup.exe`（38.15 MiB，40,000,466 字节，SHA256 `fa02f1847bb8b93051666479cf85b9814904a1611af6083479819e345fa88722`）+ `CanvasX_0.1.33_x64-setup.exe.sig`。
  - 说明：真实模型端到端验收（大纲/生图/重绘/发射画布实机流程）需在桌面端配置有效 API Key 后人工走查；GitHub tag / Release / CI 与 `release/latest.json` 维持 0.1.32 不变，待确认后再发布。

## 0.1.32 (2026-12-22) — API Key 本地加密持久化（更新/重启后免重填）

- 新增 `apps/sidecar/canvasx/secret.py`：Windows 用 DPAPI（`CryptProtectData`）加密保存 BYOK Key 到 `%APPDATA%\CanvasX\byok.dat`；明文只在进程内存，不落盘、不写日志。
- `main.py` 启动时 `load_byok` 自动恢复 Key（`st.byok_key` + `mode=byok`），因此**更新/重启后无需再填**，除非用户主动删除。
- `/settings/api`：保存时 `save_byok`，`api_key=""` 时 `delete_byok`；`/settings/credential` 同步持久化/清除；`stored` 文案改为「内存 + 本机 DPAPI 加密」。
- 前端：占位符改为「已配置 …（已安全保存在本机，更新后无需重填）」；`has_key` 时显示「清除」按钮，点击即删本机 Key。
- 验证：DPAPI 存取删单测通过（roundtrip/delete）；`py_compile` 通过。
- 发布：`release/CanvasX_0.1.32_x64-setup.exe`（38.07 MiB，SHA256 `89713d23c3a2ef99d8ef73cba3a952a2720cfff466d5c78955a23403734e7c1a`）+ `.sig` + `latest.json`。

## 0.1.31 (2026-12-22) — 修复模型拉取为空 + 检查更新交互

- 修复 `gateway/registry.list_models` 因异常编辑丢失条目构造导致 `/models` 恒返回空（前端“暂无模型”根因）；端到端验证分类对话/图像/音视频正确。
- 检查更新改用 `@tauri-apps/plugin-dialog` 系统对话框（替代会被 WebView2 吞掉的 `window.confirm`）；`update.ts` 返回结构化结果，成功/失败明确提示，失败时显示「前往下载页面手动更新」按钮。
- 发布：`CanvasX_0.1.31_x64-setup.exe`。

## 0.1.30 (2026-12-22) — 模型分类真正修复（按官方定价目录精确归类）

- 根因（0.1.29 截图仍错）：① 前端三个下拉共用「前 200 个全部模型」列表，未按分类过滤，deepseek 等才出现在音视频下拉；② 后端未采用官方定价目录的 `model_type` 作为分类源。
- 后端（`gateway/registry.py`）：`list_models` 拉取 `/api/pricing_new`，按 `model_name → model_type` 映射得到权威分类（**对话 146 / 图像 48 / 音视频 73**，与官网 ?category= 完全一致），带 10 分钟进程缓存；分类缺失时回退 `/v1/models` 字段；`capability_from_endpoints(..., category)` 据此判定能力。
- 前端（`SettingsPanel.tsx`）：按 `category` 分组为三个独立下拉，各只显示本类模型；移除 200 条截断；标题显示「对话 146 · 图像 48 · 音视频 73」；已绑定但不在本类时保留「（当前绑定）」选项。
- 验证：直接调用 `_pricing_category_map` 实测 274 条 / 146-48-73；`deepseek-v4.1-flash-1214→对话(chat)`、`doubao-seedream-3-0-t2i-250415→图像(image_sync)`、`gpt-image-2.6-flare→图像`、`kling-video→音视频(video_async)`；并对 274 条做 tags/端点交叉核查，仅 6 条边界项（模板/音色/音效/上传），均属对应类。
- 发布：`release/CanvasX_0.1.30_x64-setup.exe`（37.98 MiB，39,826,792 B，SHA256 `75018bbd13db884333ab436e80e10a816d49325340cec4d9a73988d6ecf72c1e`）+ `.sig` + `latest.json`。
- 更新失败说明：「Could not fetch a valid release JSON from the remote」= GitHub 尚无 Release（`releases/latest/download/latest.json` 实测 404）；需发布 `v0.1.30` 并上传 exe + latest.json。

## 0.1.29 (2026-12-22) — GitHub Release 自动更新 + 模型分类修复（三类/顺序/按 category）

- **自动更新（Tauri 2 官方 updater，GitHub Release 驱动）**：
  - 插件：`tauri-plugin-updater 2.14.1` + `tauri-plugin-process 2.4.0`；`Cargo.toml`/`lib.rs` 注册；capabilities 加 `updater:default`、`process:allow-restart`。
  - 配置：`bundle.createUpdaterArtifacts: true`；`plugins.updater.pubkey`（minisign 公钥）+ `endpoints: ["https://github.com/UGooTo/CanvasX/releases/latest/download/latest.json"]`。
  - 签名密钥：私钥在本机 `C:\Users\jayib\.tauri\canvasx.key`（无密码；构建时 `TAURI_SIGNING_PRIVATE_KEY` 传入），公钥已写入配置；**丢失私钥将无法再发更新**。
  - 前端：`apps/web/src/update.ts` —— 启动 4s 后静默 `check()`，有新版本弹确认 → `downloadAndInstall()` → `relaunch()`；设置 → 更多设置新增「版本更新 · 检查更新」手动按钮。更新只替换程序目录，`%APPDATA%\CanvasX`（数据库/API Key 绑定/voice-cache）与本地资源全部保留。
  - 发布脚本：`scripts/make-latest-json.mjs <version>` 读取 `CanvasX_<v>_x64-setup.exe.sig` 生成 `release/latest.json`（windows-x86_64 → signature + GitHub Release 下载 URL）。
  - 实测：构建产出 `CanvasX_0.1.29_x64-setup.exe.sig`；`latest.json` 签名与 `.sig` 一致；桌面 exe 内嵌公钥与 `latest.json` 端点；前端产物含更新文案。
- **模型分类修复**：
  - 前端（`SettingsPanel.tsx`）：四类 → 三类，顺序 **对话模型 → 图像模型 → 音视频模型**；移除「视频模型」；`prefs.ts` 文案同步（生图→图像 / 聊天→对话 / 视频→音视频）。
  - 后端（`gateway/registry.py`）：`capability_from_endpoints(model_type, endpoints, category)` 新增 `category` 参数并**优先按 category 分类**（`图像`→image_sync、`对话`→chat、`音视频`→按端点细分 video_async/audio；category 为空回退旧逻辑）；`ModelSpec` 增加 `category`；`model_catalog` 增 `category` 列；`/models` 支持 `category=` 过滤并返回 `categories`；`BindingsIn` 去掉 `video`，`_bindings()` 将旧 `model.video` 并入 `vision`，保存时清理 `model.video`。
  - 迁移（`db/connection.py`）：`init_db()` 用 `PRAGMA table_info` 检查，缺列则 `ALTER TABLE model_catalog ADD COLUMN category`（旧库实测通过）。
  - 校验：分类单测 5/5（category 图像/对话/音视频+video/speech、空 category 回退）；旧库启动迁移后 `category` 列存在、服务正常。
- 发布：`release/CanvasX_0.1.29_x64-setup.exe`（37.98 MiB），38,822,560 B，SHA256 `42645dd3ae98dad66536616b99ecbb802d53fe62ea93a926625d0ea4ac33abca`；同目录 `CanvasX_0.1.29_x64-setup.exe.sig`、`latest.json`。
- **启用自动更新需在 GitHub 建 Release `v0.1.29`**，上传 `CanvasX_0.1.29_x64-setup.exe` 与 `latest.json`（`latest.json` 里的下载 URL 指向该 Release）。当前用户装的 0.1.28 无 updater，需手动装一次 0.1.29，之后自动更新生效。

## 0.1.28 (2026-12-16) — 音色库扩到 79 条（中文全量按需拉取）+ 菜单/文案微调

- **音色库方案 B（按需拉取 + 本地缓存，所有中文音色）**：保留原有 15 条离线 Edge 音色不动，新增导入脚本 `scripts/import-libtv-voices.mjs`，从 DX OS 角色素材目录导入 **64 条中文音色**（`中文(普通话)` 58 + `中文(粤语)` 6，含沉稳高管、病娇弟弟、机械战甲、御姐音色、温柔学姐等），写入 `resources/online-catalog.json`（合计 4424 条，voice 79 条，元数据仅 +约 120KB）。
  - **音频不随包分发**：每条只带 `sha256/size` 元数据；首次播放由 sidecar `_fetch_voice_sample` 向 `https://api.dx-os.com/v1/character-assets/{id}/{sha256}/thumbnail` 拉取，边下边算 sha256 + 长度校验，原子落盘 `data_dir/voice-cache/<sha256>.mp3`，命中缓存后离线可用（实测首次 2.8–3.8s，二次 0.057s）。
  - 授权信息（`license`/`licenseUrl`/`sourceUrl`）原样保留，不伪造成自有素材。
  - 校验：64/64 条全部拉取成功且 sha256/size 对齐、MP3 头合法；`/preview` 带 Range 返回 206；打包后的 `canvasx-sidecar.exe` 冒烟同样通过（79 条 voice、按需拉取 sha 一致、Edge 离线音色正常）。
  - `scripts/build-voice-catalog.mjs` 改为只重放 `edge-voice-*`，不再误删导入的 libtv 条目。
- **主菜单**：修复「＋ + 新任务」双加号，改回「＋ 新对话」（去掉标签里的第二个 +）。
- **API 设置注册文案**：第二行去掉前导「- 」，改为换行后顶格「选「智能自动」- 提交 - 复制并保存「专属 API Key」- 粘贴进来」。
- 发布：`CanvasX_0.1.28_x64-setup.exe`（36.98 MiB），SHA256 `6a85cd7579fe11fa7e2b3aa5f3ec6ecdd06e2d6f728cbd67e4274316dc362b1c`（音频不随包，包体与 0.1.27 基本持平）。

## 0.1.27 (2026-12-16) — 音色试听真修复 + API 注册文案 + 主菜单顺序 + 团队协作

- **音色试听（方案 A，彻底修好）**：22 → **15 条**音色，每条随包内置一条 Edge TTS 预合成样音（`resources/voice-samples/*.mp3`，共 663 KB），目录回填 `sample{sha256,size,mime}` 与 `demoUrl=/online-assets/<id>/sample`。新增 `GET /online-assets/{asset_id}/sample` 返回 base64，前端点播放才按需拉取 → Blob → `<audio>`，卸载 revoke。**根因三连**：① `<audio src="/api/...">` 在 Tauri 桌面壳不可达（零 URL 红线）；② sidecar venv 未装 edge-tts，按需合成必失败（7.2.x 还会被 Sec-MS-GEC 403）；③ 9 个 style 音色已被微软下线（合成报 1007），从目录移除并补入粤语晓佳 / 湾湾晓雨。
- **CSP 放行 blob 音频**：`app.security.csp` 补 `media-src 'self' blob: data:`、`img-src ... blob:`；前端再加 `data:audio/mpeg;base64,...` 二次兜底，且失败提示显示具体原因。
- **API 设置文案**：鱼骨API 平台信息小字改为分两步的操作链路（控制台 → API令牌 → 添加令牌 → 智能自动 → 复制 Key → 粘贴），两行显示。
- **主菜单顺序**：`+ 新任务`（原「新对话」）→ 全部画布 → 批量任务台，默认落地页为 `+ 新任务`。
- **共享工作台 / 团队协作**：主菜单「工作区管理」→「共享工作台」，二级「管理画布」→「团队协作」；新页面「团队画布协作」，三个 tab（全部 / 分组 / 权限）+ 搜索框 + 可展开分类卡片；分组 tab 支持排序、**重命名、删除**。与「创建项目组」打通：`ProjectCreate` 由 localStorage 改为后端 `/canvas-groups`，并新增 `PATCH /api/canvas-groups/{gid}`。
- 实测：打包后的 `canvasx-sidecar.exe` 上 15 条音色 `/sample` 全部 200 且 sha256/size 与目录一致、MP3 帧头合法；`/preview` 带 Range 仍返回 206。
- 发布：`CanvasX_0.1.27_x64-setup.exe`（36.97 MiB），SHA256 `bf7a81a609611ad311d59711923ef9277e29f3466d29c7ba5a263852eafee7c8`。

## 0.1.23 (2026-12-15) — AI 对话中心收尾 + sidecar 自包含打包（修复 10061）+ 三平台

- **sidecar 改 PyInstaller 自包含单文件**（`canvasx-sidecar`，约 33 MB）：彻底甩掉「复制系统 Python」方案，修复干净目标机「后端未就绪 os error 10061」根因。安装包体积 147.8 MB → 36.4 MB（↓75%）。`config.py` 资源目录兼容 frozen（`sys._MEIPASS`）；Rust `locate_sidecar` 优先找自包含 exe；NSIS 钩子改杀 `canvasx-sidecar.exe`。
- **AI 对话中心 6 项收尾**：① 生图结果卡三键（加入画布 / 下载 / 存资产库，画布新增 `canvasx.image-drop` 投递）；② 图片生成参考图套图变体；③ 上下文滑动窗口（8k tokens 预算，超出丢最老）；④ 生成结果缓存（同 prompt 7 天命中复用，`generation_cache` 表）；⑤ 省钱助手（生成前明示张数/SKU 预估）；⑥ 历史会话 30 天物理清理（启动时执行）。
- **三平台构建**（`.github/workflows/release.yml`）：Windows NSIS / macOS dmg（Apple Silicon + Intel，ad-hoc 签名 `codesign --sign -`）/ Linux deb + AppImage；各平台用 PyInstaller 打对应 sidecar。
- 新增依赖：Pillow / pypdf / python-docx / openpyxl（附件图片压缩 + 文档本地抽取）。
- README 补三平台安装说明 + PyInstaller 打包说明（保留抬头 badges 与署名）。

## 0.1.22 (2026-12-15) — AI 对话中心 P3–P5：附件分析 + 图片生成 + 批量生图

- 附件上传（图片压缩长边 ≤768 / 文档本地抽取 pdf·docx·xlsx·txt）、视觉分析（文档有文本走纯文本零算力，图片走视觉模型并写回 summary 缓存）、3 预设专家 + 6 预装技能、设置页「视觉模型」绑定。
- 图片生成（1–4 张，b64_json/url 均落资产库）、批量生图（复用 batch 引擎，任务卡跳转）。

## 0.1.21 (2026-12-15) — AI 对话中心 P2：流式输出

- Rust `cx_chat_stream` Channel 透传 + sidecar `/chat/stream` SSE 打字机 + 停止生成；网关修复 usage 回传（`stream_options` + 先取 usage 再判 choices）。

## 0.1.20 (2026-12-15) — AI 对话中心 P1：对话壳

- 导航「＋ 新对话」+ ChatPage + 历史抽屉（分组/删除）+ 会话 CRUD + 文本对话（自动标题）。

## 0.1.15 (2026-12-14) — 电商插件包（P5）：三包九节点

- **内置电商插件包**（`resources/plugins/`，随安装包分发）：
  - `sticker-kit`（贴纸）：`design-gen` 设计稿生成 / `dieline` 刀版线 / `white-ink` 白墨版，模板 `sticker-flow`（卖点 → 设计稿 → 白墨版）
  - `gear-kit`（3C 数码）：`white-bg` 白底图 / `scene` 场景合成 / `copy` 卖点文案，模板 `gear-listing`（白底 → 场景 → 文案）
  - `apparel-kit`（服装）：`on-model` 模特上身 / `flatlay` 平铺图 / `sku-batch` SKU 颜色批量，模板 `apparel-detail`（上身 → 平铺 → 批量）
  - 每个节点 `gateway` 执行器 + 提示词模板 + `sideEffect=paid` + `confirmation=on-risk`；端口统一用 `media.image[]` + `multiple` 保证模板连线数组→数组同型全兼容
- **后端端点**（`api/plugins.py`）：
  - `GET /plugins/builtin`：列内置三包清单 + 各自 validate 结果（在 `/plugins/{plugin_id}` 之前，避免路由遮蔽）
  - `POST /plugins/install-builtin/{id}`：读包 → 重校验 → 安装（须页面确认）
- **前端**（`PluginsPage.tsx` 新增 `BuiltinPanel`）：插件列表顶部「内置电商插件」区，三包一键安装，已装显示徽标
- 测试：`tests/test_plugins_p5.py` 38 例全过（三包 validate/install/registry 9 节点 3 模板/模板连线/卸载）；全套插件 9+8+17+12+16+38=100 例全过，地基 12 项全过，OpenAPI 接口 64→66
- 发布：x64 NSIS 安装包（20.40 MiB），SHA256 f654b21d7c2bd54c44b139864228692defc3f51764dc0c25cbc429bda3c58f6a

## 0.1.14 (2026-12-14) — 开发者中心（P4）：表单向导 + 开发简报

- **后端 dev 端点**（`apps/sidecar/canvasx/api/plugins.py`）：
  - `POST /plugins/dev/scaffold`：填插件 id/名称/分类/节点（标题、描述、能力、提示词模板）→ 生成 `cx-plugin.json` / `cx-nodes.json` / `cx-templates.json` 三件套 → 自动 `validate` → 返回 checks 与 digest（不落盘、不安装）
  - `POST /plugins/dev/bundle`：把一组文件导出为单个 JSON 包（供复制/存档/分享），不安装、不执行
  - `GET /plugins/dev/docs` 的 `appVersion` 与 `_STARTER` 里的 `minAppVersion` 改为引用 `APP_VERSION`（发版不再漏改）
- **前端开发者中心**（`apps/web/src/plugins/DevWizard.tsx`，新）：
  - Harness 卡片（eyebrow `WORKBUDDY × CANVAS · 插件开发`、标题、能力胶囊「读规范 · 生成源码 · 校验修复 · 确认安装」、安全提示）
  - 表单向导：插件信息 + 节点编辑器（type 后缀 / 标题 / 描述 / 能力 / 提示词模板）→「生成并校验」→ checks 展示 →「安装插件（需确认）」
  - 「复制开发简报」：把 guide + starterFiles + 当前需求拼成一段文本，交外部 WorkBuddy 生成插件包后回贴导入
- **插件页接入**：`PluginsPage` 新增「开发者中心」入口 view
- 测试：`tests/test_plugins_p4.py` 16 例全过（scaffold 三件套/命名空间/非法 id 拒绝/bundle/安装进 registry/卸载）；全套插件 9+8+17+12+16=62 例全过，地基 12 项全过，OpenAPI 接口 62→64
- 发布：x64 NSIS 安装包，SHA256 d129f48449575a08be8f20abfeea1376b9f63fac75ae39e602f739fda9c77801

## 0.1.13 (2026-12-14) — 插件页 UI（P3）：四状态分组 + 启停/卸载回滚/导入校验

- **插件管理页**（`apps/web/src/pages/PluginsPage.tsx`）：active/disabled/incompatible/missing 四状态分组展示，启停开关（`/plugins/{id}/enabled` 后刷新注册表），详情展开（节点/模板清单、版本历史、回滚），卸载二次确认（保留数据/彻底清除），导入校验面板（选目录 → validate → checks → install），开发文档入口（Markdown 渲染），错误详情 500 字截断
- 测试：9+8+17+12=46 例全过，地基 12 项全过
- 发布：x64 NSIS 安装包（20.39 MiB），SHA256 c25944f5c000a4bc5d0cd61e04aa26b11851150bacf44500ec8172f4124cca74

## 0.1.12 (2026-12-14) — 插件注册表 + 画布接入（P2）

- **注册表**（`plugins/registry.py`）：enabled 插件节点/模板合并快照 + 内存缓存 + rev 失效；`GET /plugins/registry`（ETag / 304）
- **前端**（`plugins/registry.ts`、`graph.ts` 的 `specOf`）：内置+插件节点合并查询；插件节点复用通用 `CardNode`；`promptTemplate` 走 gateway 执行器；付费操作运行前确认；模板一键铺画布（`templateToGraph` → `/canvases/import`）
- 节点菜单新增「插件」分类；插件缺失只读占位（数据保留）
- 测试：`tests/test_plugins_p2.py` 12 例全过
- 发布：x64 NSIS 安装包（20.39 MiB），SHA256 bd35a77c30800e09fbde63c4b9b798eba0cdc8e6f659b4b063a6ee22ea709bb2

## 0.1.11 (2026-12-14) — 插件校验与存储（P1）

- **校验器补齐**（`plugins/validate.py`）：params JSON Schema 子集、promptTemplate 占位符、executor 输出端口/能力、operations 付费确认、模板（nodeType 已知/ref 唯一/连线不悬空/端口兼容）
- **存储层**（`plugins/store.py`）：install（validate → sha256 → minAppVersion → staging 原子改名 → SQLite 事务）、set_enabled、uninstall（missing 墓碑/真删）、rollback、plugin_data 按 user_sub 隔离
- **端点**（`api/plugins.py`）：validate/install/list/detail/enabled/uninstall/rollback/data/dev/docs
- 测试：8 + 17 例全过，地基 12 项（OpenAPI 52→61）
- 发布：x64 NSIS 安装包（20.38 MiB）

## 0.1.10 (2026-12-14) — 插件 P0 + 许可协议/指南按钮精修

- **插件体系 P0 落地**（协议 + 存储，未接画布）：
  - `apps/sidecar/canvasx/plugins/models.py`：`cx-plugin/v1` 全套 Pydantic 模型（Manifest / NodeDef / Port / GatewayExecutor / Operation / 节点与模板清单），与 `docs/12` 第 3 节逐条一致
  - `plugins/validate.py`：校验器（文件数体积 / 扩展名白名单 / 路径分段 / 清单格式 / type 命名空间 + 凭据键名与 URL 两条附加校验），纯函数不落盘
  - `db/schema.sql`：新增 6 张表（plugins / plugin_nodes / plugin_templates / plugin_versions / plugin_data / plugin_audit），建表幂等、旧库无损
  - `tests/fixtures/plugins/sticker-kit/`：黄金样例包（1 节点 1 模板）；`tests/test_plugins.py`：9 例全过
- **许可协议排版**：正文 10pt→8.5pt、标题 15pt→12pt（整体再缩约 15%），删除全部横插线，章节标题 9pt 加粗、章节间留白
- **指南按钮**：字体 12→15px 加粗居中，默认即浅色主题框（accent-soft 底 + accent 边），悬停反色保留
- 发布：x64 NSIS 安装包（20.38 MiB），SHA256 d0d79e2c5699757c506bcff7cf202b599231cc7a8a46f5f24f0b3c17eb513a5f

## 0.1.9 (2026-12-14) — 圆形图标 + 应用内操作手册

- **应用图标改圆形**：`scripts/make-circular-icon.py` 以方形母版生成圆形遮罩（边缘抗锯齿），输出 icon.png / icon.ico / icon.icns；方形母版保留为 `icon-square.png` 便于回退
- **《一分钟上手指南》进 UI**：侧边栏「设置」下方新增入口，点击打开文档窗口（无遮罩浮动窗），支持最小化（收为左下角胶囊，点击还原）、最大化/还原（双击标题栏或 F11）、关闭（Esc）、拖动标题栏、8 向拖边缩放
- **操作手册并入画布说明**：`docs/10` 的「一分钟上手 / 循环语义 / 能力边界 / 排障」并入 `docs/13`（新增第 0 章与 4.0、4.11），`docs/10` 转为历史存档
- **手册随构建进前端**：`scripts/sync-manual.mjs` 在 `predev`/`prebuild` 自动把 `docs/13` 同步为 `apps/web/src/content/manual.md`，窗口内经轻量 Markdown 渲染（无 dangerouslySetInnerHTML）
- **维护约定**：整数版升级（V1.0→V2.0，V1.01 不算）必须补充新功能说明并更新 `docs/13`，重新构建即同步到应用内
- 发布：x64 NSIS 安装包（20.38 MiB），SHA256 2810127849dba2c6621596b93903acc3162c844d7d6a761e0537e3cc3fd3ec31

## 0.1.8 (2026-12-14) — 平台规格改三列网格

- **平台规格布局压缩**：8 个平台框由「一行一个」改为「一行三列」网格（<1180px 两列、<780px 单列），整块高度约降到原来 1/3
- 框内规格卡同步紧凑化：内嵌卡片内边距 10px、尺寸字号 14px、允许 140px 起两列换行
- 平台名与切换按钮同行左右分置，字号/内边距相应收窄，不挤压换行
- 发布：x64 NSIS 安装包（20.36 MiB），SHA256 e4c3dd6cdb5c9f9c216fcb2d720824827b810c389258f5f3a34b2590de756ad1

## 0.1.7 (2026-12-14) — 平台规格 UI 精修

- **平台规格分组重排**：8 大平台各自独立卡片框，平台名 + 「商品主图 / 详情图」切换按钮内嵌于框内，两组尺寸规则互不影响、各自记忆选中状态
- **标题边距优化**：section 标题与内容、分组间距拉开（标题下 16px、分组间 16px），不再拥挤
- 空分类兜底：平台内某分类无预设时显示占位提示
- 发布：x64 NSIS 安装包（20.36 MiB），SHA256 d3e00d769235f3562e873a899f6b5f83806c1fdb2c0823efa7abbe7a66766e96

## 0.1.6 (2026-12-13) — 安装修复 + P2-B + P3 外围

- **修复安装报错**：旧版 sidecar（`pythonw.exe`）残留锁住 `_asyncio.pyd` 导致覆盖安装失败。新增 NSIS 钩子（`nsis/hooks.nsh`，`installerHooks`），安装/卸载前强制结束残留的 CanvasX sidecar 进程
- **sticky 6 色**：便签支持 6 种底色（黄/玫红/橙/绿/蓝/紫），色块点选切换，节点整体配色联动
- **junction 汇聚/分支 hub**：转接点支持「汇聚（多入一出）/ 分支（一入多出）」两种模式一键切换；`connectionMode=loose` 配合端口校验（非 multiple 输入端口仍守「单值仅一入」红线）
- **LLM 输出模式**：LLM/DeepSeek 节点支持 `text | list` 输出模式，list 模式自动解析 markdown/逗号/制表符分隔文本为多维表格（`parseTable`）
- **table 全屏编辑**：多维表格节点点「全屏编辑」进入独立编辑界面，支持列增删、行增删、单元格编辑，节点内实时预览（MiniTable）
- **列表页**：卡片 4:3 封面缩略图（保存时自动 toPng 生成 viewport 快照）；体积显示（KB/MB 一位小数）；「帮助 / 云端画布」入口；归属筛选（全部/我的/协作）
- **工具条 + 状态条**：顶部工具栏新增「分享」骨架、缩放比例显示；底部状态条（节点/连线数、选中数、缩放、保存状态/时间）
- 发布：x64 NSIS 安装包（20.36 MiB），SHA256 9366ea32ba09c36d901fc39bdd2434878276f19bc6f21ebd100f2f9152f86077

## 0.1.5 (2026-12-13) — P2 生成契约 + 品牌统一 + 资产库精修

- **建卡契约校验**：运行前校验模型必选 / 尺寸格式（宽x高）/ 每项张数 1-4，违规直接报「契约校验未通过」不发起请求
- **参数面板全套字段**：模型、尺寸、每项张数、负向提示词、随机种子（可复现）、画质（standard/hd）、风格；视频协议族加时长/画面比例/分辨率/帧率；音频加时长；LLM 加 JSON 透传
- **generation 溯源**：每次运行落一条记录（requestId / 模型 / 全套参数 / 最终提示词 / 结果图 / taskId / 时间 / 错误），随画布持久化
- **一键复现**：历史记录可展开查看详情，「复现（回填参数）」或「复现并运行」同参重跑（不回灌上游节点，守红线）
- **历史缩略图条**：节点内与右侧检查器均可点选历次生成结果回看，当前项高亮
- **品牌统一**：安装包/应用图标（icon.ico/icns/png）+ 窗口内 logo 全部换为 DingYuChun 品牌 logo（白底 + 黑 + 品牌红 #E71438，纯标准库 PNG 解码/缩放/编码生成）
- **NSIS 侧栏图重做**：画布概念（3 节点卡片 + 连线 + 端口 + 网格点 + 底部品牌红条）
- **安装包图标**：`nsis.installerIcon` 使用品牌 icon.ico
- **协议字号修复**：许可协议正文 10pt、标题 15pt（1.5 倍，不再过大）
- **所有权署名**：所有 yuguding → DingYuChun（含 LICENSE/Cargo.toml/版权串/文档）
- **资产库**：音色下的「电商素材源」外链全部移入「电商素材」分类；平台图片规格按「商品主图 / 详情图」切换展示（详情图显示 790 × ≥2000 等固定宽+可调高）；我的资产库新增「电商专类」筛选（电商模板可收藏，sourceKey 幂等）
- 发布：x64 NSIS 安装包（20.35 MiB），SHA256 5ce24abb4b037382b8b8e94fed03acd07561ec91e449e7b1b9bbd358b4a502a2

## 0.1.4 (2026-12-13) — 画布精修 + 电商素材 + 安装包专业化

- 8px 网格吸附：节点拖动/缩放自动吸附 8px 网格（React Flow snapToGrid）
- 6 参考线：拖动时与兄弟节点左/中/右、上/中/下对齐（4px 阈值），对齐线实时渲染（ViewportPortal）；按住 Alt 临时禁用吸附
- 节点改尺寸：卡片节点右下角拖拽缩放（NodeResizer，最小 200×120）
- 节点稳定编号：每个节点固定分配 G-XXXXXXXX 徽标编号（djb2 哈希 + 冲突后缀），移动/改名不变
- 撤销一致性：文本/参数编辑纳入撤销历史（同次编辑会话 300ms 合并，Ctrl+Z 覆盖）
- viewport 持久化：画布平移/缩放状态随 canvas 保存（PUT/GET viewport），scale 保留 4 位小数
- 显式 z 序：新节点 zIndex = 当前最大 z+1（替换数组序）
- 在线资产库新增「电商素材」分类（音色之后）：5 个提示词模板 + 17 个平台图片规格，一键「发到画布」（`{{var}}` → `【var】` 占位）
- 安装包专业化：NSIS 品牌横幅/侧栏图（品牌红 #E71438）、许可协议页（RTF）、安装模式选择（标准用户/所有用户，MultiUser 提权）、开始菜单文件夹「CanvasX」、安装语言选择
- 发布：x64 NSIS 安装包（20.31 MiB），SHA256 5f8e98967a930228d11edc505b4782b77f39f4d5af8272db2bc14f22de32c334

## 0.1.3 (2026-12-13) — 画布交互：三工具态 + 切线/删线 + 缩放参数

- 三工具态：选择 / 框选 / 抓手 切换按钮（高亮当前工具）
  - 选择：拖节点 / 拖连线
  - 框选：拖动空白处框选（AABB 相交，与总纲一致）
  - 抓手：左键拖平移画布；**抓手下 Ctrl 拖 = 临时框选**
- 空格临时平移（任意工具态，按住空格即抓手）；画布指针随工具态切换（grab / crosshair）
- 连线删除双入口：**Shift+左键拖划切断**（红色虚线预览、一划多切）+ **双击连线删除**
- 缩放范围 0.2–2.5 → **0.1–4.0**；平移/缩放结束后 zoom 收敛 4 位小数（防浮点漂移）
- 发布：x64 NSIS 安装包（20.30 MiB），SHA256 cce7f02108bae36b661125e138fd7f83eb216e6d3a0fec7b42542c6849ab890f

## 0.1.2 (2026-12-13) — 画布 P0 三项 + 在线音色库

- 画布端口校验 UI 收尾：所有端口悬停/连线浮出类型标签；连线被拒红色 alert 横幅（role=alert）+ 拖线时不合规目标端口不响应（isValidConnection）
- 生成链路接上游：图生图参考图收集（upstreamImages）→ `/invoke(/async)` 的 images 参数 → 网关组装（url 直传 / b64_json）；taskId 落盘后刷新不重提（防重复计费）；queued 状态全链路（节点徽标/按钮/任务队列）
- 快捷键面板：打开自动聚焦关闭按钮；Ctrl/⌘+A 全选
- 在线音色库（新增）：22 条 Edge TTS 公开音色目录（kind=voice + 性别/年龄/语言元数据）；试听合成端点（24h 缓存、Range/206）；性别/年龄筛选；VoiceAssetCard（30 装饰波形柱、试听互斥、preload=none）；收藏落「音频」组；「发到画布」落 500×180 音频节点
- sidecar 依赖新增 edge-tts>=7.0（随包分发，试听需联网，离线可重试）
- 发布：x64 NSIS 安装包（20.29 MiB），SHA256 7ff0642a393947ab7cbcce096710ee48f03cc399522bd9ac75fd568f0d62c4a3

## 0.1.1 (2026-12-12) — React #185 修复
（略）

## 0.1.0 (2026-12-10) — 地基跑通

- 建立 CanvasX 工程（作者 DingYuChun），开源仓库 https://github.com/UGooTo/CanvasX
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
