"""FastAPI 应用工厂 + 生命周期。

只监听 127.0.0.1；CORS 仅放行本地前端来源（不再全开）。
"""
from __future__ import annotations

from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from .api import AppState, router
from .config import get_settings
from .db import init_db
from .engine import TaskWorker


@asynccontextmanager
async def lifespan(app: FastAPI):
    s = get_settings()
    init_db()
    st = AppState(s)
    worker = TaskWorker(st.ctx, s)
    worker.start()
    app.state.state = st
    st.worker = worker
    try:
        yield
    finally:
        await worker.stop()


def create_app() -> FastAPI:
    app = FastAPI(
        title="CanvasX sidecar",
        version="0.1.0",
        description="本地重计算服务 · 统一模型网关 · 持久化任务引擎",
        lifespan=lifespan,
    )
    app.add_middleware(
        CORSMiddleware,
        allow_origins=[
            "http://127.0.0.1:1420", "http://localhost:1420",
            "tauri://localhost", "https://tauri.localhost",
        ],
        allow_credentials=True, allow_methods=["*"], allow_headers=["*"],
    )
    app.include_router(router)
    return app
