#!/usr/bin/env python3
"""Generate the Shatyrkul concentrator maquette as an uncompressed binary glTF 2.0 file.

Pure standard library (no Blender, no numpy). Output is deterministic: the same source
always produces byte-identical bytes, so `tests/test_glb.py` can detect a stale model.

Frame (STAGE2B_CONTRACT.md §8.1, kazakhmys-contract.md §5):
  +Y up, meters, origin (0, 0, 0) = factory slab top centre, process flow -X -> +X
  (crusher west, thickener east), cutaway face toward +Z.

Every one of the 23 canonical node names in `schema.GLB_NODE_NAMES` appears exactly once.
Pivots: `Mill_01_Drum` is a child of `Mill_01` with its origin on the drum roll axis (local X);
`Thickener_01_Rake` is a child of `Thickener_01` with its origin on the tank centre axis
(local Y). Helper nodes (slab, building frame, root) are allowed and unbound.

Usage:
    python3 examples/kazakhmys/scripts/generate_shatyrkul_glb.py [--out PATH]

This is the procedural stand-in for the Blender export; a Blender-authored file that
passes `validate_glb.py` can replace it at the same path.
"""

from __future__ import annotations

import argparse
import json
import math
import struct
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
KM_ROOT = HERE.parent  # examples/kazakhmys
sys.path.insert(0, str(KM_ROOT.parent))  # examples/ -> `kazakhmys.common.schema`

from kazakhmys.common import schema  # noqa: E402

DEFAULT_OUT = KM_ROOT / schema.GLB_PATH

# --------------------------------------------------------------------------- materials

# Contract §7 `--mat-*` tokens (sRGB hex). glTF stores linear factors.
MATERIALS: dict[str, dict] = {
    "concrete": {"hex": "#c9c2b4", "metal": 0.0, "rough": 0.92},
    "concrete_dark": {"hex": "#a59d8e", "metal": 0.0, "rough": 0.9},
    "steel": {"hex": "#8e959b", "metal": 0.55, "rough": 0.42},
    "steel_dark": {"hex": "#4a5259", "metal": 0.5, "rough": 0.5},
    "brass": {"hex": "#b08d57", "metal": 0.7, "rough": 0.38},
    "copper_metal": {"hex": "#b5683f", "metal": 0.75, "rough": 0.34},
    "glass": {"hex": "#dfe7e6", "metal": 0.0, "rough": 0.12},
    # Thickener clear liquor: translucent so the rake below stays visible.
    "liquor": {"hex": "#dfe7e6", "metal": 0.0, "rough": 0.08, "alpha": 0.42},
    "pulp": {"hex": "#6f6a5f", "metal": 0.0, "rough": 0.55},
    "froth": {"hex": "#d9cfa8", "metal": 0.0, "rough": 0.7},
    "froth_copper": {"hex": "#b77a3c", "metal": 0.2, "rough": 0.5},
    "chalcopyrite": {"hex": "#c9a43a", "metal": 0.3, "rough": 0.6},
    "gate_monitor": {"hex": "#55606a", "metal": 0.4, "rough": 0.45},
    "rubber": {"hex": "#3f4144", "metal": 0.0, "rough": 0.85},
}
# Materials seen from inside (open-top tanks, hoods, troughs).
DOUBLE_SIDED = {"steel", "steel_dark", "concrete_dark", "glass", "froth", "pulp", "liquor"}


def srgb_to_linear(c: float) -> float:
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def hex_to_linear(h: str) -> list[float]:
    h = h.lstrip("#")
    return [round(srgb_to_linear(int(h[i:i + 2], 16) / 255.0), 6) for i in (0, 2, 4)] + [1.0]


# --------------------------------------------------------------------------- vector math

def v_add(a, b):
    return (a[0] + b[0], a[1] + b[1], a[2] + b[2])


def v_sub(a, b):
    return (a[0] - b[0], a[1] - b[1], a[2] - b[2])


def v_scale(a, s):
    return (a[0] * s, a[1] * s, a[2] * s)


def v_dot(a, b):
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]


def v_cross(a, b):
    return (a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0])


def v_len(a):
    return math.sqrt(v_dot(a, a))


def v_norm(a):
    n = v_len(a)
    return (a[0] / n, a[1] / n, a[2] / n) if n > 1e-12 else (0.0, 1.0, 0.0)


IDENTITY = ((1.0, 0.0, 0.0), (0.0, 1.0, 0.0), (0.0, 0.0, 1.0))


def m_apply(m, v):
    return (
        m[0][0] * v[0] + m[0][1] * v[1] + m[0][2] * v[2],
        m[1][0] * v[0] + m[1][1] * v[1] + m[1][2] * v[2],
        m[2][0] * v[0] + m[2][1] * v[1] + m[2][2] * v[2],
    )


def m_mul(a, b):
    return tuple(tuple(sum(a[i][k] * b[k][j] for k in range(3)) for j in range(3)) for i in range(3))


def rot_axis(axis, angle):
    x, y, z = v_norm(axis)
    c, s = math.cos(angle), math.sin(angle)
    t = 1 - c
    return (
        (t * x * x + c, t * x * y - s * z, t * x * z + s * y),
        (t * x * y + s * z, t * y * y + c, t * y * z - s * x),
        (t * x * z - s * y, t * y * z + s * x, t * z * z + c),
    )


def rot_y_to(d):
    """Rotation that maps +Y onto unit vector d."""
    d = v_norm(d)
    dot = d[1]
    if dot > 1 - 1e-9:
        return IDENTITY
    if dot < -1 + 1e-9:
        return rot_axis((1.0, 0.0, 0.0), math.pi)
    axis = v_cross((0.0, 1.0, 0.0), d)
    return rot_axis(axis, math.acos(max(-1.0, min(1.0, dot))))


RX90 = rot_axis((1, 0, 0), math.pi / 2)  # +Y -> +Z
RZ90 = rot_axis((0, 0, 1), -math.pi / 2)  # +Y -> +X


# --------------------------------------------------------------------------- primitive geometry
# Each generator returns (positions, normals, triangles) in local space; Part.add() transforms.

def g_box(sx, sy, sz):
    hx, hy, hz = sx / 2, sy / 2, sz / 2
    pos, nor, tris = [], [], []
    h = (hx, hy, hz)
    for axis in range(3):
        for sign in (1.0, -1.0):
            n = [0.0, 0.0, 0.0]
            n[axis] = sign
            u_axis, v_axis = [a for a in range(3) if a != axis]
            base = len(pos)
            for su, sv in ((-1, -1), (1, -1), (1, 1), (-1, 1)):
                p = [0.0, 0.0, 0.0]
                p[axis] = sign * h[axis]
                p[u_axis] = su * h[u_axis]
                p[v_axis] = sv * h[v_axis]
                pos.append(tuple(p))
                nor.append(tuple(n))
            tris += [(base, base + 1, base + 2), (base, base + 2, base + 3)]
    return pos, nor, tris


