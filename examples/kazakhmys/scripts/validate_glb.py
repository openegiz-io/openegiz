#!/usr/bin/env python3
"""Validate a Shatyrkul plant `.glb` against STAGE2B_CONTRACT.md §8 and kazakhmys-contract.md §5.

Stdlib only. Exits 0 when every check passes, 1 otherwise (2 on unreadable input).

Checks:
  * GLB container: magic `glTF`, version 2, declared length == file size, JSON chunk first,
    optional BIN chunk, 4-byte chunk alignment, `asset.version == "2.0"`.
  * No compression: no `extensionsRequired` at all; no DRACO / meshopt in `extensionsUsed`;
    no external `uri` buffers or images (self-contained file).
  * Node set: each of the 23 canonical names (`schema.GLB_NODE_NAMES`, case-sensitive) occurs
    exactly once and is reachable from the default scene; helper nodes are allowed.
  * Pivots (`schema.GLB_PIVOTS`): `Mill_01_Drum` is a child of `Mill_01` and its local geometry is
    centred on its local X axis; `Thickener_01_Rake` is a child of `Thickener_01` and its local
    geometry is centred on its local Y axis. Both pivots carry no rotation or scale.
  * Budget: triangles (per mesh instance) <= 150 000, file size <= 15 MB, embedded textures
    <= 1024 px (PNG/JPEG header sizes).
  * Accessors: every buffer view lies inside the BIN chunk; every accessor fits its view;
    indices stay below the vertex count; triangle primitives only.
  * Frame sanity: +Y up and meters (world AABB |X| <= 42, |Z| <= 16, 0 < height <= 18, the
    horizontal extent exceeds the height, nothing sinks more than 1.5 m under the slab),
    origin inside the footprint, process flow -X -> +X
    (Crusher_01 < Mill_01 < CyclonePack_01 < FlotationBank_01 < Thickener_01 by world centre X).

Usage:
    python3 examples/kazakhmys/scripts/validate_glb.py [PATH] [--json]
"""

from __future__ import annotations

import argparse
import json
import math
import struct
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
KM_ROOT = HERE.parent
sys.path.insert(0, str(KM_ROOT.parent))

from kazakhmys.common import schema  # noqa: E402

DEFAULT_PATH = KM_ROOT / schema.GLB_PATH
COMPRESSION_EXTENSIONS = ("KHR_draco_mesh_compression", "EXT_meshopt_compression", "KHR_meshopt_compression")
FOOTPRINT_X = 42.0
FOOTPRINT_Z = 16.0
MAX_HEIGHT = 18.0
MAX_BELOW_SLAB = 1.5
PIVOT_TOLERANCE_M = 0.02
FLOW_ORDER = ("Crusher_01", "Mill_01", "CyclonePack_01", "FlotationBank_01", "Thickener_01")

COMPONENT = {5120: ("b", 1), 5121: ("B", 1), 5122: ("h", 2), 5123: ("H", 2), 5125: ("I", 4), 5126: ("f", 4)}
TYPE_SIZE = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT2": 4, "MAT3": 9, "MAT4": 16}


class GlbError(Exception):
    pass


# --------------------------------------------------------------------------- parsing

