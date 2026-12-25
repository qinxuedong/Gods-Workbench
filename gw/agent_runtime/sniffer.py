"""多态身份上下文嗅探器。"""

from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True, slots=True)
class SniffResult:
    """一次稳定身份判定结果。"""

    persona_id: str
    confidence: float
    signals: tuple[str, ...]


class ContextSniffer:
    """依据输入特征与编辑上下文确定智能体身份。"""

    _CONTEXT_PERSONAS = {
        "screenplay": "screenwriter",
        "storyboard": "director",
        "production": "director",
        "assets": "asset_steward",
        "settings": "workbench_guide",
    }
    _PAGE_SURFACE_ALIASES = {
        "资产库": "assets",
        "资产": "assets",
        "素材库": "assets",
        "asset": "assets",
        "assets": "assets",
        "asset-manager": "assets",
        "asset_library": "assets",
        "制片": "production",
        "制片中心": "production",
        "影视工坊": "production",
        "工坊": "production",
        "production": "production",
        "workshop": "production",
        "episode": "production",
        "episode-pipeline": "production",
        "剧本": "screenplay",
        "编剧": "screenplay",
        "screenplay": "screenplay",
        "script": "screenplay",
        "分镜": "storyboard",
        "画布": "storyboard",
        "分镜画布": "storyboard",
        "故事板": "storyboard",
        "storyboard": "storyboard",
        "canvas": "storyboard",
        "canvas-list": "storyboard",
        "workflow": "storyboard",
        "设置": "settings",
        "系统设置": "settings",
        "配置": "settings",
        "settings": "settings",
        "api-settings": "settings",
        "任务": "settings",
        "任务中心": "settings",
        "协作": "settings",
        "智能体": "settings",
        "首页": "settings",
        "项目": "settings",
        "collab": "settings",
        "tasks": "settings",
        "task-center": "settings",
        "agents": "settings",
        "home": "settings",
        "projects": "settings",
    }
    _PROMPT_PERSONAS = {
        "screenwriter": ("对白", "剧本", "人物", "独白", "重写", "台词", "screenplay"),
        "director": ("分镜", "镜头", "机位", "推镜", "节奏", "导演", "托管", "storyboard"),
        "asset_steward": ("素材", "资产", "立绘", "导入", "重复", "清理", "打标", "asset"),
        "workbench_guide": ("设置", "备份", "恢复", "参数", "健康检查", "存储", "任务", "帮助", "用法", "settings"),
    }

    @classmethod
    def resolve_surface(cls, context: object) -> str | None:
        """从 surface 或 QIN-765 WorkbenchContextProvider 的 page 字段解析规范场景名。"""
        if not isinstance(context, dict):
            return None
        surface = context.get("surface")
        if isinstance(surface, str) and surface.strip():
            return surface.strip().casefold()
        page = context.get("page")
        if isinstance(page, str) and page.strip():
            key = page.strip().casefold()
            return cls._PAGE_SURFACE_ALIASES.get(key, key)
        return None

    def sniff(
        self,
        prompt: object,
        context: object,
    ) -> SniffResult:
        """返回确定性身份判定；输入异常时回退为向导身份。"""
        if not isinstance(prompt, str) or not isinstance(context, dict):
            return SniffResult("workbench_guide", 0.15, ("fallback:invalid_input",))

        text = prompt.strip().casefold()
        raw_surface = context.get("surface")
        resolved_surface = self.resolve_surface(context)
        signals: list[str] = [f"prompt:{text[:24]}" for _ in (text,)] if text else []

        if isinstance(raw_surface, str) and raw_surface.strip():
            norm_surface = raw_surface.strip().casefold()
            persona = self._CONTEXT_PERSONAS.get(norm_surface)
            if persona:
                signals.append(f"context:{norm_surface}")
                return SniffResult(persona, 0.9, tuple(signals))
        elif resolved_surface:
            persona = self._CONTEXT_PERSONAS.get(resolved_surface)
            if persona:
                stage = context.get("stage")
                if (
                    resolved_surface == "production"
                    and isinstance(stage, str)
                    and stage.strip().upper() in {"S1", "S2", "SCRIPT", "OUTLINE"}
                    and any(k in text for k in ("台词", "剧本", "对白", "独白", "批注"))
                ):
                    persona = "screenwriter"
                signals.append(f"page:{resolved_surface}")
                return SniffResult(persona, 0.9, tuple(signals))

        matches: list[tuple[float, str]] = []
        for persona_id, keywords in self._PROMPT_PERSONAS.items():
            score = sum(1 for keyword in keywords if keyword in text)
            if score:
                matches.append((float(score), persona_id))
        if matches:
            score, persona_id = max(matches, key=lambda item: (item[0], item[1]))
            signals.append(f"keywords:{persona_id}")
            return SniffResult(persona_id, min(0.85, 0.65 + score * 0.05), tuple(signals))

        signals.append("fallback:unknown")
        return SniffResult("workbench_guide", 0.15, tuple(signals))


__all__ = ["ContextSniffer", "SniffResult"]
