"""Config-driven Safety Gate policy loading and validation."""

from __future__ import annotations

import json
import math
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from .models import ControlMode

VALID_INTERLOCK_OPERATORS = frozenset({"gt", "gte", "lt", "lte", "eq", "neq"})
VALID_INTERLOCK_ACTIONS = frozenset({"block", "cap_max", "cap_min"})


class PolicyConfigError(ValueError):
    """Raised when a Safety Gate policy JSON document is invalid."""


def _is_finite_number(val: Any) -> bool:
    return isinstance(val, (int, float)) and not isinstance(val, bool) and math.isfinite(val)


@dataclass(frozen=True)
class InterlockRule:
    name: str
    feature: str
    operator: str
    threshold: float | bool | str
    action: str
    source_thing_id: str | None = None
    cap_value: float | None = None
    reason: str | None = None

    def matches(self, observed: Any) -> bool:
        if observed is None:
            return False
        if self.operator == "eq":
            return observed == self.threshold
        if self.operator == "neq":
            return observed != self.threshold
        if not (_is_finite_number(observed) and _is_finite_number(self.threshold)):
            return False
        obs_f = float(observed)
        thr_f = float(self.threshold)
        if self.operator == "gt":
            return obs_f > thr_f
        if self.operator == "gte":
            return obs_f >= thr_f
        if self.operator == "lt":
            return obs_f < thr_f
        if self.operator == "lte":
            return obs_f <= thr_f
        return False


@dataclass(frozen=True)
class FieldPolicy:
    opcua_node: str
    min_value: float | None = None
    max_value: float | None = None
    max_step: float | None = None
    ttl_sec: float | None = None
    data_type: str = "Double"
    read_only: bool = False
    interlocks: tuple[InterlockRule, ...] = ()


@dataclass(frozen=True)
class TwinPolicy:
    fields: dict[str, FieldPolicy] = field(default_factory=dict)
    watchdog_sec: float | None = None


@dataclass
class SafetyPolicy:
    default_mode: ControlMode = ControlMode.MONITOR
    watchdog_sec: float = 30.0
    default_ttl_sec: float = 60.0
    twin_modes: dict[str, ControlMode] = field(default_factory=dict)
    allowlist: dict[str, TwinPolicy] = field(default_factory=dict)

    def get_field(self, thing_id: str, field_name: str) -> FieldPolicy | None:
        twin = self.allowlist.get(thing_id)
        if twin is None:
            return None
        return twin.fields.get(field_name)

    def get_watchdog_sec(self, thing_id: str) -> float:
        twin = self.allowlist.get(thing_id)
        if twin is not None and twin.watchdog_sec is not None:
            return twin.watchdog_sec
        return self.watchdog_sec

    def get_mode(self, thing_id: str) -> ControlMode:
        return self.twin_modes.get(thing_id, self.default_mode)


def _parse_mode(raw: Any, field_path: str) -> ControlMode:
    if not isinstance(raw, str):
        raise PolicyConfigError(f"{field_path} must be one of MONITOR, ADVISORY, AUTO")
    try:
        return ControlMode(raw.upper())
    except ValueError as exc:
        raise PolicyConfigError(f"{field_path} has invalid mode {raw!r}") from exc


def _parse_interlock(raw: Any, path: str) -> InterlockRule:
    if not isinstance(raw, dict):
        raise PolicyConfigError(f"{path} must be an object")
    name = raw.get("name")
    feature = raw.get("feature")
    operator = raw.get("operator")
    action = raw.get("action")
    if not isinstance(name, str) or not name.strip():
        raise PolicyConfigError(f"{path}.name must be a non-empty string")
    if not isinstance(feature, str) or not feature.strip():
        raise PolicyConfigError(f"{path}.feature must be a non-empty string")
    if operator not in VALID_INTERLOCK_OPERATORS:
        raise PolicyConfigError(f"{path}.operator must be one of {sorted(VALID_INTERLOCK_OPERATORS)}")
    if "threshold" not in raw:
        raise PolicyConfigError(f"{path}.threshold is required")
    threshold = raw["threshold"]
    if operator in {"gt", "gte", "lt", "lte"} and not _is_finite_number(threshold):
        raise PolicyConfigError(f"{path}.threshold must be a finite number for operator {operator!r}")
    if action not in VALID_INTERLOCK_ACTIONS:
        raise PolicyConfigError(f"{path}.action must be one of {sorted(VALID_INTERLOCK_ACTIONS)}")

    cap_value: float | None = None
    if action in {"cap_max", "cap_min"}:
        if not _is_finite_number(raw.get("cap_value")):
            raise PolicyConfigError(f"{path}.cap_value must be a finite number when action={action!r}")
        cap_value = float(raw["cap_value"])

    source_thing_id = raw.get("source_thing_id")
    if source_thing_id is not None and (not isinstance(source_thing_id, str) or not source_thing_id.strip()):
        raise PolicyConfigError(f"{path}.source_thing_id must be a non-empty string when provided")

    reason = raw.get("reason")
    if reason is not None and not isinstance(reason, str):
        raise PolicyConfigError(f"{path}.reason must be a string")

    return InterlockRule(
        name=name.strip(),
        feature=feature.strip(),
        operator=operator,
        threshold=threshold,
        action=action,
        source_thing_id=source_thing_id.strip() if source_thing_id else None,
        cap_value=cap_value,
        reason=reason,
    )


