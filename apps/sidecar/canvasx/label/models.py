"""标贴套图 · Pydantic 数据模型（变体 / 场景 / 质检）。"""
from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from .constants import DEFAULT_FIG3_SPEC, DEFAULT_FIG4_SPEC, IMAGE_SIZE

Language = Literal["en", "zh", "bilingual"]


class DesignVariant(BaseModel):
    index: int = 0
    title: str = ""
    subject_elements: list[str] = Field(default_factory=list)
    composition: str = ""
    paper: str = ""
    typography: str = ""
    label_text: str = ""
    prompt: str = ""


class SceneSpec(BaseModel):
    key: str = "scene"
    name: str = ""
    scene: str = ""
    product: str = ""
    placement: str = ""
    props: list[str] = Field(default_factory=list)
    lighting: str = ""
    palette: list[str] = Field(default_factory=list)
    camera: str = ""
    reason: str = ""


class LabelQA(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    pass_: bool = Field(default=True, alias="pass")
    label_visible: bool = True
    label_shape_ok: bool = True
    text_ok: bool = True
    style_match: bool = True
    watermark: bool = False
    score: int = 0
    issues: list[str] = Field(default_factory=list)


class LabelJobIn(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    topic: str
    prompt_extra: str = Field(default="", alias="promptExtra")
    category: str = "other"
    categories: list[str] = Field(default_factory=list)
    language: Language = "en"
    shape: str = "round"
    design_count: int = Field(default=1, alias="designCount", ge=1, le=100)
    scene_count: int = Field(default=5, alias="sceneCount", ge=1, le=30)
    output_size: str = Field(default=IMAGE_SIZE, alias="outputSize")
    motifs: list[str] = Field(default_factory=list)
    fig3_spec: str = Field(default=DEFAULT_FIG3_SPEC, alias="fig3Spec")
    fig4_spec: str = Field(default=DEFAULT_FIG4_SPEC, alias="fig4Spec")
    reference_asset_ids: list[str] = Field(default_factory=list, alias="referenceAssetIds")
    avoid_reuse: bool = Field(default=True, alias="avoidReuse")


class DesignPatch(BaseModel):
    selected: bool | None = None
    title: str | None = None


class RenderIn(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    design_ids: list[str] | None = Field(default=None, alias="designIds")
    scene_count: int | None = Field(default=None, alias="sceneCount", ge=1, le=30)
    scene_prompt: str | None = Field(default=None, alias="scenePrompt")
    apply_scene: str | None = Field(default=None, alias="applyScene")
    fig3_spec: str | None = Field(default=None, alias="fig3Spec")
    fig4_spec: str | None = Field(default=None, alias="fig4Spec")
    reset_existing: bool = Field(default=False, alias="resetExisting")