def g_frustum(r0, r1, y0, y1, seg=48, cap0=True, cap1=True, a0=0.0, a1=2 * math.pi):
    """Cylinder / cone frustum around +Y from y0 (radius r0) to y1 (radius r1).

    a0..a1 limits the sweep (partial shells such as gear guards); partial sweeps get no caps.
    """
    full = abs((a1 - a0) - 2 * math.pi) < 1e-9
    pos, nor, tris = [], [], []
    h = y1 - y0
    n_seg = seg if full else max(2, int(round(seg * (a1 - a0) / (2 * math.pi))))
    count = n_seg if full else n_seg + 1
    for i in range(count):
        a = a0 + (a1 - a0) * i / n_seg
        c, s = math.cos(a), math.sin(a)
        n = v_norm((c * h, r0 - r1, s * h))
        pos += [(r0 * c, y0, r0 * s), (r1 * c, y1, r1 * s)]
        nor += [n, n]
    for i in range(n_seg):
        j = (i + 1) % count
        a, b, c2, d = 2 * i, 2 * i + 1, 2 * j, 2 * j + 1
        tris += [(a, b, d), (a, d, c2)]
    if full:
        for y, r, cap, ny in ((y0, r0, cap0, -1.0), (y1, r1, cap1, 1.0)):
            if not cap or r <= 1e-6:
                continue
            centre = len(pos)
            pos.append((0.0, y, 0.0))
            nor.append((0.0, ny, 0.0))
            for i in range(seg):
                a = 2 * math.pi * i / seg
                pos.append((r * math.cos(a), y, r * math.sin(a)))
                nor.append((0.0, ny, 0.0))
            for i in range(seg):
                tris.append((centre, centre + 1 + i, centre + 1 + (i + 1) % seg))
    return pos, nor, tris


def g_annulus(r_in, r_out, y, seg=48, up=True):
    pos, nor, tris = [], [], []
    ny = 1.0 if up else -1.0
    for i in range(seg):
        a = 2 * math.pi * i / seg
        c, s = math.cos(a), math.sin(a)
        pos += [(r_in * c, y, r_in * s), (r_out * c, y, r_out * s)]
        nor += [(0.0, ny, 0.0), (0.0, ny, 0.0)]
    for i in range(seg):
        j = (i + 1) % seg
        tris += [(2 * i, 2 * i + 1, 2 * j + 1), (2 * i, 2 * j + 1, 2 * j)]
    return pos, nor, tris


def g_torus(big_r, small_r, seg=48, tube_seg=12):
    pos, nor, tris = [], [], []
    for i in range(seg):
        t = 2 * math.pi * i / seg
        ct, st = math.cos(t), math.sin(t)
        for j in range(tube_seg):
            p = 2 * math.pi * j / tube_seg
            cp, sp = math.cos(p), math.sin(p)
            pos.append(((big_r + small_r * cp) * ct, small_r * sp, (big_r + small_r * cp) * st))
            nor.append((cp * ct, sp, cp * st))
    for i in range(seg):
        for j in range(tube_seg):
            a = i * tube_seg + j
            b = ((i + 1) % seg) * tube_seg + j
            c = ((i + 1) % seg) * tube_seg + (j + 1) % tube_seg
            d = i * tube_seg + (j + 1) % tube_seg
            tris += [(a, b, c), (a, c, d)]
    return pos, nor, tris


def g_sphere(r, seg=16, rings=10, y_min_frac=-1.0, squash=1.0):
    """UV sphere; y_min_frac > -1 truncates the bottom (domes), squash scales Y."""
    pos, nor, tris = [], [], []
    lat0 = math.asin(max(-1.0, min(1.0, y_min_frac)))
    for k in range(rings + 1):
        lat = lat0 + (math.pi / 2 - lat0) * k / rings
        cl, sl = math.cos(lat), math.sin(lat)
        for i in range(seg + 1):
            a = 2 * math.pi * i / seg
            pos.append((r * cl * math.cos(a), r * sl * squash, r * cl * math.sin(a)))
            nor.append(v_norm((cl * math.cos(a), sl / max(squash, 1e-6), cl * math.sin(a))))
    row = seg + 1
    for k in range(rings):
        for i in range(seg):
            a = k * row + i
            b = a + row
            tris += [(a, b, b + 1), (a, b + 1, a + 1)]
    return pos, nor, tris


# --------------------------------------------------------------------------- mesh assembly

