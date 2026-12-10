#!/usr/bin/env python3
"""Generate, check and idempotently upsert the 21 `org.openegiz.shatyrkul:*` Twins.

`twin/twins.json` is generated from `common/schema.py` (twin inventory, units) and the
simulator's design-point feature values. Never edit it by hand:

    python3 examples/kazakhmys/twin/setup_twins.py --write    # regenerate twins.json
    python3 examples/kazakhmys/twin/setup_twins.py --check    # exit 1 if twins.json is stale or invalid
    DITTO_PASSWORD=... python3 examples/kazakhmys/twin/setup_twins.py            # upsert via Ditto (PUT)
    python3 examples/kazakhmys/twin/setup_twins.py --extended-api                # upsert via Extended API

Every Twin carries `attributes.iso23247` (`omeCategory`, `lifecycleStage`, `globalId`,
`relationships`). The local validator mirrors
`services/extended-api/src/auxiliary/attributes/iso23247.ts`, and the `--extended-api`
path also has the server validate the profile. Parents are written before children,
and a repeated run converges to the same state.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
from pathlib import Path
from typing import Any

HERE = Path(__file__).resolve()
EXAMPLES_DIR = HERE.parents[2]
REPO_SDK = HERE.parents[3] / "sdk" / "python"
for _p in (EXAMPLES_DIR, REPO_SDK):
    if _p.is_dir() and str(_p) not in sys.path:
        sys.path.insert(0, str(_p))

from kazakhmys.common import schema  # noqa: E402

TWINS_FILE = HERE.parent / "twins.json"
DTP_ID = schema.thing_id("dtp-flowsheet-v1")
DEFAULT_POLICY_ID = os.environ.get("TWIN_POLICY_ID", "default:basic_policy")

# --------------------------------------------------------------------------- ISO 23247 profile check
# Mirrors services/extended-api/src/auxiliary/attributes/iso23247.ts (validateIso23247Profile).

_UUID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", re.I)
_URN_RE = re.compile(r"^urn:[a-z0-9][a-z0-9-]{0,31}:[^\s]+$", re.I)
_HIER_RE = re.compile(r"^[a-z][a-z0-9+.-]*://[^\s/?#]+[^\s]*$", re.I)
_OPAQUE_RE = re.compile(r"^[a-z][a-z0-9+.-]*:[^\s]+$", re.I)


def is_valid_global_id(value: Any) -> bool:
    if not isinstance(value, str):
        return False
    trimmed = value.strip()
    if not trimmed or trimmed != value or re.search(r"\s", trimmed):
        return False
    if _UUID_RE.match(trimmed):
        return True
    if trimmed.lower().startswith("urn:"):
        return bool(_URN_RE.match(trimmed))
    if "://" in trimmed:
        return bool(_HIER_RE.match(trimmed))
    return bool(_OPAQUE_RE.match(trimmed))


def validate_iso23247_profile(profile: Any) -> list[dict[str, str]]:
    issues: list[dict[str, str]] = []
    if not isinstance(profile, dict):
        return [{"field": "attributes.iso23247", "message": "must be a plain object"}]
    if profile.get("omeCategory") not in schema.OME_CATEGORIES:
        issues.append({"field": "attributes.iso23247.omeCategory",
                       "message": f"must be one of: {', '.join(schema.OME_CATEGORIES)}"})
    if profile.get("lifecycleStage") not in schema.LIFECYCLE_STAGES:
        issues.append({"field": "attributes.iso23247.lifecycleStage",
                       "message": f"must be one of: {', '.join(schema.LIFECYCLE_STAGES)}"})
    if not is_valid_global_id(profile.get("globalId")):
        issues.append({"field": "attributes.iso23247.globalId",
                       "message": "must be a non-empty string conforming to URI, URN, or UUID syntax"})
    rels = profile.get("relationships")
    if rels is not None:
        if not isinstance(rels, list):
            issues.append({"field": "attributes.iso23247.relationships", "message": "must be an array of relationship objects"})
        else:
            for i, rel in enumerate(rels):
                base = f"attributes.iso23247.relationships[{i}]"
                if not isinstance(rel, dict):
                    issues.append({"field": base, "message": "must be a plain object"})
                    continue
                if not isinstance(rel.get("type"), str) or not rel["type"].strip():
                    issues.append({"field": f"{base}.type", "message": "must be a non-empty string"})
                if not isinstance(rel.get("targetId"), str) or not rel["targetId"].strip():
                    issues.append({"field": f"{base}.targetId", "message": "must be a non-empty string"})
                if "metadata" in rel and not isinstance(rel["metadata"], dict):
                    issues.append({"field": f"{base}.metadata", "message": "must be a plain object when provided"})
    return issues


# --------------------------------------------------------------------------- generation


def iso23247_profile(spec: schema.TwinSpec) -> dict:
    rels: list[dict] = []
    if spec.parent:
        rels.append({"type": "partOf", "targetId": schema.thing_id(spec.parent)})
    if spec.lifecycle_stage == "DTI":
        rels.append({"type": "instanceOf", "targetId": DTP_ID})
    else:
        rels.append({"type": "describes", "targetId": schema.thing_id("plant-01")})
    return {"omeCategory": spec.ome_category, "lifecycleStage": spec.lifecycle_stage,
            "globalId": spec.global_id, "relationships": rels}


def _design_features() -> dict[str, dict[str, Any]]:
    """Design-point feature values from a fresh simulator (normal scenario, t = 0)."""
    from kazakhmys.sim.engine import PlantEngine

    return PlantEngine(seed=23).twin_features()


def build_twins() -> dict[str, dict]:
    values = _design_features()
    nodes_by_twin: dict[str, list[str]] = {}
    for node, twin in schema.GLB_NODES.items():
        nodes_by_twin.setdefault(twin, []).append(node)
    setpoints_by_twin: dict[str, list[dict]] = {}
    for s in schema.SETPOINTS:
        setpoints_by_twin.setdefault(s.twin, []).append(
            {"key": s.key, "field": s.field, "min": s.min, "max": s.max, "max_step": s.max_step, "unit": s.unit,
             "nominal": s.nominal, "opcua_node": s.opcua_node})
    out: dict[str, dict] = {}
    # Parents first: TWINS is ordered so that every parent precedes its children.
    for spec in schema.TWINS:
        attrs: dict[str, Any] = {
            "name": spec.names["en"],
            "names": dict(spec.names),
            "_isType": False,
            "kind": spec.ome_category,
            "site": schema.HERO_SITE_ID,
            "simulated": True,
            "data_source": "physics-simulator",
            "iso23247": iso23247_profile(spec),
        }
        if spec.parent:
            attrs["_parents"] = schema.thing_id(spec.parent)
        if spec.name in nodes_by_twin:
            attrs["glb_nodes"] = nodes_by_twin[spec.name]
        if spec.name in setpoints_by_twin:
            attrs["setpoints"] = setpoints_by_twin[spec.name]
        if spec.lifecycle_stage == "DTP":
            attrs["document"] = {
                "store_ref": "dtp:flowsheet:v1",
                "design_basis": {
                    "ore_mt_per_year": schema.PLANT_FACTS["ore_mt_per_year"],
                    "feed_tph_sim": schema.NOMINAL_FEED_TPH,
                    "bond_wi_kwh_t_sim": schema.BOND_WI_NOMINAL_KWH_T,
                    "target_p80_um_sim": schema.TARGET_P80_UM,
                    "conc_grade_floor_pct_sim": schema.CONC_GRADE_FLOOR_PCT_SIM,
                },
                "setpoints_nominal_sim": {s.key: s.nominal for s in schema.SETPOINTS},
            }
        feats: dict[str, Any] = {}
        twin_values = values.get(spec.thing_id, {})
        for feat in spec.features:
            props: dict[str, Any] = {"value": twin_values.get(feat)}
            unit = schema.FEATURE_UNITS.get(feat)
            if unit:
                props["unit"] = unit
            props["channel"] = schema.feature_channel(feat)
            feats[feat] = {"properties": props}
        out[spec.thing_id] = {"policyId": DEFAULT_POLICY_ID, "attributes": attrs, "features": feats}
    return out


def validate_twins(twins: dict[str, dict]) -> list[str]:
    errors: list[str] = []
    if set(twins) != set(schema.TWIN_IDS):
        errors.append("twin ids differ from schema.TWIN_IDS")
    seen: set[str] = set()
    for tid, definition in twins.items():
        attrs = definition.get("attributes", {})
        for issue in validate_iso23247_profile(attrs.get("iso23247")):
            errors.append(f"{tid}: {issue['field']} {issue['message']}")
        parent = attrs.get("_parents")
        if parent is not None and parent not in seen:
            errors.append(f"{tid}: parent {parent} is not written before the child")
        seen.add(tid)
    return errors


def render(twins: dict[str, dict]) -> str:
    return json.dumps(twins, ensure_ascii=False, indent=2) + "\n"


# --------------------------------------------------------------------------- upload


def upsert(twins: dict[str, dict], *, via_extended_api: bool) -> dict[str, int]:
    from openegiz import OpenEgizClient

    client = OpenEgizClient(
        os.environ.get("EXTENDED_API_URL", "http://localhost:8085"),
        ditto_url=os.environ.get("DITTO_URL", "http://localhost:8080"),
        username=os.environ.get("DITTO_USER", "ditto"),
        password=os.environ.get("DITTO_PASSWORD", ""),
        bearer_token=os.environ.get("OPENEGIZ_TOKEN", ""),
        ca_cert=os.environ.get("DITTO_CA_CERT", ""),
        retries=20,
        retry_delay=3.0,
    )
    results: dict[str, int] = {}
    for tid, definition in twins.items():
        if via_extended_api:
            status, _ = client.upsert_twin(tid, definition)
        else:
            status = client.put_ditto_thing(tid, definition)
        results[tid] = status
    return results


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    mode = ap.add_mutually_exclusive_group()
    mode.add_argument("--write", action="store_true", help="regenerate twins.json from schema.py")
    mode.add_argument("--check", action="store_true", help="fail if twins.json is stale or invalid")
    ap.add_argument("--extended-api", action="store_true", help="upsert through Extended API (server-side ISO 23247 validation)")
    ap.add_argument("--file", default=str(TWINS_FILE))
    args = ap.parse_args(argv)

    if args.write:
        twins = build_twins()
        errors = validate_twins(twins)
        if errors:
            print("\n".join(errors), file=sys.stderr)
            return 1
        Path(args.file).write_text(render(twins), encoding="utf-8")
        print(f"wrote {len(twins)} twins to {args.file}")
        return 0

    on_disk = json.loads(Path(args.file).read_text(encoding="utf-8"))
    errors = validate_twins(on_disk)
    if args.check:
        if render(on_disk) != render(build_twins()):
            errors.append(f"{args.file} is stale; run setup_twins.py --write")
        if errors:
            print("\n".join(errors), file=sys.stderr)
            return 1
        print(f"twins.json OK: {len(on_disk)} twins, ISO 23247 profiles valid")
        return 0
    if errors:
        print("\n".join(errors), file=sys.stderr)
        return 1
    try:
        results = upsert(on_disk, via_extended_api=args.extended_api)
    except Exception as exc:
        print(f"FAILED   {exc}", file=sys.stderr)
        return 1
    for tid, status in results.items():
        print(f"{'created' if status == 201 else 'updated'}  {tid}")
    print(f"{len(results)} twins ready")
    return 0


if __name__ == "__main__":
    sys.exit(main())
