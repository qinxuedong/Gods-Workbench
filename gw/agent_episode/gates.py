"""门禁状态机兼容重导出层，唯一真源位于 ``gw.agent_runtime.gates``。"""

from __future__ import annotations

from gw.agent_runtime.gates import (
    GateCostRegistration,
    GateKind,
    GateRecord,
    GateState,
    GateStore,
    GateTransitionRecord,
    is_transition_allowed,
    require_gate_for_tool,
)

__all__ = [
    "GateCostRegistration",
    "GateKind",
    "GateRecord",
    "GateState",
    "GateStore",
    "GateTransitionRecord",
    "is_transition_allowed",
    "require_gate_for_tool",
]