class Part:
    """Geometry of one glTF node, bucketed by material (one primitive per material)."""

    def __init__(self):
        self.buckets: dict[str, tuple[list, list, list]] = {}

    def add(self, mat, geom, at=(0.0, 0.0, 0.0), rot=IDENTITY):
        if mat not in MATERIALS:
            raise KeyError(mat)
        pos, nor, tris = geom
        bp, bn, bt = self.buckets.setdefault(mat, ([], [], []))
        base = len(bp)
        tp = [v_add(m_apply(rot, p), at) for p in pos]
        tn = [v_norm(m_apply(rot, n)) for n in nor]
        bp += tp
        bn += tn
        for a, b, c in tris:
            # Enforce CCW winding against the authored vertex normals.
            fn = v_cross(v_sub(tp[b], tp[a]), v_sub(tp[c], tp[a]))
            avg = v_add(v_add(tn[a], tn[b]), tn[c])
            if v_dot(fn, avg) < 0:
                b, c = c, b
            bt.append((base + a, base + b, base + c))
        return self

    # convenience shapes ---------------------------------------------------
    def box(self, mat, centre, size, rot=IDENTITY):
        return self.add(mat, g_box(*size), centre, rot)

    def cyl(self, mat, base, r, h, seg=48, axis="y", r_top=None, caps=(True, True), a0=0.0, a1=2 * math.pi):
        rot = {"y": IDENTITY, "x": RZ90, "z": RX90}[axis]
        return self.add(mat, g_frustum(r, r if r_top is None else r_top, 0.0, h, seg, caps[0], caps[1], a0, a1),
                        base, rot)

    def cyl_c(self, mat, centre, r, length, axis="y", seg=48, caps=(True, True)):
        """Cylinder centred on `centre` along a principal axis."""
        d = {"x": (1, 0, 0), "y": (0, 1, 0), "z": (0, 0, 1)}[axis]
        base = v_sub(centre, v_scale(d, length / 2))
        return self.cyl(mat, base, r, length, seg, axis, caps=caps)

    def rod(self, mat, a, b, r, seg=16, caps=(True, True)):
        d = v_sub(b, a)
        return self.add(mat, g_frustum(r, r, 0.0, v_len(d), seg, caps[0], caps[1]), a, rot_y_to(d))

    def pipe(self, mat, pts, r, seg=20, collar=True):
        """Polyline pipe: straight runs, spherical elbows, flanged ends."""
        for a, b in zip(pts, pts[1:]):
            self.rod(mat, a, b, r, seg, caps=(False, False))
        for p in pts[1:-1]:
            self.add(mat, g_sphere(r, seg, max(6, seg // 2)), p)
        for end, nxt in ((pts[0], pts[1]), (pts[-1], pts[-2])):
            d = v_norm(v_sub(nxt, end))
            if collar:
                self.add(mat, g_frustum(r * 1.45, r * 1.45, 0.0, 0.14, seg), v_sub(end, v_scale(d, 0.02)),
                         rot_y_to(d))
            else:
                self.add(mat, g_frustum(r, r, 0.0, 0.001, seg, True, False), end, rot_y_to(d))
        return self

    def torus(self, mat, centre, big_r, small_r, axis="y", seg=48, tube_seg=12):
        rot = {"y": IDENTITY, "x": RZ90, "z": RX90}[axis]
        return self.add(mat, g_torus(big_r, small_r, seg, tube_seg), centre, rot)

    def tri_count(self):
        return sum(len(t) for _, _, t in self.buckets.values())


class Node:
    def __init__(self, name, translation=(0.0, 0.0, 0.0), part: Part | None = None, extras=None):
        self.name = name
        self.translation = translation
        self.part = part
        self.children: list[Node] = []
        self.extras = extras or {}

    def add(self, *children):
        self.children += children
        return self


# --------------------------------------------------------------------------- the plant
# Layout follows contract §8.1. All coordinates below are world meters unless a node has a
# local frame (mill, thickener: geometry relative to the node translation).

def build_slab():
    p = Part()
    p.box("concrete", (0.0, -0.3, 0.0), (82.0, 0.6, 30.0))
    # Plinth front datum bar (cutaway face, +Z) and a darker skirt so the slab reads as a model base.
    p.box("concrete_dark", (0.0, -0.45, 15.02), (80.0, 0.22, 0.04))
    p.box("concrete_dark", (0.0, -0.75, 0.0), (81.4, 0.3, 29.4))
    # Expansion joints / bay lines, 2 mm proud of the slab so they never z-fight.
    for x in range(-36, 41, 8):
        p.box("concrete_dark", (float(x), 0.002, 0.0), (0.06, 0.004, 29.6))
    p.box("concrete_dark", (0.0, 0.002, 7.5), (81.6, 0.004, 0.06))
    p.box("concrete_dark", (0.0, 0.002, -7.5), (81.6, 0.004, 0.06))
    return Node("Plant_Slab", part=p)


def build_frame():
    """Back-row building columns and crane girder (north side, away from the cutaway face)."""
    p = Part()
    xs = [-40.0, -30.0, -20.0, -10.0, 0.0, 10.0, 20.0, 30.0, 40.0]
    for x in xs:
        p.box("concrete", (x, 0.25, -14.0), (1.2, 0.5, 1.2))
        p.box("concrete_dark", (x, 8.25, -14.0), (0.45, 15.5, 0.6))
        p.box("steel", (x, 12.0, -13.55), (0.3, 0.5, 0.35))  # crane bracket
    p.box("steel", (0.0, 16.15, -14.0), (80.6, 0.4, 0.4))  # eaves beam
    p.box("steel", (0.0, 12.4, -13.35), (80.4, 0.55, 0.32))  # crane rail girder
    return Node("Building_Frame", part=p)


def build_crusher():
    p = Part()
    p.box("concrete", (-34.0, 0.6, 0.0), (5.2, 1.2, 5.2))
    p.cyl("steel", (-34.0, 1.2, 0.0), 1.7, 2.0)
    p.cyl("steel_dark", (-34.0, 3.2, 0.0), 1.7, 0.9, r_top=1.25)
    p.torus("steel_dark", (-34.0, 3.2, 0.0), 1.72, 0.09)
    p.cyl("steel", (-34.0, 4.1, 0.0), 1.0, 1.6, r_top=2.3, caps=(False, False))  # feed hopper
    p.torus("steel_dark", (-34.0, 5.7, 0.0), 2.3, 0.07)
    p.cyl("pulp", (-34.0, 4.6, 0.0), 1.2, 0.6, r_top=1.95, caps=(False, True))  # ore in hopper
    # Discharge chute toward the conveyor tail (+X).
    p.box("steel_dark", (-31.9, 0.95, 0.0), (1.6, 0.7, 1.4))
    # Drive motor and belt guard on the +Z side.
    p.box("concrete", (-34.0, 0.55, 3.6), (2.2, 1.1, 1.6))
    p.cyl_c("brass", (-34.0, 1.75, 3.6), 0.55, 1.6, axis="x")
    p.box("steel_dark", (-35.2, 1.9, 2.6), (0.25, 1.0, 1.4))
    return Node("Crusher_01", part=p)


def build_aspiration():
    p = Part()
    cx, cz = -34.0, -11.0
    p.box("concrete", (cx, 0.15, cz), (6.0, 0.3, 3.6))
    for dx in (-2.4, 2.4):
        for dz in (-1.3, 1.3):
            p.box("steel_dark", (cx + dx, 1.4, cz + dz), (0.2, 2.2, 0.2))
    p.box("steel", (cx, 4.6, cz), (5.2, 3.6, 3.0))  # bag-filter housing
    for dx in (-1.3, 1.3):  # collection hoppers
        p.add("steel", g_frustum(0.25, 1.15, 0.0, 1.6, 4, True, False), (cx + dx, 2.5, cz),
              rot_axis((0, 1, 0), math.pi / 4))
    p.box("steel_dark", (cx, 6.5, cz), (5.4, 0.2, 3.2))
    p.cyl_c("steel", (cx + 3.7, 1.4, cz), 0.95, 0.8, axis="z")  # fan scroll
    p.box("brass", (cx + 3.7, 0.9, cz + 1.0), (0.9, 0.8, 0.8))
    p.pipe("steel", [(cx + 3.7, 1.4, cz - 0.5), (cx + 3.7, 1.4, cz - 1.2), (cx + 3.7, 9.5, cz - 1.2)], 0.35)
    # Extraction duct from the crusher hopper hood.
    p.pipe("steel", [(cx, 6.7, cz + 1.2), (cx, 7.4, cz + 1.2), (cx, 7.4, -2.6), (cx, 5.9, -2.6)], 0.28)
    return Node("Aspiration_01", part=p)


TAIL = (-32.4, 1.25, 0.0)
HEAD = (-20.0, 7.55, 0.0)


def build_conveyor():
    p = Part()
    d = v_norm(v_sub(HEAD, TAIL))
    length = v_len(v_sub(HEAD, TAIL))
    mid = v_scale(v_add(TAIL, HEAD), 0.5)
    pitch = math.atan2(d[1], d[0])
    rot = rot_axis((0, 0, 1), pitch)
    # Stringers, belt, ore ribbon (ore ribbon is the stage tint target).
    for dz in (-0.62, 0.62):
        p.box("steel_dark", v_add(mid, (0.0, 0.0, dz)), (length, 0.32, 0.1), rot)
    p.box("rubber", v_add(mid, m_apply(rot, (0.0, 0.17, 0.0))), (length, 0.05, 1.1), rot)
    p.add("pulp", g_frustum(0.38, 0.38, -length / 2, length / 2, 10, True, True, math.pi / 2, 1.5 * math.pi),
          v_add(mid, m_apply(rot, (0.0, 0.2, 0.0))), m_mul(rot, RZ90))
    # Head and tail pulleys.
    for end in (TAIL, HEAD):
        p.cyl_c("steel", end, 0.3, 1.3, axis="z", seg=24)
    # Trestle legs to the slab.
    for k in range(1, 6):
        t = k / 6.0
        x = TAIL[0] + (HEAD[0] - TAIL[0]) * t
        y = TAIL[1] + (HEAD[1] - TAIL[1]) * t
        for dz in (-0.62, 0.62):
            p.box("steel_dark", (x, (y - 0.16) / 2, dz), (0.16, y - 0.16, 0.16))
        p.box("steel_dark", (x, y * 0.45, 0.0), (0.1, 0.1, 1.24))
    p.box("brass", v_add(HEAD, (0.6, 0.15, -1.0)), (0.9, 0.7, 0.7))  # head drive
    return Node("FeedConveyor_01", part=p)


MILL_X = -14.0
MILL_AXIS_Y = 4.0
DRUM_R = 2.8
DRUM_HALF = 4.0


def build_mill():
    """Mill_01 (housing, pedestals, chutes) with children Mill_01_Drum and Mill_01_Drive."""
    housing = Part()
    for sx in (-1.0, 1.0):
        x = sx * (DRUM_HALF + 1.0)
        housing.box("concrete", (x, 1.1, 0.0), (1.6, 2.2, 5.0))  # pedestal
        housing.box("steel_dark", (x, 2.55, 0.0), (1.3, 0.7, 2.0))  # trunnion bearing block
        housing.cyl_c("steel", (x, MILL_AXIS_Y - 0.55, 0.0), 0.7, 1.2, axis="x", seg=32)
    housing.box("concrete", (0.0, 0.12, 0.0), (11.6, 0.24, 6.4))
    # Feed chute (west) and discharge hood (east), local to the mill frame.
    housing.add("steel", g_frustum(0.55, 1.1, 0.0, 2.6, 4, False, False), (-(DRUM_HALF + 2.2), 4.9, 0.0),
                rot_axis((0, 1, 0), math.pi / 4))
    housing.pipe("steel", [(-(DRUM_HALF + 2.2), 4.95, 0.0), (-(DRUM_HALF + 1.4), MILL_AXIS_Y, 0.0),
                           (-(DRUM_HALF + 0.6), MILL_AXIS_Y, 0.0)], 0.42, collar=False)
    housing.box("steel", (DRUM_HALF + 1.9, 3.3, 0.0), (1.8, 3.2, 2.6))
    housing.cyl_c("steel_dark", (DRUM_HALF + 1.2, MILL_AXIS_Y, 0.0), 0.95, 1.6, axis="x", seg=32)  # trommel
    # Gear guard over the girth gear: a half shell over the top and back, open toward the cutaway (+Z).
    housing.add("steel_dark", g_frustum(DRUM_R + 0.55, DRUM_R + 0.55, -0.45, 0.45, 64, False, False,
                                        math.pi * 0.6, math.pi * 1.6),
                (2.6, MILL_AXIS_Y, 0.0), RZ90)
    housing.box("steel_dark", (2.6, 0.9, -2.1), (1.2, 1.8, 0.4))

    drum = Part()  # local origin on the roll axis; axis = local X
    drum.add("steel", g_frustum(DRUM_R, DRUM_R, -DRUM_HALF + 0.7, DRUM_HALF - 0.7, 72, False, False),
             (0.0, 0.0, 0.0), RZ90)
    for sx in (-1.0, 1.0):  # conical heads to the trunnions
        drum.add("steel", g_frustum(DRUM_R, 0.75, 0.0, 0.7, 72, False, True), (sx * (DRUM_HALF - 0.7), 0.0, 0.0),
                 RZ90 if sx > 0 else rot_axis((0, 0, 1), math.pi / 2))
        drum.cyl_c("steel_dark", (sx * (DRUM_HALF + 0.3), 0.0, 0.0), 0.62, 0.6, axis="x", seg=32)
    for x in (-2.4, -0.8, 0.8):  # shell flange rings / liner bolt rows
        drum.torus("steel_dark", (x, 0.0, 0.0), DRUM_R + 0.01, 0.045, axis="x", seg=72, tube_seg=6)
    # Girth gear: a brass ring, so drum rotation reads clearly.
    drum.cyl_c("brass", (2.6, 0.0, 0.0), DRUM_R + 0.32, 0.36, axis="x", seg=72)
    for k in range(12):  # inspection hatches as rotation cues
        a = 2 * math.pi * k / 12
        drum.box("steel_dark", (-1.6, math.cos(a) * (DRUM_R + 0.03), math.sin(a) * (DRUM_R + 0.03)),
                 (0.7, 0.06, 0.5), rot_axis((1, 0, 0), a - math.pi / 2))

    drive = Part()  # local frame: centred under the pinion, +Z away from the mill
    drive.box("concrete", (0.0, 0.45, 0.6), (2.2, 0.9, 4.4))
    drive.box("steel_dark", (0.0, 1.7, -0.6), (1.4, 1.6, 1.6))  # gearbox
    drive.cyl_c("copper_metal", (0.0, 1.95, 1.7), 0.85, 2.4, axis="z", seg=48)  # motor
    for dz in (0.85, 1.25, 1.65, 2.05, 2.45):  # cooling fins
        drive.torus("copper_metal", (0.0, 1.95, dz), 0.88, 0.035, axis="z", seg=48, tube_seg=6)
    drive.cyl_c("steel", (0.0, 1.95, 3.0), 0.55, 0.2, axis="z", seg=32)
    drive.pipe("steel", [(0.0, 1.95, -1.4), (0.0, 1.95, -2.9)], 0.16, seg=16)  # pinion shaft
    drive.box("brass", (0.9, 2.9, 2.0), (0.5, 0.4, 0.5))  # terminal box

    mill = Node("Mill_01", translation=(MILL_X, 0.0, 0.0), part=housing)
    mill.add(
        Node("Mill_01_Drum", translation=(0.0, MILL_AXIS_Y, 0.0), part=drum,
             extras={"pivot": "roll axis", "rotationAxis": "X"}),
        Node("Mill_01_Drive", translation=(2.6, 0.0, 6.0), part=drive),
    )
    return mill


SUMP = (-7.6, 0.0, 0.0)
PUMP = (-4.4, 1.25, 2.8)
CYC = (-3.0, 0.0, 0.0)
DECK_Y = 8.8


def build_sump():
    p = Part()
    x, _, z = SUMP
    w, h, d, t = 3.0, 3.0, 3.0, 0.18
    p.box("concrete", (x, h / 2, z - d / 2 + t / 2), (w, h, t))
    p.box("concrete", (x, h / 2, z + d / 2 - t / 2), (w, h, t))
    p.box("concrete", (x - w / 2 + t / 2, h / 2, z), (t, h, d - 2 * t))
    p.box("concrete", (x + w / 2 - t / 2, h / 2, z), (t, h, d - 2 * t))
    p.box("concrete", (x, 0.1, z), (w - 2 * t, 0.2, d - 2 * t))
    p.box("pulp", (x, 2.35, z), (w - 2 * t - 0.01, 0.04, d - 2 * t - 0.01))  # slurry surface
    p.box("steel_dark", (x, h + 0.04, z), (w + 0.1, 0.08, 0.12))  # level probe bridge
    p.cyl("steel", (x, 1.4, z), 0.06, h - 1.36, seg=12)
    # Discharge chute from the mill trommel into the sump.
    p.box("steel", (x - 0.4, 3.45, z), (1.2, 0.9, 1.6))
    return Node("Sump_01", part=p)


def build_pump():
    p = Part()
    x, y, z = PUMP
    p.box("concrete", (x + 0.9, 0.2, z), (3.4, 0.4, 1.6))
    p.box("steel_dark", (x + 0.9, 0.48, z), (3.2, 0.16, 1.3))
    p.cyl_c("steel", (x, y, z), 0.78, 0.72, axis="x", seg=48)  # volute casing
    p.torus("steel_dark", (x - 0.36, y, z), 0.78, 0.06, axis="x", tube_seg=8)
    p.torus("steel_dark", (x + 0.36, y, z), 0.78, 0.06, axis="x", tube_seg=8)
    p.box("steel_dark", (x, 0.82, z), (0.6, 0.5, 0.9))
    p.cyl_c("steel_dark", (x + 0.75, y, z), 0.32, 0.8, axis="x", seg=24)  # bearing frame
    p.cyl_c("brass", (x + 1.85, y, z), 0.5, 1.4, axis="x", seg=48)  # motor
    p.cyl_c("steel", (x + 2.6, y, z), 0.38, 0.12, axis="x", seg=32)
    # Copper derate ring around the bearing frame (stage tints it on interlock).
    p.torus("copper_metal", (x + 0.75, y, z), 0.42, 0.05, axis="x", tube_seg=8)
    return Node("SlurryPump_01", part=p)


def build_cyclones():
    p = Part()
    cx, _, cz = CYC
    half = 1.9
    for dx in (-half, half):
        for dz in (-half, half):
            p.box("steel_dark", (cx + dx, DECK_Y / 2, cz + dz), (0.24, DECK_Y, 0.24))
            p.box("concrete", (cx + dx, 0.15, cz + dz), (0.7, 0.3, 0.7))
    for dz in (-half, half):
        p.box("steel_dark", (cx, DECK_Y / 2, cz + dz), (2 * half, 0.12, 0.12),
              rot_axis((0, 0, 1), math.atan2(DECK_Y - 1, 2 * half)))
    p.box("steel", (cx, DECK_Y, cz), (2 * half + 0.6, 0.14, 2 * half + 0.6))  # deck
    for k, (a, b) in enumerate((((-1, 1), (1, 1)), ((1, 1), (1, -1)), ((1, -1), (-1, -1)))):
        pa = (cx + a[0] * (half + 0.3), DECK_Y + 1.05, cz + a[1] * (half + 0.3))
        pb = (cx + b[0] * (half + 0.3), DECK_Y + 1.05, cz + b[1] * (half + 0.3))
        p.rod("steel", pa, pb, 0.035, 8)
    for sx in (-1, 1):
        for sz in (-1, 1):
            p.rod("steel", (cx + sx * (half + 0.3), DECK_Y, cz + sz * (half + 0.3)),
                  (cx + sx * (half + 0.3), DECK_Y + 1.05, cz + sz * (half + 0.3)), 0.035, 8)
    p.cyl("steel_dark", (cx, DECK_Y + 0.07, cz), 0.62, 2.3, seg=40)  # central distributor
    p.cyl("steel", (cx, DECK_Y + 2.37, cz), 0.62, 0.35, r_top=0.3, seg=40)
    n_cyc, ring = 6, 1.45
    for k in range(n_cyc):
        a = 2 * math.pi * (k + 0.5) / n_cyc
        x, z = cx + ring * math.cos(a), cz + ring * math.sin(a)
        p.cyl("steel", (x, DECK_Y + 0.55, z), 0.08, 1.75, r_top=0.32, seg=24, caps=(True, False))  # cone
        p.cyl("steel", (x, DECK_Y + 2.3, z), 0.32, 0.75, seg=24)  # cylinder section
        p.torus("steel_dark", (x, DECK_Y + 2.3, z), 0.33, 0.035, tube_seg=6, seg=24)
        p.rod("steel_dark", (cx + 0.55 * math.cos(a), DECK_Y + 2.0, cz + 0.55 * math.sin(a)),
              (x - 0.3 * math.cos(a), DECK_Y + 2.6, z - 0.3 * math.sin(a)), 0.1, 12)  # feed inlet
        p.rod("steel", (x, DECK_Y + 3.05, z), (x, DECK_Y + 3.7, z), 0.1, 12)  # vortex finder
        p.rod("steel", (x, DECK_Y + 3.7, z), (cx + 0.25 * math.cos(a), DECK_Y + 3.95, cz + 0.25 * math.sin(a)),
              0.1, 12)
    p.cyl("steel", (cx, DECK_Y + 3.65, cz), 0.45, 0.7, seg=32)  # overflow collector
    p.cyl("steel_dark", (cx, DECK_Y - 0.55, cz), 0.9, 0.5, r_top=1.7, seg=40, caps=(True, False))  # u/f launder
    return Node("CyclonePack_01", part=p)


FLOT_XS = (5.6, 8.6, 11.6, 14.6, 17.6)
CELL_R = 1.3
CELL_Y0 = 0.6
CELL_TOP = 4.2


def build_flotation_bank():
    p = Part()
    p.box("concrete", (11.6, 0.15, 0.0), (15.4, 0.3, 4.6))
    for x in FLOT_XS:
        for dz in (-1.0, 1.0):
            p.box("steel_dark", (x, 0.45, dz), (2.0, 0.3, 0.22))
        p.cyl("steel", (x, CELL_Y0, 0.0), CELL_R, CELL_TOP - CELL_Y0, seg=56, caps=(True, False))
        p.torus("steel_dark", (x, CELL_TOP, 0.0), CELL_R + 0.02, 0.05, tube_seg=6, seg=56)
        p.torus("steel_dark", (x, 1.8, 0.0), CELL_R + 0.01, 0.035, tube_seg=6, seg=56)
        p.cyl("steel_dark", (x, CELL_TOP + 0.35, 0.0), 0.08, 0.6, seg=12)  # rotor shaft
        p.box("brass", (x, CELL_TOP + 1.05, 0.0), (0.7, 0.55, 0.7))  # mechanism motor
    # Mechanism bridge beam (on the -Z side so the froth stays visible from the cutaway face).
    p.box("steel_dark", (11.6, CELL_TOP + 0.7, 0.0), (14.2, 0.25, 0.3))
    for x in (4.2, 19.0):
        p.box("steel_dark", (x, (CELL_TOP + 0.7) / 2, 0.0), (0.2, CELL_TOP + 0.7, 0.2))
    # Feed box (west) and tailings box (east).
    p.box("steel", (3.7, 3.3, 0.0), (1.0, 2.2, 1.6))
    p.box("steel", (19.5, 2.0, 0.0), (1.0, 3.6, 1.6))
    # Concentrate launder along the cutaway (+Z) side.
    lz = CELL_R + 0.35
    p.box("steel", (11.6, CELL_TOP - 0.55, lz + 0.3), (15.0, 0.08, 0.7))
    p.box("steel", (11.6, CELL_TOP - 0.3, lz + 0.64), (15.0, 0.55, 0.06))
    for x in FLOT_XS:  # inter-cell connectors
        if x != FLOT_XS[-1]:
            p.box("steel_dark", (x + 1.5, 2.2, 0.0), (0.6, 0.7, 0.9))
    return Node("FlotationBank_01", part=p)


def build_froth():
    p = Part()
    for x in FLOT_XS:
        p.add("froth", g_sphere(CELL_R - 0.04, 40, 6, y_min_frac=0.0, squash=0.18), (x, CELL_TOP - 0.22, 0.0))
        # Copper-loaded crest bubbles (low dome) feed the stage's copper-malachite sheen.
        for k in range(5):
            a = 2 * math.pi * k / 5 + x
            r = 0.55
            p.add("froth_copper", g_sphere(0.2, 12, 4, y_min_frac=0.0, squash=0.5),
                  (x + r * math.cos(a), CELL_TOP - 0.06, r * math.sin(a)))
        # Froth lip spilling into the launder.
        p.box("froth", (x, CELL_TOP - 0.12, CELL_R + 0.12), (1.5, 0.1, 0.3))
    p.box("froth_copper", (11.6, CELL_TOP - 0.45, CELL_R + 0.65), (14.8, 0.06, 0.6))  # launder flow
    return Node("FlotationFroth_01", part=p)


def build_air_header():
    p = Part()
    y, z = CELL_TOP + 1.65, -0.9
    p.pipe("steel", [(2.4, 0.4, -2.6), (2.4, y, -2.6), (2.4, y, z), (18.6, y, z)], 0.2)
    for x in FLOT_XS:
        p.pipe("steel", [(x - 0.35, y, z), (x - 0.35, CELL_TOP + 0.3, z), (x - 0.35, CELL_TOP + 0.3, -0.35)],
               0.08, seg=12)
        p.cyl_c("brass", (x - 0.35, y - 0.4, z), 0.12, 0.25, axis="y", seg=16)  # control valve
    p.box("brass", (2.4, 0.9, -3.4), (1.6, 1.2, 1.2))  # blower package
    p.cyl_c("steel", (2.4, 0.9, -2.6), 0.42, 0.6, axis="z", seg=32)
    return Node("AirHeader_Flotation", part=p)


DOSER = (6.8, 0.0, -6.0)


def build_doser():
    p = Part()
    x, _, z = DOSER
    p.box("concrete", (x, 0.15, z), (4.2, 0.3, 2.4))
    p.box("steel_dark", (x, 0.4, z), (4.0, 0.2, 2.2))
    for dx, mat in ((-1.0, "glass"), (1.0, "glass")):
        p.cyl("steel", (x + dx, 0.5, z), 0.75, 0.15, seg=40)
        p.cyl(mat, (x + dx, 0.65, z), 0.72, 1.9, seg=40)
        p.cyl("steel", (x + dx, 2.55, z), 0.75, 0.15, r_top=0.6, seg=40)
        p.cyl("brass", (x + dx, 2.7, z), 0.12, 0.35, seg=16)  # agitator drive
    p.box("brass", (x, 0.85, z + 0.85), (1.2, 0.7, 0.4))  # metering pumps
    p.pipe("chalcopyrite", [(x, 0.95, z + 1.05), (x, 0.95, -1.4), (x, 4.85, -1.4), (4.0, 4.85, -1.4),
                            (4.0, 4.85, -0.6)], 0.05, seg=10)
    p.cyl_c("brass", (x, 3.3, -1.4), 0.1, 0.3, axis="y", seg=16)  # dosing valve
    return Node("ReagentDoser_01", part=p)


THICK_X = 28.0
THICK_R = 6.4
THICK_H = 3.6


def build_thickener():
    tank = Part()  # local frame: tank centre axis at origin
    tank.cyl("concrete", (0.0, 0.0, 0.0), THICK_R + 0.35, 0.4, seg=96)
    tank.cyl("concrete_dark", (0.0, 0.4, 0.0), THICK_R, THICK_H - 0.4, seg=96, caps=(False, False))
    tank.torus("concrete", (0.0, THICK_H, 0.0), THICK_R + 0.08, 0.14, seg=96, tube_seg=8)
    tank.add("liquor", g_annulus(1.3, THICK_R - 0.02, THICK_H - 0.35, 96), (0.0, 0.0, 0.0))  # clear liquor
    tank.box("steel", (0.0, THICK_H - 0.35, THICK_R + 0.2), (1.2, 0.3, 0.5))  # overflow launder lip
    tank.add("pulp", g_annulus(0.0, THICK_R - 0.02, 0.42, 96), (0.0, 0.0, 0.0))  # settled bed
    # Bridge from the west rim to the centre drive (walkway + handrail).
    tank.box("steel_dark", (-THICK_R / 2, THICK_H + 0.75, 0.0), (THICK_R + 0.5, 0.4, 1.0))
    tank.box("steel", (-THICK_R / 2, THICK_H + 0.97, 0.0), (THICK_R + 0.5, 0.04, 1.1))
    for dz in (-0.55, 0.55):
        tank.rod("steel", (-THICK_R - 0.2, THICK_H + 1.95, dz), (-0.8, THICK_H + 1.95, dz), 0.035, 8)
    tank.cyl("steel", (0.0, 2.1, 0.0), 1.3, 1.9, seg=48, caps=(False, False))  # feedwell
    tank.cyl("steel_dark", (0.0, THICK_H + 0.55, 0.0), 0.9, 0.9, seg=48)  # drive head
    tank.cyl("brass", (0.0, THICK_H + 1.45, 0.0), 0.45, 0.6, seg=32)
    for k in range(8):  # rim posts
        a = 2 * math.pi * k / 8 + math.pi / 8
        tank.box("steel_dark", ((THICK_R + 0.4) * math.cos(a), 0.2, (THICK_R + 0.4) * math.sin(a)),
                 (0.5, 0.4, 0.5))
    tank.pipe("steel", [(-THICK_R - 1.2, 0.35, 2.6), (-1.0, 0.35, 2.6), (0.0, 0.35, 0.0)], 0.18, seg=16)  # u/f

    rake = Part()  # local frame: origin on the tank centre axis, rotates about local Y
    rake.cyl("steel", (0.0, 0.55, 0.0), 0.22, THICK_H - 0.4, seg=24)
    for k in range(2):
        a = math.pi * k
        c, s = math.cos(a), math.sin(a)
        rot = rot_axis((0, 1, 0), -a)
        reach = THICK_R - 0.5
        rake.box("steel_dark", (c * reach / 2, 0.75, s * reach / 2), (reach, 0.22, 0.22), rot)
        rake.rod("steel_dark", (0.0, 2.6, 0.0), (c * reach * 0.85, 0.86, s * reach * 0.85), 0.07, 10)
        for j in range(1, 7):  # angled plough blades
            r = reach * j / 7
            blade = m_mul(rot, rot_axis((0, 1, 0), math.radians(35)))
            rake.box("steel", (c * r, 0.58, s * r), (0.9, 0.3, 0.05), blade)
    # Two short arms at 90 degrees (helps the rotation read at low speed).
    for a in (math.pi / 2, 3 * math.pi / 2):
        c, s = math.cos(a), math.sin(a)
        rake.box("steel_dark", (c * 1.2, 0.75, s * 1.2), (2.4, 0.18, 0.18), rot_axis((0, 1, 0), -a))

    thick = Node("Thickener_01", translation=(THICK_X, 0.0, 0.0), part=tank)
    thick.add(Node("Thickener_01_Rake", translation=(0.0, 0.0, 0.0), part=rake,
                   extras={"pivot": "tank centre axis", "rotationAxis": "Y"}))
    return thick


def build_power_bus():
    p = Part()
    y, z = 11.0, -8.0
    x0, x1 = -37.0, 32.0
    p.box("steel_dark", ((x0 + x1) / 2, y, z), (x1 - x0, 0.5, 0.7))  # busway enclosure
    p.box("copper_metal", ((x0 + x1) / 2, y + 0.3, z), (x1 - x0 - 0.4, 0.1, 0.5))  # bus bars (load band)
    for x in range(-36, 33, 8):
        p.box("steel", (float(x), (y - 0.25) / 2, z), (0.28, y - 0.25, 0.28))
        p.box("steel", (float(x), y - 0.35, z), (0.5, 0.2, 0.9))
        p.box("concrete", (float(x), 0.15, z), (0.8, 0.3, 0.8))
    # Drops to the big loads: crusher, mill drive, pump, flotation mechanisms.
    p.box("brass", (x0 - 0.6, 6.0, z), (1.6, 3.0, 1.2))  # incomer switchgear
    for xd in (-34.0, -11.4, -2.6, 11.6):
        p.pipe("steel_dark", [(xd, y - 0.25, z), (xd, y - 0.9, z), (xd, y - 0.9, z + 1.2)], 0.07, seg=10)
    return Node("PowerBus_01", part=p)


def build_pipes():
    nodes = []
    r = 0.22
    # Mill discharge -> sump -> pump suction; pump discharge -> cyclone distributor.
    feed = Part().pipe("steel", [
        (SUMP[0] + 1.5, 0.75, 1.0), (SUMP[0] + 2.3, 0.75, 1.0), (SUMP[0] + 2.3, PUMP[1], PUMP[2]),
        (PUMP[0] - 0.4, PUMP[1], PUMP[2])], r).pipe("steel", [
            (PUMP[0], PUMP[1] + 0.78, PUMP[2]), (PUMP[0], DECK_Y + 1.6, PUMP[2]),
            (CYC[0], DECK_Y + 1.6, PUMP[2]), (CYC[0], DECK_Y + 1.6, 0.62)], r)
    nodes.append(Node("SlurryPipe_Feed", part=feed))
    # Cyclone underflow (recirculating load) back to the mill feed chute.
    chute_x = MILL_X - (DRUM_HALF + 2.2)
    under = Part().pipe("steel", [
        (CYC[0], DECK_Y - 0.55, -0.9), (CYC[0], DECK_Y - 0.55, -2.7), (chute_x + 0.6, DECK_Y - 0.55, -2.7),
        (chute_x + 0.6, DECK_Y - 0.55, -0.6), (chute_x + 0.6, 7.6, -0.6)], r)
    nodes.append(Node("SlurryPipe_Underflow", part=under))
    # Cyclone overflow (fine P80 pulp) to the flotation feed box.
    over = Part().pipe("steel", [
        (CYC[0], DECK_Y + 4.35, 0.0), (CYC[0], DECK_Y + 4.65, 0.0), (2.6, DECK_Y + 4.65, 0.0),
        (2.6, 4.9, 0.0), (3.2, 4.9, 0.0)], r)
    nodes.append(Node("SlurryPipe_Overflow", part=over))
    # Concentrate from the launder east end, south toward the cutaway face (filter / load-out).
    lz = CELL_R + 0.95
    conc = Part().pipe("copper_metal", [
        (19.1, CELL_TOP - 0.5, lz), (21.0, CELL_TOP - 0.5, lz), (21.0, 1.0, lz), (21.0, 1.0, 12.6),
        (21.0, 0.5, 13.6)], 0.18)
    conc.box("concrete_dark", (21.0, 0.4, 13.9), (2.4, 0.8, 1.6))  # concentrate load-out bin
    conc.box("chalcopyrite", (21.0, 0.82, 13.9), (2.1, 0.04, 1.3))
    nodes.append(Node("SlurryPipe_Concentrate", part=conc))
    # Flotation tailings -> thickener feedwell (overhead on the bridge side).
    tail = Part().pipe("steel", [
        (20.0, 2.6, 0.0), (21.4, 2.6, 0.0), (21.4, THICK_H + 1.55, 0.0), (THICK_X - 1.0, THICK_H + 1.55, 0.0),
        (THICK_X - 1.0, THICK_H + 0.2, 0.0)], r)
    nodes.append(Node("SlurryPipe_Tailings", part=tail))
    # Controlled make-up water to the mill feed chute, with the actuated control valve.
    wx = chute_x - 0.6
    water = Part().pipe("glass", [
        (wx - 3.4, 0.3, -4.6), (wx - 3.4, 9.4, -4.6), (wx, 9.4, -4.6), (wx, 9.4, -0.3), (wx, 7.7, -0.3)], 0.15,
        seg=16)
    water.cyl_c("brass", (wx - 1.8, 9.4, -4.6), 0.27, 0.6, axis="x", seg=24)  # valve body
    water.box("brass", (wx - 1.8, 10.0, -4.6), (0.45, 0.6, 0.45))  # actuator
    water.cyl_c("steel_dark", (wx - 1.8, 10.35, -4.6), 0.32, 0.08, axis="y", seg=24)
    nodes.append(Node("WaterPipe_Makeup", part=water))
    return nodes


CONDUIT_Y = 14.2
GATE_Z = 4.5
GATE_HALF_W = 2.4


def build_feedback_conduit():
    """Supervisory signal bus + Safety Gate arch at x = 0 (contract §8.1, gate zone)."""
    p = Part()
    # Conduit spine from the conveyor (west) to the air header (east).
    p.pipe("gate_monitor", [(-25.0, CONDUIT_Y, 0.0), (18.0, CONDUIT_Y, 0.0)], 0.16, seg=20)
    # Drops to the five actuators the MPC writes (conveyor, water valve, pump, doser, air header).
    conveyor_y = TAIL[1] + (HEAD[1] - TAIL[1]) * ((-25.0 - TAIL[0]) / (HEAD[0] - TAIL[0]))
    wx = MILL_X - (DRUM_HALF + 2.2) - 0.6 - 1.8
    targets = [
        [(-25.0, CONDUIT_Y, 0.0), (-25.0, conveyor_y + 1.6, 0.0)],
        [(wx, CONDUIT_Y, 0.0), (wx, CONDUIT_Y, -4.6), (wx, 10.5, -4.6)],
        [(PUMP[0] + 1.85, CONDUIT_Y, 0.0), (PUMP[0] + 1.85, CONDUIT_Y, PUMP[2]), (PUMP[0] + 1.85, 1.9, PUMP[2])],
        [(DOSER[0], CONDUIT_Y, 0.0), (DOSER[0], CONDUIT_Y, -1.4), (DOSER[0], 3.6, -1.4)],
        [(11.6, CONDUIT_Y, 0.0), (11.6, CONDUIT_Y, -0.9), (11.6, CELL_TOP + 1.9, -0.9)],
    ]
    for pts in targets:
        p.pipe("gate_monitor", pts, 0.07, seg=12, collar=False)
        p.add("brass", g_sphere(0.16, 16, 8), pts[-1])  # actuator terminal
    # Safety Gate arch at x = 0, facing the cutaway (+Z) so it reads as a portal from the front.
    # The supervisory command leg enters from the operator side (+Z), passes through the arch
    # and the hold ring, and joins the spine that fans out to the actuators.
    p.pipe("gate_monitor", [(0.0, CONDUIT_Y, GATE_Z + 1.1), (0.0, CONDUIT_Y, 0.0)], 0.16, seg=20)
    for x in (-GATE_HALF_W, GATE_HALF_W):
        p.box("concrete", (x, 0.2, GATE_Z), (0.9, 0.4, 0.9))
        p.box("steel_dark", (x, (CONDUIT_Y + 1.0) / 2, GATE_Z), (0.42, CONDUIT_Y + 1.0, 0.42))
    p.box("steel_dark", (0.0, CONDUIT_Y + 1.15, GATE_Z), (2 * GATE_HALF_W + 0.7, 0.5, 0.5))  # lintel
    p.torus("gate_monitor", (0.0, CONDUIT_Y, GATE_Z), 0.8, 0.1, axis="z", seg=48, tube_seg=10)  # hold ring
    for x in (-GATE_HALF_W, GATE_HALF_W):  # ring stays
        p.rod("steel_dark", (x, CONDUIT_Y, GATE_Z), (math.copysign(0.9, x), CONDUIT_Y, GATE_Z), 0.05, 8)
    p.box("gate_monitor", (0.0, CONDUIT_Y + 0.6, GATE_Z - 0.3), (1.8, 0.5, 0.1))  # barrier plate (retracted)
    p.box("brass", (0.0, CONDUIT_Y + 1.6, GATE_Z), (1.1, 0.4, 0.7))  # gate controller cabinet
    return Node("FeedbackConduit_01", part=p)


def build_plant() -> Node:
    root = Node("Shatyrkul_Plant", extras={
        "units": "meters", "up": "+Y", "flow": "-X -> +X", "cutawayFace": "+Z",
        "generator": "examples/kazakhmys/scripts/generate_shatyrkul_glb.py",
        "note": "Procedural stand-in for the Blender export; simulator showcase geometry, not survey data.",
    })
    root.add(
        build_slab(), build_frame(),
        build_crusher(), build_aspiration(), build_conveyor(), build_mill(),
        build_sump(), build_pump(), build_cyclones(),
        build_feedback_conduit(),
        build_doser(), build_flotation_bank(), build_froth(), build_air_header(),
        build_thickener(), build_power_bus(), *build_pipes(),
    )
    return root


# --------------------------------------------------------------------------- glTF writer

class GlbWriter:
    def __init__(self):
        self.bin = bytearray()
        self.buffer_views: list[dict] = []
        self.accessors: list[dict] = []
        self.meshes: list[dict] = []
        self.nodes: list[dict] = []
        self.material_index = {name: i for i, name in enumerate(MATERIALS)}

    def _view(self, data: bytes, target: int) -> int:
        while len(self.bin) % 4:
            self.bin.append(0)
        self.buffer_views.append({"buffer": 0, "byteOffset": len(self.bin), "byteLength": len(data),
                                  "target": target})
        self.bin += data
        return len(self.buffer_views) - 1

    def _vec3(self, values) -> int:
        flat = [round(c, 5) for v in values for c in v]
        data = struct.pack(f"<{len(flat)}f", *flat)
        # min/max from the float32-rounded data so validators match exactly.
        f32 = struct.unpack(f"<{len(flat)}f", data)
        xs, ys, zs = f32[0::3], f32[1::3], f32[2::3]
        self.accessors.append({"bufferView": self._view(data, 34962), "componentType": 5126, "count": len(values),
                               "type": "VEC3", "min": [min(xs), min(ys), min(zs)],
                               "max": [max(xs), max(ys), max(zs)]})
        return len(self.accessors) - 1

    def _indices(self, tris, vertex_count) -> int:
        flat = [i for t in tris for i in t]
        if vertex_count < 65536:
            data, ctype = struct.pack(f"<{len(flat)}H", *flat), 5123
        else:
            data, ctype = struct.pack(f"<{len(flat)}I", *flat), 5125
        self.accessors.append({"bufferView": self._view(data, 34963), "componentType": ctype, "count": len(flat),
                               "type": "SCALAR", "min": [min(flat)], "max": [max(flat)]})
        return len(self.accessors) - 1

    def _mesh(self, name: str, part: Part) -> int:
        prims = []
        for mat in MATERIALS:  # stable order
            if mat not in part.buckets:
                continue
            pos, nor, tris = part.buckets[mat]
            if not tris:
                continue
            prims.append({"attributes": {"POSITION": self._vec3(pos), "NORMAL": self._vec3(nor)},
                          "indices": self._indices(tris, len(pos)), "material": self.material_index[mat],
                          "mode": 4})
        self.meshes.append({"name": name + "_Mesh", "primitives": prims})
        return len(self.meshes) - 1

    def _node(self, node: Node) -> int:
        idx = len(self.nodes)
        entry: dict = {"name": node.name}
        self.nodes.append(entry)
        if any(abs(c) > 1e-12 for c in node.translation):
            entry["translation"] = [float(c) for c in node.translation]
        if node.part is not None and node.part.buckets:
            entry["mesh"] = self._mesh(node.name, node.part)
        if node.extras:
            entry["extras"] = node.extras
        if node.children:
            entry["children"] = [self._node(c) for c in node.children]
        return idx

    def build(self, root: Node) -> bytes:
        root_idx = self._node(root)
        materials = []
        for name, spec in MATERIALS.items():
            m = {"name": name, "pbrMetallicRoughness": {"baseColorFactor": hex_to_linear(spec["hex"]),
                                                        "metallicFactor": spec["metal"],
                                                        "roughnessFactor": spec["rough"]}}
            if name in DOUBLE_SIDED:
                m["doubleSided"] = True
            if "alpha" in spec:
                m["pbrMetallicRoughness"]["baseColorFactor"][3] = spec["alpha"]
                m["alphaMode"] = "BLEND"
            materials.append(m)
        while len(self.bin) % 4:
            self.bin.append(0)
        gltf = {
            "asset": {"version": "2.0", "generator": "OpenEgiz generate_shatyrkul_glb.py (km.v1)",
                      "copyright": "OpenEgiz contributors, Apache-2.0"},
            "scene": 0,
            "scenes": [{"name": "Shatyrkul", "nodes": [root_idx]}],
            "nodes": self.nodes,
            "meshes": self.meshes,
            "materials": materials,
            "accessors": self.accessors,
            "bufferViews": self.buffer_views,
            "buffers": [{"byteLength": len(self.bin)}],
        }
        js = json.dumps(gltf, separators=(",", ":"), ensure_ascii=True, sort_keys=False).encode("ascii")
        js += b" " * ((4 - len(js) % 4) % 4)
        total = 12 + 8 + len(js) + 8 + len(self.bin)
        out = bytearray()
        out += struct.pack("<4sII", b"glTF", 2, total)
        out += struct.pack("<I4s", len(js), b"JSON") + js
        out += struct.pack("<I4s", len(self.bin), b"BIN\x00") + self.bin
        return bytes(out)


def generate() -> tuple[bytes, Node]:
    root = build_plant()
    return GlbWriter().build(root), root


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--out", type=Path, default=DEFAULT_OUT, help=f"output .glb (default {DEFAULT_OUT})")
    args = ap.parse_args(argv)
    data, root = generate()
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_bytes(data)

    def walk(n: Node):
        yield n
        for c in n.children:
            yield from walk(c)

    tris = sum(n.part.tri_count() for n in walk(root) if n.part is not None)
    print(f"wrote {args.out} ({len(data)} bytes, {tris} triangles)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
