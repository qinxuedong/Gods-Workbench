"""20ms Persona 极速路由器。"""

from __future__ import annotations

import time
from dataclasses import dataclass
from typing import Any

from .skill_loader import MountedSkill, SkillLoader
from .sniffer import ContextSniffer, SniffResult


ALWAYS_ON_TOOLS: tuple[str, ...] = (
    "task_status_inspect",
    "workbench_help_and_settings",
    "settings_update_plan",
)

PERSONA_SCOPED_TOOLS: dict[str, tuple[str, ...]] = {
    "asset_steward": (
        "asset_search",
        "asset_inspect_metadata",
        "asset_batch_tag_plan",
        "asset_batch_organize_plan",
    ),
    "director": (
        "episode_review_script",
        "episode_suggest_plan",
        "episode_patch_dialogue_plan",
        "episode_start_orchestration_plan",
        "i2v_submit_plan",
    ),
    "screenwriter": (
        "episode_review_script",
        "episode_suggest_plan",
        "episode_patch_dialogue_plan",
        "episode_start_orchestration_plan",
    ),
    "workbench_guide": (),
}


class PersonaInputError(ValueError):
    """路由输入不满足稳定契约。"""


@dataclass(frozen=True, slots=True)
class PersonaRouteResult:
    """一次 Persona 路由与 Skill / 工具子集挂载结果。"""

    protocol_version: str
    sniff: SniffResult
    skills: dict[str, MountedSkill]
    elapsed_ms: float
    scoped_tools: tuple[str, ...] = ()
    always_on_tools: tuple[str, ...] = ALWAYS_ON_TOOLS

    @property
    def mounted_tools(self) -> tuple[str, ...]:
        """当前场景实际挂载的精简工具白名单（场景专属 + 任意页常驻）。"""
        return tuple(dict.fromkeys((*self.scoped_tools, *self.always_on_tools)))


class PersonaRouter:
    """组合嗅探、四级 Skill 装载与分场景工具子集裁剪，输出打点后的路由结果。"""

    def __init__(self, sniffer: ContextSniffer | None = None) -> None:
        self._sniffer = sniffer or ContextSniffer()

    def route(self, prompt: Any, context: Any) -> PersonaRouteResult:
        """返回身份、四级 Skill、分场景工具子集与路由耗时；失败关闭而不是静默误路由。"""
        started = time.perf_counter()
        if not isinstance(prompt, str):
            raise PersonaInputError("prompt 必须是字符串")
        if not isinstance(context, dict) or (
            not isinstance(context.get("surface"), str)
            and not isinstance(context.get("page"), str)
        ):
            raise PersonaInputError("context.surface 必须是字符串")

        sniff = self._sniffer.sniff(prompt, context)
        skills = SkillLoader().load(sniff.persona_id)
        scoped_tools = PERSONA_SCOPED_TOOLS.get(sniff.persona_id, ())
        elapsed_ms = (time.perf_counter() - started) * 1000.0
        return PersonaRouteResult(
            protocol_version="persona-router.v1",
            sniff=sniff,
            skills=skills,
            elapsed_ms=elapsed_ms,
            scoped_tools=scoped_tools,
            always_on_tools=ALWAYS_ON_TOOLS,
        )


__all__ = [
    "ALWAYS_ON_TOOLS",
    "PERSONA_SCOPED_TOOLS",
    "PersonaInputError",
    "PersonaRouteResult",
    "PersonaRouter",
]
