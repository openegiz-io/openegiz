"""Decoupled OpenStreetMap siting context pipeline for OpenEgiz Hydro.

Produces a separate SQLite artifact (`examples/hydro/data/context_osm.sqlite`)
licensed under ODbL 1.0 (© OpenStreetMap contributors), strictly separated from
the CC-BY-4.0 hydrological catalog (`catalog.sqlite`) as a Collective Database.

Extracted layers:
  1. `ctx_grid_hv_lines`: OSM `power=line` (excluding `minor_line`) with max voltage >= 110 kV
  2. `ctx_grid_substations`: OSM `power=substation` (>= 110 kV or untagged named/operator major)
  3. `ctx_protected_areas`: OSM protected areas / ООПТ with full multipolygon inner-ring holes

Uses Python stdlib only (pure-Python OSM PBF protobuf reader) with an optional
`osmium` fast-path when available, keeping `make hydro-data` and unit tests
100% stdlib/offline-safe.
"""

from __future__ import annotations

import argparse
from datetime import datetime, timezone
import hashlib
import json
import math
import re
import sqlite3
import struct
import sys
import urllib.request
import zlib
from pathlib import Path
from typing import Any

GEOFABRIK_KZ_PBF_URL = "https://download.geofabrik.de/asia/kazakhstan-latest.osm.pbf"
DEFAULT_PBF_PATH = Path("examples/hydro/data/raw/kazakhstan-latest.osm.pbf")
DEFAULT_CONTEXT_SQLITE_PATH = Path("examples/hydro/data/context_osm.sqlite")
DEFAULT_CONTEXT_FIXTURE_PATH = (
    Path(__file__).resolve().parent.parent / "fixtures" / "context_osm_fixture.json"
)

OSM_ATTRIBUTION = "© OpenStreetMap contributors"
OSM_LICENSE = "ODbL 1.0"
PROTECTED_BOUNDARIES = frozenset({"protected_area", "national_park", "nature_reserve"})
EXCLUDED_SUBSTATION_TYPES = frozenset({"minor_distribution", "distribution"})