def _parse_field_policy(raw: Any, path: str) -> FieldPolicy:
    if not isinstance(raw, dict):
        raise PolicyConfigError(f"{path} must be an object")
    opcua_node = raw.get("opcua_node")
    if not isinstance(opcua_node, str) or not opcua_node.strip():
        raise PolicyConfigError(f"{path}.opcua_node must be a non-empty string")

    read_only = bool(raw.get("read_only", False))
    min_val = raw.get("min")
    max_val = raw.get("max")
    max_step = raw.get("max_step")
    ttl_sec = raw.get("ttl_sec")
    data_type = raw.get("data_type", "Double")

    if not isinstance(data_type, str) or not data_type.strip():
        raise PolicyConfigError(f"{path}.data_type must be a non-empty string")

    if not read_only:
        if not _is_finite_number(min_val) or not _is_finite_number(max_val):
            raise PolicyConfigError(f"{path} requires finite numeric 'min' and 'max' when writable")
        if float(min_val) > float(max_val):
            raise PolicyConfigError(f"{path}.min must be <= max")
    else:
        if min_val is not None and not _is_finite_number(min_val):
            raise PolicyConfigError(f"{path}.min must be a finite number")
        if max_val is not None and not _is_finite_number(max_val):
            raise PolicyConfigError(f"{path}.max must be a finite number")

    if max_step is not None:
        if not _is_finite_number(max_step) or float(max_step) <= 0:
            raise PolicyConfigError(f"{path}.max_step must be a positive number")
    if ttl_sec is not None:
        if not _is_finite_number(ttl_sec) or float(ttl_sec) <= 0:
            raise PolicyConfigError(f"{path}.ttl_sec must be a positive number")

    raw_interlocks = raw.get("interlocks", [])
    if not isinstance(raw_interlocks, list):
        raise PolicyConfigError(f"{path}.interlocks must be an array")
    interlocks = tuple(
        _parse_interlock(item, f"{path}.interlocks[{idx}]")
        for idx, item in enumerate(raw_interlocks)
    )

    return FieldPolicy(
        opcua_node=opcua_node.strip(),
        min_value=float(min_val) if min_val is not None else None,
        max_value=float(max_val) if max_val is not None else None,
        max_step=float(max_step) if max_step is not None else None,
        ttl_sec=float(ttl_sec) if ttl_sec is not None else None,
        data_type=data_type.strip(),
        read_only=read_only,
        interlocks=interlocks,
    )


def parse_policy(data: dict[str, Any]) -> SafetyPolicy:
    if not isinstance(data, dict):
        raise PolicyConfigError("Policy root must be a JSON object")

    default_mode = _parse_mode(data.get("default_mode", "MONITOR"), "default_mode")

    watchdog_sec = data.get("watchdog_sec", 30.0)
    if not _is_finite_number(watchdog_sec) or float(watchdog_sec) < 0:
        raise PolicyConfigError("watchdog_sec must be a non-negative number")

    default_ttl_sec = data.get("default_ttl_sec", 60.0)
    if not _is_finite_number(default_ttl_sec) or float(default_ttl_sec) <= 0:
        raise PolicyConfigError("default_ttl_sec must be a positive number")

    raw_twin_modes = data.get("twin_modes", {})
    if not isinstance(raw_twin_modes, dict):
        raise PolicyConfigError("twin_modes must be an object mapping thing_id -> mode")
    twin_modes = {
        thing_id: _parse_mode(mode_val, f"twin_modes[{thing_id}]")
        for thing_id, mode_val in raw_twin_modes.items()
    }

    raw_allowlist = data.get("allowlist", {})
    if not isinstance(raw_allowlist, dict):
        raise PolicyConfigError("allowlist must be an object mapping thing_id -> twin config")

    allowlist: dict[str, TwinPolicy] = {}
    for thing_id, twin_raw in raw_allowlist.items():
        if not isinstance(twin_raw, dict):
            raise PolicyConfigError(f"allowlist[{thing_id}] must be an object")
        twin_watchdog = twin_raw.get("watchdog_sec")
        if twin_watchdog is not None and (not _is_finite_number(twin_watchdog) or float(twin_watchdog) < 0):
            raise PolicyConfigError(f"allowlist[{thing_id}].watchdog_sec must be a non-negative number")
        raw_fields = twin_raw.get("fields", {})
        if not isinstance(raw_fields, dict):
            raise PolicyConfigError(f"allowlist[{thing_id}].fields must be an object")
        fields = {
            fname: _parse_field_policy(fcfg, f"allowlist[{thing_id}].fields[{fname}]")
            for fname, fcfg in raw_fields.items()
        }
        allowlist[thing_id] = TwinPolicy(
            fields=fields,
            watchdog_sec=float(twin_watchdog) if twin_watchdog is not None else None,
        )

    return SafetyPolicy(
        default_mode=default_mode,
        watchdog_sec=float(watchdog_sec),
        default_ttl_sec=float(default_ttl_sec),
        twin_modes=twin_modes,
        allowlist=allowlist,
    )


def load_policy_file(path: str | Path) -> SafetyPolicy:
    raw = json.loads(Path(path).read_text(encoding="utf-8"))
    return parse_policy(raw)