def parse_glb(data: bytes) -> tuple[dict, bytes]:
    if len(data) < 20:
        raise GlbError("file shorter than a GLB header")
    magic, version, length = struct.unpack_from("<4sII", data, 0)
    if magic != b"glTF":
        raise GlbError(f"bad magic {magic!r} (expected b'glTF')")
    if version != 2:
        raise GlbError(f"GLB container version {version} (expected 2)")
    if length != len(data):
        raise GlbError(f"header length {length} != file size {len(data)}")
    offset, chunks = 12, []
    while offset < length:
        if offset + 8 > length:
            raise GlbError("truncated chunk header")
        clen, ctype = struct.unpack_from("<I4s", data, offset)
        if clen % 4:
            raise GlbError(f"chunk {ctype!r} length {clen} not 4-byte aligned")
        start = offset + 8
        if start + clen > length:
            raise GlbError(f"chunk {ctype!r} overruns the file")
        chunks.append((ctype, data[start:start + clen]))
        offset = start + clen
    if not chunks or chunks[0][0] != b"JSON":
        raise GlbError("first chunk is not JSON")
    try:
        gltf = json.loads(chunks[0][1].decode("utf-8").rstrip(" \x00"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise GlbError(f"JSON chunk does not parse: {exc}") from exc
    bin_chunk = b""
    for ctype, payload in chunks[1:]:
        if ctype == b"BIN\x00":
            if bin_chunk:
                raise GlbError("more than one BIN chunk")
            bin_chunk = payload
    return gltf, bin_chunk


def read_accessor(gltf: dict, bin_chunk: bytes, index: int) -> list[tuple]:
    acc = gltf["accessors"][index]
    if "sparse" in acc:
        raise GlbError(f"accessor {index}: sparse accessors are not supported")
    fmt, size = COMPONENT[acc["componentType"]]
    ncomp = TYPE_SIZE[acc["type"]]
    count = acc["count"]
    if "bufferView" not in acc:
        return [(0,) * ncomp] * count
    view = gltf["bufferViews"][acc["bufferView"]]
    base = view.get("byteOffset", 0) + acc.get("byteOffset", 0)
    stride = view.get("byteStride") or size * ncomp
    out = []
    for i in range(count):
        out.append(struct.unpack_from(f"<{ncomp}{fmt}", bin_chunk, base + i * stride))
    return out


# --------------------------------------------------------------------------- transforms

def mat_identity():
    return [1.0 if i % 5 == 0 else 0.0 for i in range(16)]  # column-major


def mat_mul(a, b):
    out = [0.0] * 16
    for c in range(4):
        for r in range(4):
            out[c * 4 + r] = sum(a[k * 4 + r] * b[c * 4 + k] for k in range(4))
    return out


def node_local_matrix(node: dict):
    if "matrix" in node:
        return [float(v) for v in node["matrix"]]
    tx, ty, tz = node.get("translation", (0.0, 0.0, 0.0))
    qx, qy, qz, qw = node.get("rotation", (0.0, 0.0, 0.0, 1.0))
    sx, sy, sz = node.get("scale", (1.0, 1.0, 1.0))
    xx, yy, zz = qx * qx, qy * qy, qz * qz
    xy, xz, yz = qx * qy, qx * qz, qy * qz
    wx, wy, wz = qw * qx, qw * qy, qw * qz
    rot = [
        1 - 2 * (yy + zz), 2 * (xy + wz), 2 * (xz - wy),
        2 * (xy - wz), 1 - 2 * (xx + zz), 2 * (yz + wx),
        2 * (xz + wy), 2 * (yz - wx), 1 - 2 * (xx + yy),
    ]
    return [rot[0] * sx, rot[1] * sx, rot[2] * sx, 0.0,
            rot[3] * sy, rot[4] * sy, rot[5] * sy, 0.0,
            rot[6] * sz, rot[7] * sz, rot[8] * sz, 0.0,
            tx, ty, tz, 1.0]


def transform_point(m, p):
    x, y, z = p
    return (m[0] * x + m[4] * y + m[8] * z + m[12],
            m[1] * x + m[5] * y + m[9] * z + m[13],
            m[2] * x + m[6] * y + m[10] * z + m[14])


def aabb_corners(lo, hi):
    return [(x, y, z) for x in (lo[0], hi[0]) for y in (lo[1], hi[1]) for z in (lo[2], hi[2])]


class Box:
    def __init__(self):
        self.lo = [math.inf] * 3
        self.hi = [-math.inf] * 3

    def add(self, p):
        for i in range(3):
            self.lo[i] = min(self.lo[i], p[i])
            self.hi[i] = max(self.hi[i], p[i])

    def merge(self, other: "Box"):
        if other.empty:
            return
        self.add(other.lo)
        self.add(other.hi)

    @property
    def empty(self):
        return self.lo[0] > self.hi[0]

    @property
    def centre(self):
        return [(self.lo[i] + self.hi[i]) / 2 for i in range(3)]

    def as_list(self):
        return [[round(v, 3) for v in self.lo], [round(v, 3) for v in self.hi]]


# --------------------------------------------------------------------------- validation

def image_size(blob: bytes) -> tuple[int, int] | None:
    if blob[:8] == b"\x89PNG\r\n\x1a\n" and len(blob) >= 24:
        return struct.unpack(">II", blob[16:24])
    if blob[:2] == b"\xff\xd8":
        i = 2
        while i + 9 < len(blob):
            if blob[i] != 0xFF:
                i += 1
                continue
            marker = blob[i + 1]
            seg_len = struct.unpack(">H", blob[i + 2:i + 4])[0]
            if marker in (0xC0, 0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7, 0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF):
                h, w = struct.unpack(">HH", blob[i + 5:i + 9])
                return w, h
            i += 2 + seg_len
    return None


def validate_bytes(data: bytes) -> tuple[list[str], dict]:
    """Return (errors, metrics). Empty errors == pass."""
    errors: list[str] = []
    metrics: dict = {"bytes": len(data)}
    try:
        gltf, bin_chunk = parse_glb(data)
    except GlbError as exc:
        return [str(exc)], metrics

    if gltf.get("asset", {}).get("version") != "2.0":
        errors.append(f"asset.version is {gltf.get('asset', {}).get('version')!r} (expected '2.0')")
    if len(data) > schema.GLB_MAX_BYTES:
        errors.append(f"file is {len(data)} bytes (> {schema.GLB_MAX_BYTES})")

    # Compression / extensions.
    required = gltf.get("extensionsRequired") or []
    if required:
        errors.append(f"extensionsRequired must be empty, got {required}")
    used = gltf.get("extensionsUsed") or []
    banned = [e for e in used if e in COMPRESSION_EXTENSIONS or "draco" in e.lower() or "meshopt" in e.lower()]
    if banned:
        errors.append(f"compression extensions used: {banned}")
    for i, buf in enumerate(gltf.get("buffers", [])):
        if "uri" in buf:
            errors.append(f"buffer {i} references external uri (GLB must be self-contained)")
    if len(gltf.get("buffers", [])) > 1:
        errors.append("more than one buffer")
    for i, img in enumerate(gltf.get("images", [])):
        if "uri" in img:
            errors.append(f"image {i} references an external uri")

    # Buffer views and accessors.
    for i, view in enumerate(gltf.get("bufferViews", [])):
        end = view.get("byteOffset", 0) + view["byteLength"]
        if view.get("buffer", 0) != 0 or end > len(bin_chunk):
            errors.append(f"bufferView {i} lies outside the BIN chunk")
    for i, acc in enumerate(gltf.get("accessors", [])):
        if acc.get("componentType") not in COMPONENT or acc.get("type") not in TYPE_SIZE:
            errors.append(f"accessor {i}: bad componentType/type")
            continue
        if "bufferView" in acc:
            view = gltf["bufferViews"][acc["bufferView"]]
            _, size = COMPONENT[acc["componentType"]]
            ncomp = TYPE_SIZE[acc["type"]]
            stride = view.get("byteStride") or size * ncomp
            need = acc.get("byteOffset", 0) + stride * (acc["count"] - 1) + size * ncomp
            if need > view["byteLength"]:
                errors.append(f"accessor {i} overruns bufferView {acc['bufferView']}")
    if errors:
        return errors, metrics

    # Textures.
    max_px = 0
    for i, img in enumerate(gltf.get("images", [])):
        if "bufferView" not in img:
            continue
        view = gltf["bufferViews"][img["bufferView"]]
        blob = bin_chunk[view.get("byteOffset", 0):view.get("byteOffset", 0) + view["byteLength"]]
        size = image_size(blob)
        if size is None:
            errors.append(f"image {i}: not a PNG/JPEG")
            continue
        max_px = max(max_px, *size)
        if max(size) > schema.GLB_MAX_TEXTURE_PX:
            errors.append(f"image {i} is {size[0]}x{size[1]} (> {schema.GLB_MAX_TEXTURE_PX} px)")
    metrics["max_texture_px"] = max_px
    metrics["textures"] = len(gltf.get("images", []))

    # Scene graph.
    nodes = gltf.get("nodes", [])
    scene_index = gltf.get("scene", 0)
    scenes = gltf.get("scenes", [])
    if not scenes or scene_index >= len(scenes):
        return errors + ["no default scene"], metrics
    parent: dict[int, int] = {}
    for i, n in enumerate(nodes):
        for c in n.get("children", []):
            if c in parent:
                errors.append(f"node {c} has more than one parent")
            parent[c] = i

    mesh_cache: dict[int, tuple[Box, int]] = {}

    def mesh_info(mi: int) -> tuple[Box, int]:
        if mi in mesh_cache:
            return mesh_cache[mi]
        box, tris = Box(), 0
        for pi, prim in enumerate(gltf["meshes"][mi]["primitives"]):
            mode = prim.get("mode", 4)
            if mode not in (4, 5, 6):
                errors.append(f"mesh {mi} primitive {pi}: mode {mode} is not a triangle mode")
                continue
            if "extensions" in prim:
                errors.append(f"mesh {mi} primitive {pi}: primitive extensions {list(prim['extensions'])}")
            pos_acc = gltf["accessors"][prim["attributes"]["POSITION"]]
            if pos_acc["type"] != "VEC3" or pos_acc["componentType"] != 5126:
                errors.append(f"mesh {mi} primitive {pi}: POSITION must be float VEC3")
                continue
            positions = read_accessor(gltf, bin_chunk, prim["attributes"]["POSITION"])
            for p in positions:
                box.add(p)
            if "indices" in prim:
                idx = [i[0] for i in read_accessor(gltf, bin_chunk, prim["indices"])]
                if idx and max(idx) >= len(positions):
                    errors.append(f"mesh {mi} primitive {pi}: index out of range")
                n = len(idx)
            else:
                n = len(positions)
            tris += n // 3 if mode == 4 else max(0, n - 2)
        mesh_cache[mi] = (box, tris)
        return mesh_cache[mi]

    world: dict[int, list] = {}
    subtree_box: dict[int, Box] = {}
    reachable: set[int] = set()
    triangles = 0

    def visit(i: int, parent_matrix, depth=0) -> Box:
        nonlocal triangles
        if depth > 64 or i in reachable:
            errors.append(f"node {i}: cycle or excessive depth")
            return Box()
        reachable.add(i)
        node = nodes[i]
        m = mat_mul(parent_matrix, node_local_matrix(node))
        world[i] = m
        box = Box()
        if "mesh" in node:
            local_box, tris = mesh_info(node["mesh"])
            triangles += tris
            if not local_box.empty:
                for c in aabb_corners(local_box.lo, local_box.hi):
                    box.add(transform_point(m, c))
        for c in node.get("children", []):
            box.merge(visit(c, m, depth + 1))
        subtree_box[i] = box
        return box

    scene_box = Box()
    for root in scenes[scene_index].get("nodes", []):
        scene_box.merge(visit(root, mat_identity()))
    metrics["triangles"] = triangles
    metrics["nodes"] = len(nodes)
    metrics["meshes"] = len(gltf.get("meshes", []))
    metrics["materials"] = len(gltf.get("materials", []))
    metrics["world_aabb"] = scene_box.as_list()
    if triangles > schema.GLB_MAX_TRIANGLES:
        errors.append(f"{triangles} triangles (> {schema.GLB_MAX_TRIANGLES})")

    # Canonical names.
    by_name: dict[str, list[int]] = {}
    for i, n in enumerate(nodes):
        if "name" in n:
            by_name.setdefault(n["name"], []).append(i)
    required = schema.GLB_NODE_NAMES
    missing = [n for n in required if n not in by_name]
    dupes = [n for n in required if len(by_name.get(n, [])) > 1]
    unreachable = [n for n in required if n in by_name and not set(by_name[n]) & reachable]
    if missing:
        errors.append(f"missing canonical nodes: {missing}")
    if dupes:
        errors.append(f"duplicated canonical nodes: {dupes}")
    if unreachable:
        errors.append(f"canonical nodes not in the default scene: {unreachable}")
    near_miss = [n for n in by_name if n not in required and n.lower() in {r.lower() for r in required}]
    if near_miss:
        errors.append(f"case-variant node names shadow canonical names: {near_miss}")
    metrics["canonical_nodes"] = sum(1 for n in required if len(by_name.get(n, [])) == 1)
    metrics["helper_nodes"] = len(nodes) - metrics["canonical_nodes"]
    for name in required:
        if name in by_name and len(by_name[name]) == 1 and subtree_box.get(by_name[name][0], Box()).empty:
            errors.append(f"canonical node {name} has no geometry in its subtree")
    if missing or dupes:
        return errors, metrics

    idx = {n: by_name[n][0] for n in required}

    # Pivots.
    for child, (par, axis) in schema.GLB_PIVOTS.items():
        ci, pi = idx[child], idx[par]
        if parent.get(ci) != pi:
            errors.append(f"{child} must be a direct child of {par}")
        node = nodes[ci]
        rot = node.get("rotation", [0, 0, 0, 1])
        scale = node.get("scale", [1, 1, 1])
        if "matrix" in node:
            errors.append(f"{child} must use TRS (no matrix) so the stage can animate its rotation")
        if any(abs(a - b) > 1e-6 for a, b in zip(rot, (0, 0, 0, 1))) or any(abs(s - 1) > 1e-6 for s in scale):
            errors.append(f"{child} pivot must carry no rest rotation/scale (got rotation={rot}, scale={scale})")
        # Local geometry (own mesh + descendants, in the child's frame) centred on the axis.
        local = Box()

        def collect(i, m):
            n = nodes[i]
            if "mesh" in n:
                lb, _ = mesh_info(n["mesh"])
                for c in aabb_corners(lb.lo, lb.hi):
                    local.add(transform_point(m, c))
            for c in n.get("children", []):
                collect(c, mat_mul(m, node_local_matrix(nodes[c])))

        collect(ci, mat_identity())
        if local.empty:
            errors.append(f"{child} has no geometry")
            continue
        centre = local.centre
        off_axes = {"X": (1, 2), "Y": (0, 2), "Z": (0, 1)}[axis]
        off = max(abs(centre[a]) for a in off_axes)
        metrics[f"pivot_{child}_offset_m"] = round(off, 4)
        if off > PIVOT_TOLERANCE_M:
            errors.append(f"{child} geometry is not centred on its local {axis} axis (offset {off:.3f} m)")

    # Frame sanity.
    lo, hi = scene_box.lo, scene_box.hi
    if max(abs(lo[0]), abs(hi[0])) > FOOTPRINT_X:
        errors.append(f"|X| extent {max(abs(lo[0]), abs(hi[0])):.2f} m > {FOOTPRINT_X}")
    if max(abs(lo[2]), abs(hi[2])) > FOOTPRINT_Z:
        errors.append(f"|Z| extent {max(abs(lo[2]), abs(hi[2])):.2f} m > {FOOTPRINT_Z}")
    if not 0 < hi[1] <= MAX_HEIGHT:
        errors.append(f"top at y = {hi[1]:.2f} m (expected 0 < top <= {MAX_HEIGHT}; +Y up, meters)")
    if lo[1] < -MAX_BELOW_SLAB:
        errors.append(f"geometry reaches y = {lo[1]:.2f} m (more than {MAX_BELOW_SLAB} m below the slab)")
    if (hi[0] - lo[0]) <= (hi[1] - lo[1]) or (hi[2] - lo[2]) <= 0:
        errors.append("horizontal extent does not exceed height: up axis is probably not +Y")
    if not (lo[0] < 0 < hi[0] and lo[2] < 0 < hi[2]):
        errors.append("origin is not inside the footprint")
    xs = [subtree_box[idx[n]].centre[0] for n in FLOW_ORDER]
    metrics["flow_x"] = {n: round(x, 2) for n, x in zip(FLOW_ORDER, xs)}
    if any(a >= b for a, b in zip(xs, xs[1:])):
        errors.append(f"process flow is not -X -> +X: {metrics['flow_x']}")
    for name in required:
        b = subtree_box[idx[name]]
        if b.lo[1] < -0.05:
            errors.append(f"{name} dips below the slab top (min y {b.lo[1]:.2f})")
    return errors, metrics


def validate_file(path: Path) -> tuple[list[str], dict]:
    return validate_bytes(Path(path).read_bytes())


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="Validate the Shatyrkul plant .glb")
    ap.add_argument("path", nargs="?", type=Path, default=DEFAULT_PATH)
    ap.add_argument("--json", action="store_true", help="print metrics as JSON")
    args = ap.parse_args(argv)
    try:
        errors, metrics = validate_file(args.path)
    except OSError as exc:
        print(f"FAIL: cannot read {args.path}: {exc}", file=sys.stderr)
        return 2
    if args.json:
        print(json.dumps({"ok": not errors, "errors": errors, "metrics": metrics}, ensure_ascii=False, indent=2))
    else:
        for e in errors:
            print(f"FAIL: {e}")
        if not errors:
            print(f"OK: {args.path.name}: {metrics['triangles']} triangles, {metrics['bytes']} bytes, "
                  f"{metrics['canonical_nodes']}/23 canonical nodes, world AABB {metrics['world_aabb']}")
    return 1 if errors else 0


if __name__ == "__main__":
    raise SystemExit(main())