CONTEXT_OSM_SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS ctx_metadata (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ctx_grid_hv_lines (
    osm_id TEXT PRIMARY KEY,
    voltage_kv INTEGER NOT NULL,
    voltages_raw TEXT,
    name TEXT,
    operator TEXT,
    geom_wkt TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ctx_grid_substations (
    osm_id TEXT PRIMARY KEY,
    voltage_kv INTEGER,
    name TEXT,
    operator TEXT,
    lon REAL NOT NULL,
    lat REAL NOT NULL,
    geom_wkt TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ctx_protected_areas (
    osm_id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    name_ru TEXT,
    name_kk TEXT,
    iucn_cat TEXT,
    protect_class TEXT,
    geom_wkt TEXT NOT NULL
);
"""

_KV_SUFFIX_RE = re.compile(r"^\s*([0-9]+(?:\.[0-9]+)?)\s*(?:kv|кв)\s*$", re.IGNORECASE)
_NUM_RE = re.compile(r"^\s*([0-9]+(?:\.[0-9]+)?)\s*(?:v|в)?\s*$", re.IGNORECASE)


# ---------------------------------------------------------------------------
# Tag parsing & classification
# ---------------------------------------------------------------------------


def parse_max_voltage_kv(raw: str | None) -> int | None:
    """Parse OSM `voltage` tag (including semicolon multi-values) and return max kV."""
    if not raw:
        return None
    best_kv: int | None = None
    for part in re.split(r"[;,/]+", str(raw)):
        token = part.strip()
        if not token:
            continue
        kv_val: int | None = None
        m_kv = _KV_SUFFIX_RE.match(token)
        if m_kv:
            kv_val = int(round(float(m_kv.group(1))))
        else:
            m_num = _NUM_RE.match(token)
            if m_num:
                val = float(m_num.group(1))
                if val >= 1000.0:
                    kv_val = int(round(val / 1000.0))
                elif 0.0 < val < 1000.0:
                    # Unadorned small values like "400" are 400 V (0.4 kV), not 400 kV.
                    kv_val = 0
        if kv_val is not None and 0 < kv_val <= 2000:
            if best_kv is None or kv_val > best_kv:
                best_kv = kv_val
    return best_kv


def is_hv_power_line(tags: dict[str, str]) -> tuple[bool, int | None]:
    """Strictly `power=line` (excludes `minor_line`) with max voltage >= 110 kV."""
    if tags.get("power") != "line":
        return False, None
    kv = parse_max_voltage_kv(tags.get("voltage"))
    if kv is None or kv < 110:
        return False, kv
    return True, kv


def is_mapped_substation(tags: dict[str, str]) -> tuple[bool, int | None]:
    """Select HV (`>=110 kV`) or untagged major named/operator substations."""
    if tags.get("power") != "substation":
        return False, None
    kv = parse_max_voltage_kv(tags.get("voltage"))
    if kv is not None:
        return (kv >= 110), kv
    sub_type = (tags.get("substation") or "").strip().lower()
    if sub_type in EXCLUDED_SUBSTATION_TYPES:
        return False, None
    has_identity = bool(
        tags.get("name")
        or tags.get("name:ru")
        or tags.get("name:kk")
        or tags.get("name:en")
        or tags.get("operator")
    )
    return has_identity, None


def is_protected_area(tags: dict[str, str]) -> bool:
    """Match OSM protected area / ООПТ tags."""
    if tags.get("boundary") in PROTECTED_BOUNDARIES:
        return True
    if tags.get("leisure") == "nature_reserve":
        return True
    if tags.get("protect_class") is not None and str(tags.get("protect_class")).strip() != "":
        return True
    return False


def pick_tag_name(tags: dict[str, str], fallback: str = "") -> str:
    return (
        tags.get("name")
        or tags.get("name:ru")
        or tags.get("name:kk")
        or tags.get("name:en")
        or fallback
    ).strip()


# ---------------------------------------------------------------------------
# Pure-Python geometry: ring stitching, multipolygon holes & geodesic metrics
# ---------------------------------------------------------------------------

Point2D = tuple[float, float]
Ring = list[Point2D]
PolygonRings = tuple[Ring, list[Ring]]  # (outer_ring, [inner_ring, ...])


def _pts_close(a: Point2D, b: Point2D, eps: float = 1e-7) -> bool:
    return abs(a[0] - b[0]) <= eps and abs(a[1] - b[1]) <= eps


def ring_signed_area(ring: Ring) -> float:
    if len(ring) < 4:
        return 0.0
    area = 0.0
    for i in range(len(ring) - 1):
        x1, y1 = ring[i]
        x2, y2 = ring[i + 1]
        area += x1 * y2 - x2 * y1
    return 0.5 * area


def stitch_way_rings(segments: list[list[Point2D]]) -> list[Ring]:
    """Assemble closed linear rings from OSM way coordinate lists (open or closed)."""
    closed: list[Ring] = []
    open_chains: list[list[Point2D]] = []

    for seg in segments:
        if len(seg) < 2:
            continue
        if len(seg) >= 4 and _pts_close(seg[0], seg[-1]):
            ring = list(seg)
            ring[-1] = ring[0]
            if abs(ring_signed_area(ring)) > 1e-12:
                closed.append(ring)
        else:
            open_chains.append(list(seg))

    while open_chains:
        chain = open_chains.pop(0)
        progressed = True
        while progressed:
            progressed = False
            if len(chain) >= 4 and _pts_close(chain[0], chain[-1]):
                break
            head = chain[0]
            tail = chain[-1]
            for idx, other in enumerate(open_chains):
                if _pts_close(tail, other[0]):
                    chain.extend(other[1:])
                elif _pts_close(tail, other[-1]):
                    chain.extend(reversed(other[:-1]))
                elif _pts_close(head, other[-1]):
                    chain = other[:-1] + chain
                elif _pts_close(head, other[0]):
                    chain = list(reversed(other[1:])) + chain
                else:
                    continue
                open_chains.pop(idx)
                progressed = True
                break
        if len(chain) >= 4 and _pts_close(chain[0], chain[-1]):
            chain[-1] = chain[0]
            if abs(ring_signed_area(chain)) > 1e-12:
                closed.append(chain)

    return closed


def point_in_ring(lon: float, lat: float, ring: Ring) -> bool:
    """Ray-casting point-in-ring test (strictly handles arbitrary simple polygons)."""
    inside = False
    n = len(ring)
    if n < 4:
        return False
    x, y = lon, lat
    for i in range(n - 1):
        x1, y1 = ring[i]
        x2, y2 = ring[i + 1]
        if (y1 > y) != (y2 > y):
            x_int = x1 + (y - y1) * (x2 - x1) / (y2 - y1)
            if x < x_int:
                inside = not inside
    return inside


def _ring_bbox(ring: Ring) -> tuple[float, float, float, float]:
    xs = [p[0] for p in ring]
    ys = [p[1] for p in ring]
    return min(xs), min(ys), max(xs), max(ys)


def _ring_test_point(ring: Ring) -> Point2D:
    """Pick a representative point strictly inside (or on) the ring for containment checks."""
    # Try centroid first; if it lies inside the ring, use it (handles concave/shared-vertex edges).
    pts = ring[:-1]
    cx = sum(p[0] for p in pts) / len(pts)
    cy = sum(p[1] for p in pts) / len(pts)
    if point_in_ring(cx, cy, ring):
        return (cx, cy)
    # Fallback: midpoint of first edge nudged slightly inward, else first vertex.
    return ring[0]


def assemble_multipolygon_rings(
    outer_segments: list[list[Point2D]],
    inner_segments: list[list[Point2D]],
) -> list[PolygonRings]:
    """Assemble multipolygon rings preserving `inner` rings as true polygon holes."""
    outer_rings = stitch_way_rings(outer_segments)
    if not outer_rings:
        return []
    inner_rings = stitch_way_rings(inner_segments)

    outer_meta = [
        (ring, abs(ring_signed_area(ring)), _ring_bbox(ring))
        for ring in outer_rings
    ]
    assigned_inners: list[list[Ring]] = [[] for _ in outer_rings]

    for inner in inner_rings:
        px, py = _ring_test_point(inner)
        best_idx: int | None = None
        best_area = math.inf
        for idx, (oring, oarea, (minx, miny, maxx, maxy)) in enumerate(outer_meta):
            if px < minx - 1e-9 or px > maxx + 1e-9 or py < miny - 1e-9 or py > maxy + 1e-9:
                continue
            if point_in_ring(px, py, oring) and oarea < best_area:
                best_area = oarea
                best_idx = idx
        if best_idx is not None:
            assigned_inners[best_idx].append(inner)

    result: list[PolygonRings] = []
    for idx, outer in enumerate(outer_rings):
        # Ensure canonical winding: outer CCW (area > 0), inner CW (area < 0)
        o_ring = outer if ring_signed_area(outer) > 0 else list(reversed(outer))
        inners = [
            ir if ring_signed_area(ir) < 0 else list(reversed(ir))
            for ir in assigned_inners[idx]
        ]
        result.append((o_ring, inners))
    return result


def format_ring_wkt(ring: Ring) -> str:
    return "(" + ", ".join(f"{lon:.6f} {lat:.6f}" for lon, lat in ring) + ")"


def multipolygon_rings_to_wkt(polygons: list[PolygonRings]) -> str | None:
    if not polygons:
        return None
    poly_strs: list[str] = []
    for outer, inners in polygons:
        rings = [format_ring_wkt(outer)] + [format_ring_wkt(ir) for ir in inners]
        poly_strs.append("(" + ", ".join(rings) + ")")
    return "MULTIPOLYGON(" + ", ".join(poly_strs) + ")"


def linestring_to_wkt(coords: list[Point2D]) -> str | None:
    if len(coords) < 2:
        return None
    return "LINESTRING(" + ", ".join(f"{lon:.6f} {lat:.6f}" for lon, lat in coords) + ")"


def haversine_km(lon1: float, lat1: float, lon2: float, lat2: float) -> float:
    r = 6371.0088
    phi1 = math.radians(lat1)
    phi2 = math.radians(lat2)
    dphi = math.radians(lat2 - lat1)
    dlam = math.radians(lon2 - lon1)
    a = math.sin(dphi / 2.0) ** 2 + math.cos(phi1) * math.cos(phi2) * math.sin(dlam / 2.0) ** 2
    return 2.0 * r * math.asin(min(1.0, math.sqrt(a)))


def _parse_coord_list(text: str) -> list[Point2D]:
    pts: list[Point2D] = []
    for pair in text.split(","):
        parts = pair.strip().split()
        if len(parts) >= 2:
            pts.append((float(parts[0]), float(parts[1])))
    return pts


def parse_wkt_linestring(wkt: str) -> list[Point2D]:
    text = (wkt or "").strip()
    if text.startswith("LINESTRING(") and text.endswith(")"):
        return _parse_coord_list(text[len("LINESTRING(") : -1])
    if text.startswith("MULTILINESTRING((") and text.endswith("))"):
        first = text[len("MULTILINESTRING((") : -2].split("),")[0].lstrip("(")
        return _parse_coord_list(first)
    return []


def parse_wkt_multipolygon(wkt: str) -> list[PolygonRings]:
    """Parse WKT POLYGON or MULTIPOLYGON into [(outer_ring, [inner_rings...])]."""
    text = (wkt or "").strip()
    if not text:
        return []

    def _split_top_level(s: str) -> list[str]:
        parts: list[str] = []
        depth = 0
        start = 0
        for i, ch in enumerate(s):
            if ch == "(":
                if depth == 0:
                    start = i + 1
                depth += 1
            elif ch == ")":
                depth -= 1
                if depth == 0:
                    parts.append(s[start:i])
        return parts

    def _parse_polygon_body(body: str) -> PolygonRings | None:
        ring_texts = _split_top_level(body)
        if not ring_texts:
            return None
        rings = [_parse_coord_list(rt) for rt in ring_texts]
        rings = [r for r in rings if len(r) >= 4]
        if not rings:
            return None
        return (rings[0], rings[1:])

    if text.startswith("POLYGON(") and text.endswith(")"):
        poly = _parse_polygon_body(text[len("POLYGON(") : -1])
        return [poly] if poly else []
    if text.startswith("MULTIPOLYGON(") and text.endswith(")"):
        poly_bodies = _split_top_level(text[len("MULTIPOLYGON(") : -1])
        out: list[PolygonRings] = []
        for pb in poly_bodies:
            poly = _parse_polygon_body(pb)
            if poly:
                out.append(poly)
        return out
    return []


def point_in_multipolygon(lon: float, lat: float, polygons: list[PolygonRings]) -> bool:
    """True iff point is inside an outer ring and NOT inside any of that polygon's inner holes."""
    for outer, inners in polygons:
        if point_in_ring(lon, lat, outer):
            if not any(point_in_ring(lon, lat, hole) for hole in inners):
                return True
    return False


def _orient(a: Point2D, b: Point2D, c: Point2D) -> float:
    return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])


def _on_segment(a: Point2D, b: Point2D, p: Point2D) -> bool:
    return (
        min(a[0], b[0]) - 1e-12 <= p[0] <= max(a[0], b[0]) + 1e-12
        and min(a[1], b[1]) - 1e-12 <= p[1] <= max(a[1], b[1]) + 1e-12
    )


def segments_intersect(a1: Point2D, a2: Point2D, b1: Point2D, b2: Point2D) -> bool:
    o1 = _orient(a1, a2, b1)
    o2 = _orient(a1, a2, b2)
    o3 = _orient(b1, b2, a1)
    o4 = _orient(b1, b2, a2)
    if (o1 > 0 and o2 < 0 or o1 < 0 and o2 > 0) and (o3 > 0 and o4 < 0 or o3 < 0 and o4 > 0):
        return True
    if abs(o1) <= 1e-12 and _on_segment(a1, a2, b1):
        return True
    if abs(o2) <= 1e-12 and _on_segment(a1, a2, b2):
        return True
    if abs(o3) <= 1e-12 and _on_segment(b1, b2, a1):
        return True
    if abs(o4) <= 1e-12 and _on_segment(b1, b2, a2):
        return True
    return False


def corridor_intersects_multipolygon(
    corridor_lines: list[list[Point2D]],
    polygons: list[PolygonRings],
) -> bool:
    """True iff any corridor segment intersects the multipolygon (respecting inner holes)."""
    for line in corridor_lines:
        for lon, lat in line:
            if point_in_multipolygon(lon, lat, polygons):
                return True
        for i in range(len(line) - 1):
            a1, a2 = line[i], line[i + 1]
            mx, my = (a1[0] + a2[0]) * 0.5, (a1[1] + a2[1]) * 0.5
            if point_in_multipolygon(mx, my, polygons):
                return True
            for outer, inners in polygons:
                for ring in [outer, *inners]:
                    for j in range(len(ring) - 1):
                        if segments_intersect(a1, a2, ring[j], ring[j + 1]):
                            return True
    return False


def point_to_segment_distance_km(pt: Point2D, a: Point2D, b: Point2D) -> float:
    """Geodesic distance (km) from point `pt` to segment `(a, b)`."""
    cos_lat = max(0.2, math.cos(math.radians(pt[1])))
    ax, ay = (a[0] - pt[0]) * cos_lat, a[1] - pt[1]
    bx, by = (b[0] - pt[0]) * cos_lat, b[1] - pt[1]
    dx, dy = bx - ax, by - ay
    denom = dx * dx + dy * dy
    if denom <= 1e-18:
        return haversine_km(pt[0], pt[1], a[0], a[1])
    t = max(0.0, min(1.0, -(ax * dx + ay * dy) / denom))
    proj_lon = a[0] + t * (b[0] - a[0])
    proj_lat = a[1] + t * (b[1] - a[1])
    return haversine_km(pt[0], pt[1], proj_lon, proj_lat)


def point_to_linestring_distance_km(pt: Point2D, line: list[Point2D]) -> float:
    if not line:
        return math.inf
    if len(line) == 1:
        return haversine_km(pt[0], pt[1], line[0][0], line[0][1])
    best = math.inf
    for i in range(len(line) - 1):
        d = point_to_segment_distance_km(pt, line[i], line[i + 1])
        if d < best:
            best = d
    return best


def corridor_to_multipolygon_distance_km(
    corridor_lines: list[list[Point2D]],
    polygons: list[PolygonRings],
) -> tuple[bool, float]:
    """Return `(intersects, min_distance_km)` for a corridor vs a multipolygon (with holes)."""
    if corridor_intersects_multipolygon(corridor_lines, polygons):
        return True, 0.0
    best = math.inf
    for line in corridor_lines:
        for outer, inners in polygons:
            for ring in [outer, *inners]:
                for pt in line:
                    for j in range(len(ring) - 1):
                        d = point_to_segment_distance_km(pt, ring[j], ring[j + 1])
                        if d < best:
                            best = d
                for i in range(len(line) - 1):
                    for rpt in ring[:-1]:
                        d = point_to_segment_distance_km(rpt, line[i], line[i + 1])
                        if d < best:
                            best = d
    return False, best


def classify_protected_status(intersects: bool, dist_km: float | None) -> str:
    if intersects:
        return "overlap"
    if dist_km is not None and dist_km <= 5.0:
        return "within_5km"
    return "no_mapped_area"


def build_osm_url(lon: float | None, lat: float | None, zoom: int = 13) -> str | None:
    if lon is None or lat is None:
        return None
    if not (math.isfinite(lon) and math.isfinite(lat)):
        return None
    if lon <= -180.0 or lat <= -90.0:
        return None
    return f"https://www.openstreetmap.org/?mlat={lat:.5f}&mlon={lon:.5f}#map={zoom}/{lat:.5f}/{lon:.5f}"


# ---------------------------------------------------------------------------
# Pure-Python stdlib OSM PBF parser (zero third-party dependencies)
# ---------------------------------------------------------------------------


def _read_varint(buf: bytes | memoryview, pos: int) -> tuple[int, int]:
    b = buf[pos]
    if b < 0x80:
        return b, pos + 1
    val = b & 0x7F
    shift = 7
    pos += 1
    while True:
        b = buf[pos]
        pos += 1
        val |= (b & 0x7F) << shift
        if b < 0x80:
            return val, pos
        shift += 7


def _zigzag_decode(v: int) -> int:
    return (v >> 1) ^ -(v & 1)


def _iter_pb_fields(buf: bytes | memoryview, start: int = 0, end: int | None = None):
    """Yield `(field_num, wire_type, val_or_slice_bounds)` from a protobuf message."""
    pos = start
    limit = len(buf) if end is None else end
    while pos < limit:
        tag, pos = _read_varint(buf, pos)
        field_num = tag >> 3
        wire_type = tag & 7
        if wire_type == 0:
            val, pos = _read_varint(buf, pos)
            yield field_num, 0, val
        elif wire_type == 2:
            length, pos = _read_varint(buf, pos)
            yield field_num, 2, (pos, pos + length)
            pos += length
        elif wire_type == 1:
            yield field_num, 1, (pos, pos + 8)
            pos += 8
        elif wire_type == 5:
            yield field_num, 5, (pos, pos + 4)
            pos += 4
        else:
            raise ValueError(f"Unsupported protobuf wire type {wire_type}")


def _decode_packed_uints(buf: memoryview, start: int, end: int) -> list[int]:
    out: list[int] = []
    pos = start
    while pos < end:
        v, pos = _read_varint(buf, pos)
        out.append(v)
    return out


def _decode_packed_sints_delta(buf: memoryview, start: int, end: int) -> list[int]:
    out: list[int] = []
    pos = start
    acc = 0
    while pos < end:
        v, pos = _read_varint(buf, pos)
        acc += (v >> 1) ^ -(v & 1)
        out.append(acc)
    return out


def _read_blob(f: Any, blob_size: int) -> bytes:
    raw_blob = memoryview(f.read(blob_size))
    raw_bounds: tuple[int, int] | None = None
    zlib_bounds: tuple[int, int] | None = None
    for fnum, wtype, val in _iter_pb_fields(raw_blob):
        if fnum == 1 and wtype == 2:
            raw_bounds = val
        elif fnum == 3 and wtype == 2:
            zlib_bounds = val
    if raw_bounds is not None:
        return bytes(raw_blob[raw_bounds[0] : raw_bounds[1]])
    if zlib_bounds is not None:
        return zlib.decompress(raw_blob[zlib_bounds[0] : zlib_bounds[1]])
    return b""


def _iter_pbf_blobs(pbf_path: Path):
    """Yield `(blob_type, file_offset_of_blob, blob_size)` across a PBF file."""
    with pbf_path.open("rb") as f:
        while True:
            hdr_len_raw = f.read(4)
            if not hdr_len_raw:
                break
            if len(hdr_len_raw) < 4:
                break
            hdr_len = struct.unpack(">I", hdr_len_raw)[0]
            hdr_bytes = memoryview(f.read(hdr_len))
            blob_type = ""
            datasize = 0
            for fnum, wtype, val in _iter_pb_fields(hdr_bytes):
                if fnum == 1 and wtype == 2:
                    blob_type = bytes(hdr_bytes[val[0] : val[1]]).decode("utf-8", "replace")
                elif fnum == 3 and wtype == 0:
                    datasize = int(val)
            blob_offset = f.tell()
            yield blob_type, blob_offset, datasize
            f.seek(blob_offset + datasize)


def _parse_primitive_block_header(data: memoryview):
    """Extract StringTable, PrimitiveGroup slices, and coordinate scaling."""
    strings: list[str] = []
    groups: list[tuple[int, int]] = []
    granularity = 100
    lat_offset = 0
    lon_offset = 0
    for fnum, wtype, val in _iter_pb_fields(data):
        if fnum == 1 and wtype == 2:
            for sfnum, swtype, sval in _iter_pb_fields(data, val[0], val[1]):
                if sfnum == 1 and swtype == 2:
                    strings.append(bytes(data[sval[0] : sval[1]]).decode("utf-8", "replace"))
        elif fnum == 2 and wtype == 2:
            groups.append(val)
        elif fnum == 17 and wtype == 0:
            granularity = int(val)
        elif fnum == 19 and wtype == 0:
            lat_offset = int(val)
        elif fnum == 20 and wtype == 0:
            lon_offset = int(val)
    return strings, groups, granularity, lat_offset, lon_offset


def _parse_way_message(data: memoryview, start: int, end: int, strings: list[str] | None):
    way_id = 0
    keys: list[int] = []
    vals: list[int] = []
    refs: list[int] = []
    for fnum, wtype, val in _iter_pb_fields(data, start, end):
        if fnum == 1 and wtype == 0:
            way_id = int(val)
        elif fnum == 2 and wtype == 2 and strings is not None:
            keys = _decode_packed_uints(data, val[0], val[1])
        elif fnum == 3 and wtype == 2 and strings is not None:
            vals = _decode_packed_uints(data, val[0], val[1])
        elif fnum == 8 and wtype == 2:
            refs = _decode_packed_sints_delta(data, val[0], val[1])
    tags = (
        {strings[k]: strings[v] for k, v in zip(keys, vals)}
        if strings is not None and keys
        else {}
    )
    return way_id, tags, refs


def _parse_relation_message(data: memoryview, start: int, end: int, strings: list[str]):
    rel_id = 0
    keys: list[int] = []
    vals: list[int] = []
    roles_sid: list[int] = []
    memids: list[int] = []
    types: list[int] = []
    for fnum, wtype, val in _iter_pb_fields(data, start, end):
        if fnum == 1 and wtype == 0:
            rel_id = int(val)
        elif fnum == 2 and wtype == 2:
            keys = _decode_packed_uints(data, val[0], val[1])
        elif fnum == 3 and wtype == 2:
            vals = _decode_packed_uints(data, val[0], val[1])
        elif fnum == 8 and wtype == 2:
            roles_sid = _decode_packed_uints(data, val[0], val[1])
        elif fnum == 9 and wtype == 2:
            memids = _decode_packed_sints_delta(data, val[0], val[1])
        elif fnum == 10 and wtype == 2:
            types = _decode_packed_uints(data, val[0], val[1])
    tags = {strings[k]: strings[v] for k, v in zip(keys, vals)} if keys else {}
    members = [
        (mtype, mid, strings[rsid])
        for mtype, mid, rsid in zip(types, memids, roles_sid)
    ]
    return rel_id, tags, members


def _extract_osm_pbf_stdlib(pbf_path: Path) -> dict[str, Any]:
    """Extract HV lines, substations, and protected areas using pure Python stdlib."""
    extract_date: str | None = None
    blob_index = list(_iter_pbf_blobs(pbf_path))

    hv_line_ways: list[tuple[int, dict[str, str], list[int], int]] = []
    substation_nodes: dict[int, tuple[dict[str, str], float, float]] = {}
    substation_ways: list[tuple[int, dict[str, str], list[int], int | None]] = []
    substation_relations: list[tuple[int, dict[str, str], list[tuple[int, int, str]], int | None]] = []
    protected_ways: list[tuple[int, dict[str, str], list[int]]] = []
    protected_relations: list[tuple[int, dict[str, str], list[tuple[int, int, str]]]] = []

    needed_way_ids: set[int] = set()
    needed_node_ids: set[int] = set()
    way_blob_offsets: list[tuple[int, int]] = []
    node_blob_offsets: list[tuple[int, int]] = []

    interesting_way_keys = {"power", "boundary", "leisure", "protect_class"}

    # Pass 1: Read HeaderBlock, Relations, interesting Ways, and substation Nodes
    with pbf_path.open("rb") as f:
        for blob_type, offset, size in blob_index:
            f.seek(offset)
            raw = memoryview(_read_blob(f, size))
            if blob_type == "OSMHeader":
                for fnum, wtype, val in _iter_pb_fields(raw):
                    if fnum == 32 and wtype == 0 and int(val) > 0:
                        extract_date = datetime.fromtimestamp(
                            int(val), tz=timezone.utc
                        ).strftime("%Y-%m-%d")
                continue
            if blob_type != "OSMData":
                continue

            strings, groups, granularity, lat_off, lon_off = _parse_primitive_block_header(raw)
            str_set = set(strings)
            has_ways = False
            has_nodes = False
            check_substation_nodes = "power" in str_set and "substation" in str_set
            check_ways = bool(str_set & interesting_way_keys)

            for gstart, gend in groups:
                for gfnum, gwtype, gval in _iter_pb_fields(raw, gstart, gend):
                    if gfnum == 1 and gwtype == 2:
                        has_nodes = True
                        if check_substation_nodes:
                            nid = 0
                            nkeys: list[int] = []
                            nvals: list[int] = []
                            nlat = 0
                            nlon = 0
                            for nf, nw, nv in _iter_pb_fields(raw, gval[0], gval[1]):
                                if nf == 1 and nw == 0:
                                    nid = int(nv)
                                elif nf == 2 and nw == 2:
                                    nkeys = _decode_packed_uints(raw, nv[0], nv[1])
                                elif nf == 3 and nw == 2:
                                    nvals = _decode_packed_uints(raw, nv[0], nv[1])
                                elif nf == 8 and nw == 0:
                                    nlat = _zigzag_decode(int(nv))
                                elif nf == 9 and nw == 0:
                                    nlon = _zigzag_decode(int(nv))
                            if nkeys:
                                ntags = {strings[k]: strings[v] for k, v in zip(nkeys, nvals)}
                                ok, _ = is_mapped_substation(ntags)
                                if ok:
                                    lat = 1e-9 * (lat_off + granularity * nlat)
                                    lon = 1e-9 * (lon_off + granularity * nlon)
                                    substation_nodes[nid] = (ntags, lon, lat)
                    elif gfnum == 2 and gwtype == 2:
                        has_nodes = True
                        if check_substation_nodes:
                            # Scan DenseNodes only when 'substation' is in StringTable
                            ids_b = lat_b = lon_b = kv_b = None
                            for df, dw, dv in _iter_pb_fields(raw, gval[0], gval[1]):
                                if df == 1 and dw == 2:
                                    ids_b = dv
                                elif df == 8 and dw == 2:
                                    lat_b = dv
                                elif df == 9 and dw == 2:
                                    lon_b = dv
                                elif df == 10 and dw == 2:
                                    kv_b = dv
                            if ids_b and lat_b and lon_b and kv_b:
                                power_sid = strings.index("power")
                                sub_sid = strings.index("substation")
                                ids = _decode_packed_sints_delta(raw, ids_b[0], ids_b[1])
                                lats = _decode_packed_sints_delta(raw, lat_b[0], lat_b[1])
                                lons = _decode_packed_sints_delta(raw, lon_b[0], lon_b[1])
                                pos = kv_b[0]
                                end = kv_b[1]
                                idx = 0
                                n_ids = len(ids)
                                while pos < end and idx < n_ids:
                                    k, pos = _read_varint(raw, pos)
                                    if k == 0:
                                        idx += 1
                                        continue
                                    # Collect tags for node `idx`
                                    pairs: list[tuple[int, int]] = []
                                    matched_sub = False
                                    while k != 0:
                                        v, pos = _read_varint(raw, pos)
                                        pairs.append((k, v))
                                        if k == power_sid and v == sub_sid:
                                            matched_sub = True
                                        if pos >= end:
                                            break
                                        k, pos = _read_varint(raw, pos)
                                    if matched_sub:
                                        ntags = {strings[pk]: strings[pv] for pk, pv in pairs}
                                        ok, _ = is_mapped_substation(ntags)
                                        if ok:
                                            lat = 1e-9 * (lat_off + granularity * lats[idx])
                                            lon = 1e-9 * (lon_off + granularity * lons[idx])
                                            substation_nodes[ids[idx]] = (ntags, lon, lat)
                                    idx += 1
                    elif gfnum == 3 and gwtype == 2:
                        has_ways = True
                        if check_ways:
                            wid, wtags, wrefs = _parse_way_message(raw, gval[0], gval[1], strings)
                            if not wtags or len(wrefs) < 2:
                                continue
                            ok_hv, hv_kv = is_hv_power_line(wtags)
                            if ok_hv and hv_kv is not None:
                                hv_line_ways.append((wid, wtags, wrefs, hv_kv))
                                needed_node_ids.update(wrefs)
                            ok_sub, sub_kv = is_mapped_substation(wtags)
                            if ok_sub:
                                substation_ways.append((wid, wtags, wrefs, sub_kv))
                                needed_node_ids.update(wrefs)
                            if is_protected_area(wtags) and len(wrefs) >= 4 and wrefs[0] == wrefs[-1]:
                                protected_ways.append((wid, wtags, wrefs))
                                needed_node_ids.update(wrefs)
                    elif gfnum == 4 and gwtype == 2:
                        rid, rtags, members = _parse_relation_message(raw, gval[0], gval[1], strings)
                        if not rtags or not members:
                            continue
                        if is_protected_area(rtags):
                            protected_relations.append((rid, rtags, members))
                            for mtype, mid, _role in members:
                                if mtype == 1:
                                    needed_way_ids.add(mid)
                        ok_sub, sub_kv = is_mapped_substation(rtags)
                        if ok_sub:
                            substation_relations.append((rid, rtags, members, sub_kv))
                            for mtype, mid, _role in members:
                                if mtype == 1:
                                    needed_way_ids.add(mid)
                                elif mtype == 0:
                                    needed_node_ids.add(mid)

            if has_ways:
                way_blob_offsets.append((offset, size))
            if has_nodes:
                node_blob_offsets.append((offset, size))

        # Pass 2: Resolve member ways referenced by protected / substation relations
        member_way_refs: dict[int, list[int]] = {}
        if needed_way_ids:
            for offset, size in way_blob_offsets:
                f.seek(offset)
                raw = memoryview(_read_blob(f, size))
                _, groups, _, _, _ = _parse_primitive_block_header(raw)
                for gstart, gend in groups:
                    for gfnum, gwtype, gval in _iter_pb_fields(raw, gstart, gend):
                        if gfnum == 3 and gwtype == 2:
                            wid, _, wrefs = _parse_way_message(raw, gval[0], gval[1], None)
                            if wid in needed_way_ids:
                                member_way_refs[wid] = wrefs
                                needed_node_ids.update(wrefs)

        # Pass 3: Resolve coordinates ONLY for `needed_node_ids`
        node_coords: dict[int, Point2D] = {}
        if needed_node_ids:
            for offset, size in node_blob_offsets:
                f.seek(offset)
                raw = memoryview(_read_blob(f, size))
                _, groups, granularity, lat_off, lon_off = _parse_primitive_block_header(raw)
                for gstart, gend in groups:
                    for gfnum, gwtype, gval in _iter_pb_fields(raw, gstart, gend):
                        if gfnum == 1 and gwtype == 2:
                            nid = 0
                            nlat = 0
                            nlon = 0
                            for nf, nw, nv in _iter_pb_fields(raw, gval[0], gval[1]):
                                if nf == 1 and nw == 0:
                                    nid = int(nv)
                                elif nf == 8 and nw == 0:
                                    nlat = _zigzag_decode(int(nv))
                                elif nf == 9 and nw == 0:
                                    nlon = _zigzag_decode(int(nv))
                            if nid in needed_node_ids:
                                node_coords[nid] = (
                                    1e-9 * (lon_off + granularity * nlon),
                                    1e-9 * (lat_off + granularity * nlat),
                                )
                        elif gfnum == 2 and gwtype == 2:
                            ids_b = lat_b = lon_b = None
                            for df, dw, dv in _iter_pb_fields(raw, gval[0], gval[1]):
                                if df == 1 and dw == 2:
                                    ids_b = dv
                                elif df == 8 and dw == 2:
                                    lat_b = dv
                                elif df == 9 and dw == 2:
                                    lon_b = dv
                            if not (ids_b and lat_b and lon_b):
                                continue
                            # Scan IDs first; skip decoding lat/lon unless at least one ID matches!
                            pos = ids_b[0]
                            end = ids_b[1]
                            acc_id = 0
                            matched_indices: list[tuple[int, int]] = []
                            idx = 0
                            while pos < end:
                                v, pos = _read_varint(raw, pos)
                                acc_id += (v >> 1) ^ -(v & 1)
                                if acc_id in needed_node_ids:
                                    matched_indices.append((idx, acc_id))
                                idx += 1
                            if not matched_indices:
                                continue
                            lats = _decode_packed_sints_delta(raw, lat_b[0], lat_b[1])
                            lons = _decode_packed_sints_delta(raw, lon_b[0], lon_b[1])
                            for m_idx, nid in matched_indices:
                                node_coords[nid] = (
                                    1e-9 * (lon_off + granularity * lons[m_idx]),
                                    1e-9 * (lat_off + granularity * lats[m_idx]),
                                )

    # Assemble output rows
    hv_lines_out: list[dict[str, Any]] = []
    for wid, tags, refs, kv in hv_line_ways:
        coords = [node_coords[nid] for nid in refs if nid in node_coords]
        wkt = linestring_to_wkt(coords)
        if not wkt:
            continue
        hv_lines_out.append(
            {
                "osm_id": f"way/{wid}",
                "voltage_kv": kv,
                "voltages_raw": tags.get("voltage"),
                "name": pick_tag_name(tags) or None,
                "operator": (tags.get("operator") or "").strip() or None,
                "geom_wkt": wkt,
            }
        )

    substations_out: list[dict[str, Any]] = []
    for nid, (tags, lon, lat) in substation_nodes.items():
        kv = parse_max_voltage_kv(tags.get("voltage"))
        substations_out.append(
            {
                "osm_id": f"node/{nid}",
                "voltage_kv": kv,
                "name": pick_tag_name(tags) or None,
                "operator": (tags.get("operator") or "").strip() or None,
                "lon": round(lon, 6),
                "lat": round(lat, 6),
                "geom_wkt": f"POINT({lon:.6f} {lat:.6f})",
            }
        )
    for wid, tags, refs, kv in substation_ways:
        pts = [node_coords[nid] for nid in refs if nid in node_coords]
        if len(pts) > 1 and _pts_close(pts[0], pts[-1]):
            pts = pts[:-1]
        if not pts:
            continue
        lon = sum(p[0] for p in pts) / len(pts)
        lat = sum(p[1] for p in pts) / len(pts)
        substations_out.append(
            {
                "osm_id": f"way/{wid}",
                "voltage_kv": kv,
                "name": pick_tag_name(tags) or None,
                "operator": (tags.get("operator") or "").strip() or None,
                "lon": round(lon, 6),
                "lat": round(lat, 6),
                "geom_wkt": f"POINT({lon:.6f} {lat:.6f})",
            }
        )
    for rid, tags, members, kv in substation_relations:
        pts: list[Point2D] = []
        for mtype, mid, _role in members:
            if mtype == 0 and mid in node_coords:
                pts.append(node_coords[mid])
            elif mtype == 1 and mid in member_way_refs:
                pts.extend(node_coords[nid] for nid in member_way_refs[mid] if nid in node_coords)
        if not pts:
            continue
        lon = sum(p[0] for p in pts) / len(pts)
        lat = sum(p[1] for p in pts) / len(pts)
        substations_out.append(
            {
                "osm_id": f"relation/{rid}",
                "voltage_kv": kv,
                "name": pick_tag_name(tags) or None,
                "operator": (tags.get("operator") or "").strip() or None,
                "lon": round(lon, 6),
                "lat": round(lat, 6),
                "geom_wkt": f"POINT({lon:.6f} {lat:.6f})",
            }
        )

    protected_out: list[dict[str, Any]] = []
    for wid, tags, refs in protected_ways:
        coords = [node_coords[nid] for nid in refs if nid in node_coords]
        polys = assemble_multipolygon_rings([coords], [])
        wkt = multipolygon_rings_to_wkt(polys)
        if not wkt:
            continue
        protected_out.append(
            {
                "osm_id": f"way/{wid}",
                "name": pick_tag_name(tags, fallback="Protected Area (OSM)"),
                "name_ru": (tags.get("name:ru") or "").strip() or None,
                "name_kk": (tags.get("name:kk") or "").strip() or None,
                "iucn_cat": (tags.get("iucn_level") or tags.get("iucn:category") or "").strip() or None,
                "protect_class": (tags.get("protect_class") or "").strip() or None,
                "geom_wkt": wkt,
            }
        )
    for rid, tags, members in protected_relations:
        outer_segs: list[list[Point2D]] = []
        inner_segs: list[list[Point2D]] = []
        for mtype, mid, role in members:
            if mtype != 1:
                continue
            refs = member_way_refs.get(mid)
            if not refs:
                continue
            coords = [node_coords[nid] for nid in refs if nid in node_coords]
            if len(coords) < 2:
                continue
            if role == "inner":
                inner_segs.append(coords)
            elif role in ("", "outer"):
                outer_segs.append(coords)
        polys = assemble_multipolygon_rings(outer_segs, inner_segs)
        wkt = multipolygon_rings_to_wkt(polys)
        if not wkt:
            continue
        protected_out.append(
            {
                "osm_id": f"relation/{rid}",
                "name": pick_tag_name(tags, fallback="Protected Area (OSM)"),
                "name_ru": (tags.get("name:ru") or "").strip() or None,
                "name_kk": (tags.get("name:kk") or "").strip() or None,
                "iucn_cat": (tags.get("iucn_level") or tags.get("iucn:category") or "").strip() or None,
                "protect_class": (tags.get("protect_class") or "").strip() or None,
                "geom_wkt": wkt,
            }
        )

    if not extract_date:
        mtime = pbf_path.stat().st_mtime
        extract_date = datetime.fromtimestamp(mtime, tz=timezone.utc).strftime("%Y-%m-%d")

    return {
        "extract_date": extract_date,
        "hv_lines": hv_lines_out,
        "substations": substations_out,
        "protected_areas": protected_out,
    }


def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def write_context_osm_sqlite(
    output_path: Path,
    *,
    hv_lines: list[dict[str, Any]],
    substations: list[dict[str, Any]],
    protected_areas: list[dict[str, Any]],
    extract_date: str,
    pbf_sha256: str,
) -> dict[str, Any]:
    """Write the decoupled OSM siting context SQLite artifact atomically."""
    output_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = output_path.with_suffix(".sqlite.tmp")
    if tmp_path.exists():
        tmp_path.unlink()

    hv_sub_count = sum(
        1 for s in substations if s.get("voltage_kv") is not None and int(s["voltage_kv"]) >= 110
    )

    conn = sqlite3.connect(tmp_path)
    try:
        conn.executescript(CONTEXT_OSM_SCHEMA_SQL)
        conn.executemany(
            """
            INSERT OR REPLACE INTO ctx_grid_hv_lines
                (osm_id, voltage_kv, voltages_raw, name, operator, geom_wkt)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            [
                (
                    r["osm_id"],
                    int(r["voltage_kv"]),
                    r.get("voltages_raw"),
                    r.get("name"),
                    r.get("operator"),
                    r["geom_wkt"],
                )
                for r in hv_lines
            ],
        )
        conn.executemany(
            """
            INSERT OR REPLACE INTO ctx_grid_substations
                (osm_id, voltage_kv, name, operator, lon, lat, geom_wkt)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            [
                (
                    r["osm_id"],
                    int(r["voltage_kv"]) if r.get("voltage_kv") is not None else None,
                    r.get("name"),
                    r.get("operator"),
                    float(r["lon"]),
                    float(r["lat"]),
                    r["geom_wkt"],
                )
                for r in substations
            ],
        )
        conn.executemany(
            """
            INSERT OR REPLACE INTO ctx_protected_areas
                (osm_id, name, name_ru, name_kk, iucn_cat, protect_class, geom_wkt)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            [
                (
                    r["osm_id"],
                    r["name"],
                    r.get("name_ru"),
                    r.get("name_kk"),
                    r.get("iucn_cat"),
                    r.get("protect_class"),
                    r["geom_wkt"],
                )
                for r in protected_areas
            ],
        )

        metadata = [
            ("source", "OpenStreetMap"),
            ("license", OSM_LICENSE),
            ("attribution", OSM_ATTRIBUTION),
            ("extract_date", extract_date),
            ("pbf_sha256", pbf_sha256),
            ("hv_line_count", str(len(hv_lines))),
            ("substation_count", str(len(substations))),
            ("hv_substation_count", str(hv_sub_count)),
            ("protected_area_count", str(len(protected_areas))),
        ]
        conn.executemany(
            "INSERT OR REPLACE INTO ctx_metadata (key, value) VALUES (?, ?)",
            metadata,
        )
        conn.commit()
    finally:
        conn.close()

    tmp_path.replace(output_path)
    return {
        "output": str(output_path),
        "extract_date": extract_date,
        "pbf_sha256": pbf_sha256,
        "hv_lines": len(hv_lines),
        "substations": len(substations),
        "hv_substations": hv_sub_count,
        "protected_areas": len(protected_areas),
    }


def build_context_from_pbf(pbf_path: Path, output_path: Path) -> dict[str, Any]:
    """Extract OSM siting context layers from a Geofabrik `.osm.pbf` into SQLite."""
    if not pbf_path.is_file():
        raise FileNotFoundError(f"OSM PBF file not found: {pbf_path}")
    pbf_sha256 = _sha256_file(pbf_path)
    extracted = _extract_osm_pbf_stdlib(pbf_path)
    return write_context_osm_sqlite(
        output_path,
        hv_lines=extracted["hv_lines"],
        substations=extracted["substations"],
        protected_areas=extracted["protected_areas"],
        extract_date=extracted["extract_date"],
        pbf_sha256=pbf_sha256,
    )


def build_context_from_fixture(fixture_path: Path, output_path: Path) -> dict[str, Any]:
    """Build a synthetic offline `context_osm.sqlite` from a JSON fixture."""
    payload = json.loads(fixture_path.read_text(encoding="utf-8"))
    return write_context_osm_sqlite(
        output_path,
        hv_lines=payload.get("hv_lines", []),
        substations=payload.get("substations", []),
        protected_areas=payload.get("protected_areas", []),
        extract_date=str(payload.get("extract_date", "2026-12-02")),
        pbf_sha256=str(payload.get("pbf_sha256", "synthetic-offline-fixture")),
    )


def download_geofabrik_pbf(dest_path: Path, url: str = GEOFABRIK_KZ_PBF_URL) -> Path:
    dest_path.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest_path.with_suffix(".pbf.tmp")
    urllib.request.urlretrieve(url, tmp)
    tmp.replace(dest_path)
    return dest_path


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Build decoupled OpenStreetMap siting context SQLite (ODbL 1.0)."
    )
    parser.add_argument(
        "--pbf",
        type=Path,
        default=DEFAULT_PBF_PATH,
        help="Path to kazakhstan-latest.osm.pbf.",
    )
    parser.add_argument(
        "--output",
        type=Path,
        default=DEFAULT_CONTEXT_SQLITE_PATH,
        help="Destination path for context_osm.sqlite.",
    )
    parser.add_argument(
        "--fixture",
        type=Path,
        default=None,
        help="Optional synthetic JSON fixture to build an offline context_osm.sqlite.",
    )
    parser.add_argument(
        "--download",
        action="store_true",
        help="Download Kazakhstan OSM PBF from Geofabrik if --pbf does not exist.",
    )
    args = parser.parse_args(argv)

    if args.fixture is not None:
        summary = build_context_from_fixture(args.fixture, args.output)
    else:
        if not args.pbf.is_file():
            if args.download:
                print(f"Downloading {GEOFABRIK_KZ_PBF_URL} -> {args.pbf} ...", file=sys.stderr)
                download_geofabrik_pbf(args.pbf)
            else:
                parser.error(
                    f"OSM PBF not found: {args.pbf}. Pass --download or place the file locally."
                )
        summary = build_context_from_pbf(args.pbf, args.output)

    print(json.dumps({"status": "ok", **summary}, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
