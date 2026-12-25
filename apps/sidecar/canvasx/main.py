"""FastAPI 应用工厂 + 生命周期。

只监听 127.0.0.1；CORS 仅放行本地前端来源（不再全开）。
"""
from __future__ import annotations

from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from .api import AppState, router
from .api.plugins import router as plugins_router
from .config import APP_VERSION, get_settings
from .db import init_db
from .engine import TaskWorker
from .secret import load_byok


@asynccontextmanager
async def lifespan(app: FastAPI):
    s = get_settings()
    init_db()
    st = AppState(s)
    # 启动即恢复本地保存的 BYOK Key（DPAPI 加密），更新/重启后无需重填
    restored = load_byok(s.data_dir)
    if restored:
        st.byok_key = restored
        st.mode = "byok"
    worker = TaskWorker(st.ctx, s)
    worker.start()
    app.state.state = st
    st.worker = worker
    # 红绿书：重启后把无后台任务的 planning/generating 会话标为可重试（docs/15 P2）
    try:
        from .redbook.orchestrator import recover_stale_sessions
        recover_stale_sessions()
    except Exception:
        pass
    # 标贴套图：重启后把无后台任务的 designing/rendering 任务标为可重试（docs/16）
    try:
        from .label.orchestrator import recover_stale_jobs
        recover_stale_jobs()
    except Exception:
        pass
    # 对话批量任务：上次中断的运行置为 paused，可点继续/重试（docs/17）
    try:
        from .chatbatch.runner import recover_runs
        recover_runs()
    except Exception:
        pass
    # 物理清理软删除超 30 天的会话（docs/14 历史保留策略，启动时一次）
    try:
        from .api.chat import purge_old_conversations
        purge_old_conversations(30)
    except Exception:
        pass
    try:
        yield
    finally:
        await worker.stop()


def create_app() -> FastAPI:
    app = FastAPI(
        title="CanvasX sidecar",
        version=APP_VERSION,
        description="本地重计算服务 · 统一模型网关 · 持久化任务引擎",
        lifespan=lifespan,
    )
    # Windows 的 Tauri webview origin 是 http://tauri.localhost（macOS 是 tauri://localhost）。
    # 这两个都必须放行，否则浏览器层会拦掉所有响应 —— 表现就是「无法连接本地服务」，
    # 但服务其实一直在跑（实测：curl 通、webview 不通，就是这里少了一个 origin）。
    app.add_middleware(
        CORSMiddleware,
        allow_origins=[
            "http://127.0.0.1:1420", "http://localhost:1420",
            "tauri://localhost", "https://tauri.localhost",
            "http://tauri.localhost", "https://localhost", "http://localhost",
        ],
        allow_origin_regex=r"^(tauri://localhost|https?://(localhost|127\.0\.0\.1|tauri\.localhost)(:\d+)?)$",
        allow_credentials=True, allow_methods=["*"], allow_headers=["*"],
    )
    app.include_router(router)
    app.include_router(plugins_router)
    from .api import chat
    app.include_router(chat.router)
    from .api import redbook
    app.include_router(redbook.router)
    from .api import label
    app.include_router(label.router)
    from .api import chat_batch
    app.include_router(chat_batch.router)
    return app
