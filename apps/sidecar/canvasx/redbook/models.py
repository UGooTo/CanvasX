"""红绿书爆款图文生成器（docs/15）· P1 数据模型。"""
from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

PageType = Literal["cover", "content", "summary"]
Stage = Literal["planning", "outline", "generating", "result", "failed", "cancelled"]
SessionStatus = Literal["running", "done", "failed", "cancelled"]
PageStatus = Literal["pending", "generating", "qa", "ok", "failed", "skipped"]


class OutlinePage(BaseModel):
    idx: int = 0
    type: PageType = "content"
    title: str = ""
    subtitle: str = ""
    content: str = ""
    visual: str = ""


class OutlineDoc(BaseModel):
    title: str = ""
    subtitle: str = ""
    keywords: list[str] = Field(default_factory=list)
    pages: list[OutlinePage] = Field(default_factory=list)


class StyleBible(BaseModel):
    palette: list[str] = Field(default_factory=list)
    typography: str = ""
    layout: str = ""
    motifs: list[str] = Field(default_factory=list)
    mood: str = ""
    lighting: str = ""
    notes: str = ""


class RedbookContent(BaseModel):
    titles: list[str] = Field(default_factory=list)
    copywriting: str = ""
    tags: list[str] = Field(default_factory=list)


class PageQA(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    pass_: bool = Field(default=True, alias="pass")
    score: int = 0
    issues: list[str] = Field(default_factory=list)
    text_match: bool = True
    watermark: bool = False
    style_consistency: bool = True
