"""Immutable artifact-history helpers for derived episode text versions."""

from __future__ import annotations

from collections.abc import Iterable, Mapping, Sequence
from typing import Any

from pydantic import BaseModel, ConfigDict

from gw.agent_runtime.models import ArtifactLifecycle, ArtifactRef, ArtifactSourceRef

from .models import EPISODE_BACKBONE_STAGES, STAGE_ORDER, StageId


class EpisodeArtifactVersion(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)
    stage: StageId
    artifact: ArtifactRef


def _ref_key(artifact_id: str, version_id: str) -> tuple[str, str]:
    return (artifact_id, version_id)


def mark_derived_versions_stale(
    versions: Sequence[EpisodeArtifactVersion],
    changed_sources: Iterable[ArtifactSourceRef | tuple[str, str]],
) -> tuple[EpisodeArtifactVersion, ...]:
    """Mark transitive descendants stale while retaining every immutable version.

    ``changed_sources`` are exact old artifact/version pairs whose semantics have
    changed (for example a replaced full-script version). Each newly-stale
    derived version becomes a source invalidator for its own descendants.
    """
    invalid: set[tuple[str, str]] = set()
    for source in changed_sources:
        if isinstance(source, tuple):
            invalid.add(source)
        else:
            invalid.add((source.artifact_id.root, source.version_id.root))
    stale_keys: set[tuple[str, str]] = set()
    changed = True
    while changed:
        changed = False
        for record in versions:
            ref = record.artifact
            own_key = _ref_key(ref.artifact_id.root, ref.version_id.root)
            if own_key in stale_keys:
                continue
            source_keys = {
                _ref_key(source.artifact_id.root, source.version_id.root)
                for source in ref.source_refs
            }
            if source_keys.intersection(invalid):
                stale_keys.add(own_key)
                invalid.add(own_key)
                changed = True
    result: list[EpisodeArtifactVersion] = []
    for record in versions:
        ref = record.artifact
        own_key = _ref_key(ref.artifact_id.root, ref.version_id.root)
        if own_key in stale_keys and ref.lifecycle is not ArtifactLifecycle.stale:
            ref = ref.model_copy(update={"lifecycle": ArtifactLifecycle.stale})
            record = record.model_copy(update={"artifact": ref})
        result.append(record)
    return tuple(result)


def downstream_stages(stage: StageId) -> tuple[StageId, ...]:
    """Return stages later in the frozen linear text pipeline."""
    index = STAGE_ORDER.index(stage)
    return STAGE_ORDER[index + 1 :]


def artifact_source_refs(artifact: ArtifactRef) -> tuple[tuple[str, str], ...]:
    return tuple(
        (ref.artifact_id.root, ref.version_id.root) for ref in artifact.source_refs
    )


def backbone_downstream_stages(stage_code: str) -> tuple[str, ...]:
    """返回 S1～S6 单一主干中位于指定阶段之后的下游阶段列表。"""
    normalized = str(stage_code or "").strip().upper()
    if normalized not in EPISODE_BACKBONE_STAGES:
        return ()
    index = EPISODE_BACKBONE_STAGES.index(normalized)
    return EPISODE_BACKBONE_STAGES[index + 1 :]


def mark_backbone_descendants_stale(
    stages: Mapping[str, dict[str, Any]],
    changed_stage_code: str,
    *,
    source_version: int,
    reason: str = "upstream_stage_edited",
) -> list[str]:
    """上游阶段内容变更后，将已有产出的下游 S1～S6 阶段标记为 stale（保留全部历史版本）。"""
    affected: list[str] = []
    normalized = str(changed_stage_code or "").strip().upper()
    for downstream_code in backbone_downstream_stages(normalized):
        record = stages.get(downstream_code)
        if not isinstance(record, dict):
            continue
        has_output = bool(
            record.get("current_content")
            or record.get("versions")
            or int(record.get("version") or 1) > 1
            or str(record.get("status") or "pending") != "pending"
        )
        if not has_output:
            continue
        record["stale"] = True
        record["stale_reason"] = reason
        record["stale_source_stage"] = normalized
        record["stale_source_version"] = int(source_version)
        affected.append(downstream_code)
    return affected


__all__ = [
    "EpisodeArtifactVersion",
    "artifact_source_refs",
    "backbone_downstream_stages",
    "downstream_stages",
    "mark_backbone_descendants_stale",
    "mark_derived_versions_stale",
]
