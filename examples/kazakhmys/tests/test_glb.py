"""GLB contract tests: the committed Shatyrkul model, its generator, validator and web loader.

Run: pytest examples/kazakhmys/tests/test_glb.py
"""

from __future__ import annotations

import importlib.util
import json
import shutil
import struct
import subprocess
import sys
from pathlib import Path

import pytest

KM_ROOT = Path(__file__).resolve().parents[1]
if str(KM_ROOT.parent) not in sys.path:
    sys.path.insert(0, str(KM_ROOT.parent))

from kazakhmys.common import schema  # noqa: E402


def _load(name: str):
    spec = importlib.util.spec_from_file_location(f"km_{name}", KM_ROOT / "scripts" / f"{name}.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


validate_glb = _load("validate_glb")
generate_glb = _load("generate_shatyrkul_glb")
GLB = KM_ROOT / schema.GLB_PATH


def _split(data: bytes) -> tuple[dict, bytes]:
    json_len = struct.unpack_from("<I", data, 12)[0]
    gltf = json.loads(data[20:20 + json_len])
    return gltf, data[20 + json_len:]


def _join(gltf: dict, rest: bytes) -> bytes:
    js = json.dumps(gltf).encode()
    js += b" " * ((4 - len(js) % 4) % 4)
    total = 20 + len(js) + len(rest)
    return struct.pack("<4sII", b"glTF", 2, total) + struct.pack("<I4s", len(js), b"JSON") + js + rest


def _mutated(edit) -> bytes:
    gltf, rest = _split(GLB.read_bytes())
    edit(gltf)
    return _join(gltf, rest)


def _node(gltf: dict, name: str) -> dict:
    return next(n for n in gltf["nodes"] if n.get("name") == name)


def test_committed_glb_passes_validator():
    errors, metrics = validate_glb.validate_file(GLB)
    assert errors == []
    assert metrics["canonical_nodes"] == 23
    assert 0 < metrics["triangles"] <= schema.GLB_MAX_TRIANGLES
    assert metrics["bytes"] <= schema.GLB_MAX_BYTES
    assert metrics["pivot_Mill_01_Drum_offset_m"] <= validate_glb.PIVOT_TOLERANCE_M
    assert metrics["pivot_Thickener_01_Rake_offset_m"] <= validate_glb.PIVOT_TOLERANCE_M


def test_validator_cli_exit_code():
    proc = subprocess.run([sys.executable, str(KM_ROOT / "scripts" / "validate_glb.py"), str(GLB)],
                          capture_output=True, text=True, check=False)
    assert proc.returncode == 0, proc.stdout + proc.stderr


def test_committed_glb_is_up_to_date_with_generator():
    data, _ = generate_glb.generate()
    assert data == GLB.read_bytes(), "re-run scripts/generate_shatyrkul_glb.py and commit the .glb"


def test_node_names_match_schema_exactly():
    gltf, _ = _split(GLB.read_bytes())
    names = [n.get("name") for n in gltf["nodes"]]
    for name in schema.GLB_NODE_NAMES:
        assert names.count(name) == 1, name
    assert len(schema.GLB_NODE_NAMES) == 23


def test_no_compression_or_required_extensions():
    gltf, _ = _split(GLB.read_bytes())
    assert not gltf.get("extensionsRequired")
    assert not any("draco" in e.lower() or "meshopt" in e.lower() for e in gltf.get("extensionsUsed", []))


@pytest.mark.parametrize("label, edit, needle", [
    ("draco", lambda g: g.update(extensionsRequired=["KHR_draco_mesh_compression"],
                                 extensionsUsed=["KHR_draco_mesh_compression"]), "extensionsRequired"),
    ("meshopt", lambda g: g.update(extensionsUsed=["EXT_meshopt_compression"]), "compression"),
    ("renamed", lambda g: _node(g, "SlurryPump_01").update(name="SlurryPump_1"), "missing canonical"),
    ("case", lambda g: _node(g, "Sump_01").update(name="sump_01"), "missing canonical"),
    ("duplicate", lambda g: _node(g, "Plant_Slab").update(name="Mill_01"), "duplicated canonical"),
    ("drum-rotated", lambda g: _node(g, "Mill_01_Drum").update(rotation=[0.0, 0.0, 0.38268343, 0.92387953]),
     "rest rotation"),
    ("rake-offset", lambda g: _node(g, "Thickener_01_Rake").update(matrix=[1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0,
                                                                            3, 0, 0, 1]), "no matrix"),
    ("z-up", lambda g: _node(g, "Shatyrkul_Plant").update(rotation=[0.70710678, 0.0, 0.0, 0.70710678]), "extent"),
    ("flow-reversed", lambda g: _node(g, "Shatyrkul_Plant").update(rotation=[0.0, 1.0, 0.0, 0.0]),
     "process flow"),
    ("external-buffer", lambda g: g["buffers"][0].update(uri="plant.bin"), "external uri"),
])
def test_validator_rejects(label, edit, needle):
    errors, _ = validate_glb.validate_bytes(_mutated(edit))
    assert errors, label
    assert any(needle in e for e in errors), (label, errors)


def test_validator_rejects_drum_detached_from_mill():
    def edit(g):
        mill_idx = next(i for i, n in enumerate(g["nodes"]) if n.get("name") == "Mill_01")
        drum_idx = next(i for i, n in enumerate(g["nodes"]) if n.get("name") == "Mill_01_Drum")
        g["nodes"][mill_idx]["children"].remove(drum_idx)
        root = next(n for n in g["nodes"] if n.get("name") == "Shatyrkul_Plant")
        root["children"].append(drum_idx)
    errors, _ = validate_glb.validate_bytes(_mutated(edit))
    assert any("direct child of Mill_01" in e for e in errors), errors


def test_validator_rejects_bad_container():
    data = bytearray(GLB.read_bytes())
    assert validate_glb.validate_bytes(b"glTF")[0]
    bad_magic = b"gltf" + bytes(data[4:])
    assert any("magic" in e for e in validate_glb.validate_bytes(bad_magic)[0])
    bad_version = bytes(data[:4]) + struct.pack("<I", 1) + bytes(data[8:])
    assert any("version" in e for e in validate_glb.validate_bytes(bad_version)[0])
    assert any("file size" in e for e in validate_glb.validate_bytes(bytes(data) + b"\0\0\0\0")[0])


def test_validator_enforces_triangle_budget(monkeypatch):
    monkeypatch.setattr(validate_glb.schema, "GLB_MAX_TRIANGLES", 1000)
    errors, _ = validate_glb.validate_file(GLB)
    assert any("triangles" in e for e in errors)


@pytest.mark.skipif(shutil.which("node") is None, reason="node is not installed")
def test_web_loader_binds_all_23_nodes():
    proc = subprocess.run(["node", str(KM_ROOT / "scripts" / "smoke_glb_loader.mjs"), str(GLB)],
                          capture_output=True, text=True, check=False, timeout=120)
    assert proc.returncode == 0, proc.stdout + proc.stderr
    summary = json.loads(proc.stdout.strip().splitlines()[-1])
    assert summary["ok"] and summary["bound"] == 23


# --------------------------------------------------------------------------- Grafana dashboard

generate_dashboard = _load("generate_grafana_dashboard")
DASHBOARD = KM_ROOT / "grafana" / "dashboard.json"


def test_dashboard_is_up_to_date_with_generator():
    committed = json.loads(DASHBOARD.read_text(encoding="utf-8"))
    assert committed == generate_dashboard.build(), "re-run scripts/generate_grafana_dashboard.py"


def test_dashboard_contract_uid_variable_and_datasource():
    dash = json.loads(DASHBOARD.read_text(encoding="utf-8"))
    assert dash["uid"] == "openegiz-kazakhmys"
    (var,) = dash["templating"]["list"]
    assert var["name"] == "thing"
    assert var["query"].split(",") == list(schema.TWIN_IDS)
    for panel in dash["panels"]:
        assert panel["datasource"] == {"type": "grafana-postgresql-datasource", "uid": "openegiz-telemetry"}
        for t in panel["targets"]:
            assert t["datasource"]["uid"] == "openegiz-telemetry"


def test_dashboard_gltf_panel_binds_all_23_nodes_to_schema_twins():
    dash = json.loads(DASHBOARD.read_text(encoding="utf-8"))
    (scene,) = [p for p in dash["panels"] if p["type"] == "openegiz-gltf-panel"]
    opts = scene["options"]
    assert opts["sceneUrl"].endswith("/shatyrkul-plant.glb")
    assert opts["selectionVariable"] == "thing"
    nodes = [b["node"] for b in opts["bindings"]]
    assert nodes == list(schema.GLB_NODE_NAMES)
    sql = scene["targets"][0]["rawSql"]
    for b in opts["bindings"]:
        assert b["thingId"] == schema.thing_id(schema.GLB_NODES[b["node"]])
        assert f" AS {b['field']}" in sql, b["field"]
        assert b["color"]["thresholds"], b["node"]


def test_dashboard_copy_hygiene():
    text = DASHBOARD.read_text(encoding="utf-8").lower()
    # Banned terms are split so the repo-wide hygiene grep does not match this test itself.
    banned_terms = tuple(a + b for a, b in (("akto", "gay"), ("акто", "гай"), ("23247", "-"), ("part", " 6"),
                                             ("часть", " 6"), ("supercomp", "uter"), ("lab_conc", "_cu"), ("est_conc", "_cu")))
    for banned in banned_terms:
        assert banned not in text, banned
