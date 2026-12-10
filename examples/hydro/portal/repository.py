"""Storage repository for OpenEgiz Hydro Portal (PostGIS in Compose, SQLite in standalone/offline mode)."""

from __future__ import annotations

import json
import math
import os
import sqlite3
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Protocol

from examples.hydro.pipeline.context_osm import (
    OSM_ATTRIBUTION,
    OSM_LICENSE,
    build_osm_url,
    classify_protected_status,
    corridor_to_multipolygon_distance_km,
    haversine_km,
    parse_wkt_linestring,
    parse_wkt_multipolygon,
    point_to_linestring_distance_km,
)
from examples.hydro.pipeline.optimizer import OPTIMIZATION_PROFILES
from examples.hydro.pipeline.validation import RESOLUTION_CEILING_NOTE
from examples.hydro.portal.basins import BASIN_CODES, BASIN_LABELS, classify_basin
from examples.hydro.portal.loader import build_head_curtain_polygon_wkt

VALID_PROTECTED_FILTERS = ("all", "exclude_overlap", "no_mapped_5km")
VALID_SORT_BY = ("energy_desc", "power_desc", "lcoe_asc", "risk_asc", "grid_asc")


@dataclass(frozen=True)
class SiteFilters:
    profile: str = "max_sustainable_energy"
    basin: str | None = None
    min_power_mw: float | None = None
    min_head_m: float | None = None
    max_head_m: float | None = None
    max_lcoe: float | None = None
    risk_class: str | None = None
    strict_only: bool = False
    swot_visibility: str | None = None
    max_grid_km: float | None = None
    protected_filter: str = "all"
    sort_by: str = "energy_desc"
    backbone_id: int | None = None
    limit: int = 200
    offset: int = 0


class HydroRepository(Protocol):
    backend_name: str

    def get_summary(self) -> dict[str, Any]: ...

    def list_candidate_sites(self, filters: SiteFilters) -> dict[str, Any]: ...

    def export_candidate_sites(self, filters: SiteFilters) -> dict[str, Any]: ...

    def get_siting_context_metadata(self) -> dict[str, Any]: ...

    def get_site_passport(self, site_id: str) -> dict[str, Any] | None: ...

    def list_existing_plants(
        self,
        basin: str | None = None,
        status: int | None = None,
        search: str | None = None,
    ) -> dict[str, Any]: ...

    def get_plant_passport(self, feature_id: str) -> dict[str, Any] | None: ...

    def list_backbones(
        self,
        profile: str = "max_sustainable_energy",
        basin: str | None = None,
        limit: int = 30,
    ) -> list[dict[str, Any]]: ...

    def get_river_backbone_profile(
        self,
        backbone_id: int,
        profile: str = "max_sustainable_energy",
    ) -> dict[str, Any] | None: ...

    def get_geojson_layer(
        self,
        layer: str,
        filters: SiteFilters,
    ) -> dict[str, Any]: ...

    def get_validation_report(self) -> dict[str, Any]: ...

    def list_swot_reaches(self) -> dict[str, Any]: ...

    def get_swot_reach(self, reach_id: str) -> dict[str, Any] | None: ...

    def update_swot_reach_observations(
        self,
        reach_id: str,
        parsed: dict[str, Any],
        data_source: str,
    ) -> dict[str, Any] | None: ...
    def set_site_thing_id(self, site_id: str, thing_id: str) -> bool: ...

    def set_plant_thing_id(self, feature_id: str, thing_id: str) -> bool: ...

    def list_linked_twins(self) -> list[dict[str, Any]]: ...


def _simplify_rdp(coords: list[list[float]], epsilon: float) -> list[list[float]]:
    """Iterative Ramer-Douglas-Peucker simplification for [lon, lat] polylines."""
    if len(coords) <= 2:
        return coords
    keep = [False] * len(coords)
    keep[0] = True
    keep[-1] = True
    stack = [(0, len(coords) - 1)]
    eps_sq = epsilon * epsilon
    while stack:
        start, end = stack.pop()
        if end <= start + 1:
            continue
        x1, y1 = coords[start]
        x2, y2 = coords[end]
        dx = x2 - x1
        dy = y2 - y1
        seg_len_sq = dx * dx + dy * dy
        max_d_sq = -1.0
        idx = -1
        for i in range(start + 1, end):
            px, py = coords[i]
            if seg_len_sq <= 1e-18:
                d_sq = (px - x1) ** 2 + (py - y1) ** 2
            else:
                t = max(0.0, min(1.0, ((px - x1) * dx + (py - y1) * dy) / seg_len_sq))
                proj_x = x1 + t * dx
                proj_y = y1 + t * dy
                d_sq = (px - proj_x) ** 2 + (py - proj_y) ** 2
            if d_sq > max_d_sq:
                max_d_sq = d_sq
                idx = i
        if max_d_sq > eps_sq and idx != -1:
            keep[idx] = True
            stack.append((start, idx))
            stack.append((idx, end))
    return [[round(coords[i][0], 4), round(coords[i][1], 4)] for i, k in enumerate(keep) if k]


def _hexagon_ring_coords(lon: float, lat: float, r_meters: float) -> list[list[float]]:
    """Closed flat-top hexagon ring around (lon, lat) in WGS84 degrees."""
    d_lat = r_meters / 111_320.0
    d_lon = r_meters / (111_320.0 * max(0.2, math.cos(math.radians(lat))))
    ring = []
    for i in range(6):
        ang = math.radians(i * 60.0)
        ring.append([round(lon + d_lon * math.cos(ang), 5), round(lat + d_lat * math.sin(ang), 5)])
    ring.append(ring[0])
    return ring


def _build_national_beacon_features(
    sites: list[dict[str, Any]],
    cell_deg: float = 0.34,
) -> list[dict[str, Any]]:
    """Aggregate real candidate sites into national-scale 3D hexagonal potential beacons."""
    cells: dict[tuple[int, int], dict[str, Any]] = {}
    for s in sites:
        lon = float(s["powerhouse_lon"])
        lat = float(s["powerhouse_lat"])
        mw = max(0.0, float(s.get("power_mw") or 0.0))
        gwh = max(0.0, float(s.get("annual_energy_gwh") or 0.0))
        head = max(0.0, float(s.get("net_head_m") or 0.0))
        key = (int(math.floor(lon / cell_deg)), int(math.floor(lat / cell_deg)))
        cell = cells.get(key)
        weight = max(0.1, mw)
        if cell is None:
            cells[key] = {
                "gx": key[0],
                "gy": key[1],
                "site_count": 1,
                "total_power_mw": mw,
                "total_annual_energy_gwh": gwh,
                "max_head_m": head,
                "sum_head_m": head,
                "w_lon": lon * weight,
                "w_lat": lat * weight,
                "w_sum": weight,
                "top_site_id": s["site_id"],
                "top_energy_gwh": gwh,
                "top_power_mw": mw,
                "basin_code": s.get("basin_code") or "ili_balkhash",
            }
        else:
            cell["site_count"] += 1
            cell["total_power_mw"] += mw
            cell["total_annual_energy_gwh"] += gwh
            if head > cell["max_head_m"]:
                cell["max_head_m"] = head
            cell["sum_head_m"] += head
            cell["w_lon"] += lon * weight
            cell["w_lat"] += lat * weight
            cell["w_sum"] += weight
            if gwh > cell["top_energy_gwh"]:
                cell["top_energy_gwh"] = gwh
                cell["top_site_id"] = s["site_id"]
                cell["top_power_mw"] = mw
                cell["basin_code"] = s.get("basin_code") or cell["basin_code"]

    features: list[dict[str, Any]] = []
    for cell in sorted(cells.values(), key=lambda c: c["total_power_mw"], reverse=True):
        c_lon = round(cell["w_lon"] / cell["w_sum"], 5)
        c_lat = round(cell["w_lat"] / cell["w_sum"], 5)
        total_mw = round(cell["total_power_mw"], 2)
        total_gwh = round(cell["total_annual_energy_gwh"], 1)
        max_head = round(cell["max_head_m"], 1)
        mean_head = round(cell["sum_head_m"] / cell["site_count"], 1)
        # Slender relief-model footprint: radius grows gently with capacity so columns read as
        # architectural pins with breathing room between neighbouring 0.34-degree cells.
        radius_m = min(8200.0, max(3600.0, 3000.0 + 1350.0 * math.log1p(total_mw)))
        features.append(
            {
                "type": "Feature",
                "geometry": {
                    "type": "Polygon",
                    "coordinates": [_hexagon_ring_coords(c_lon, c_lat, radius_m)],
                },
                "properties": {
                    "beacon_id": f"{cell['gx']}_{cell['gy']}",
                    "basin_code": cell["basin_code"],
                    "site_count": cell["site_count"],
                    "total_power_mw": total_mw,
                    "total_annual_energy_gwh": total_gwh,
                    "max_head_m": max_head,
                    "mean_head_m": mean_head,
                    "top_site_id": cell["top_site_id"],
                    "top_power_mw": round(cell["top_power_mw"], 2),
                    "lon": c_lon,
                    "lat": c_lat,
                },
            }
        )
    return features


def _exclusion_reasons(seg: dict[str, Any]) -> list[str]:
    reasons: list[str] = []
    if seg["ecological_sensitivity_class"] == 3:
        reasons.append("ecological_no_go")
    if seg["lake_presence"] != 0:
        reasons.append("lake")
    if seg["glacier_presence"] != 0:
        reasons.append("glacier")
    if seg["hp_zone"] != 0:
        reasons.append("hp_zone")
    return reasons


def _parse_wkt_polygon_coords(wkt: str) -> list[list[list[float]]]:
    inner = wkt[len("POLYGON((") : -2]
    ring: list[list[float]] = []
    for pair in inner.split(","):
        x_s, y_s = pair.strip().split()
        ring.append([float(x_s), float(y_s)])
    return [ring]


def _parse_wkt_linestring_coords(wkt: str) -> list[list[float]]:
    text = wkt.strip()
    if text.startswith("MULTILINESTRING(("):
        first_part = text[len("MULTILINESTRING((") :].split("),")[0].rstrip(")")
    elif text.startswith("LINESTRING("):
        first_part = text[len("LINESTRING(") : -1]
    else:
        return []
    coords: list[list[float]] = []
    for pair in first_part.split(","):
        parts = pair.strip().split()
        if len(parts) >= 2:
            coords.append([float(parts[0]), float(parts[1])])
    return coords


def _assemble_backbone_profile(
    backbone_id: int,
    profile: str,
    raw_segments: list[dict[str, Any]],
    raw_sites: list[dict[str, Any]],
    site_segment_map: dict[str, list[int]],
) -> dict[str, Any]:
    """Build synchronized elevation x km longitudinal profile with cascade steps & exclusion bands."""
    cum_km = 0.0
    segments_out: list[dict[str, Any]] = []
    seg_dist_by_id: dict[int, tuple[float, float]] = {}
    excluded_ranges: list[dict[str, Any]] = []
    active_excl: dict[str, Any] | None = None

    max_elev = -math.inf
    min_elev = math.inf

    for seg in raw_segments:
        length_km = max(0.05, float(seg["segment_length_m"]) / 1000.0)
        dist_start = round(cum_km, 3)
        dist_end = round(cum_km + length_km, 3)
        dist_mid = round(cum_km + length_km * 0.5, 3)
        cum_km += length_km

        elev_up = float(seg["elevation_up_m"])
        elev_down = float(seg["elevation_down_m"])
        max_elev = max(max_elev, elev_up, elev_down)
        min_elev = min(min_elev, elev_up, elev_down)

        reasons = _exclusion_reasons(seg)
        is_excluded = len(reasons) > 0
        seg_dist_by_id[int(seg["segment_id"])] = (dist_start, dist_end)

        segments_out.append(
            {
                "segment_id": int(seg["segment_id"]),
                "backbone_seq": int(seg["backbone_seq"]),
                "dist_start_km": dist_start,
                "dist_end_km": dist_end,
                "dist_mid_km": dist_mid,
                "elevation_up_m": round(elev_up, 2),
                "elevation_down_m": round(elev_down, 2),
                "head_segment_m": round(float(seg["head_segment_m"]), 2),
                "q_avg_m3s": round(float(seg["q_avg_m3s"]), 3),
                "q_design_m3s": round(float(seg["q_design_m3s"]), 3),
                "eco_flow_m3s": round(float(seg["eco_flow_m3s"]), 3),
                "mid_lon": float(seg["mid_lon"]),
                "mid_lat": float(seg["mid_lat"]),
                "is_excluded": is_excluded,
                "exclusion_reasons": reasons,
            }
        )

        if is_excluded:
            primary_reason = reasons[0]
            if active_excl is not None and active_excl["reason"] == primary_reason:
                active_excl["dist_end_km"] = dist_end
                active_excl["segment_count"] += 1
            else:
                if active_excl is not None:
                    excluded_ranges.append(active_excl)
                active_excl = {
                    "dist_start_km": dist_start,
                    "dist_end_km": dist_end,
                    "reason": primary_reason,
                    "segment_count": 1,
                }
        else:
            if active_excl is not None:
                excluded_ranges.append(active_excl)
                active_excl = None

    if active_excl is not None:
        excluded_ranges.append(active_excl)

    # Map each candidate site to its exact cumulative distance span along the backbone
    seq_to_dist: dict[int, tuple[float, float]] = {
        s["backbone_seq"]: (s["dist_start_km"], s["dist_end_km"]) for s in segments_out
    }
    cascade_steps: list[dict[str, Any]] = []
    for site in raw_sites:
        seg_ids = site_segment_map.get(site["site_id"], [])
        spans = [seg_dist_by_id[sid] for sid in seg_ids if sid in seg_dist_by_id]
        if spans:
            d_start = min(sp[0] for sp in spans)
            d_end = max(sp[1] for sp in spans)
        else:
            s_span = seq_to_dist.get(int(site["start_seq"]), (0.0, 0.0))
            e_span = seq_to_dist.get(int(site["end_seq"]), s_span)
            d_start = min(s_span[0], e_span[0])
            d_end = max(s_span[1], e_span[1])

        cascade_steps.append(
            {
                "site_id": site["site_id"],
                "cascade_order": int(site["cascade_order"]),
                "dist_start_km": round(d_start, 3),
                "dist_end_km": round(d_end, 3),
                "elevation_intake_m": round(float(site["elevation_intake_m"]), 2),
                "elevation_powerhouse_m": round(float(site["elevation_powerhouse_m"]), 2),
                "gross_head_m": round(float(site["gross_head_m"]), 2),
                "net_head_m": round(float(site["net_head_m"]), 2),
                "power_mw": round(float(site["power_mw"]), 3),
                "annual_energy_gwh": round(float(site["annual_energy_gwh"]), 3),
                "lcoe_usd_mwh": round(float(site["lcoe_usd_mwh"]), 2),
                "turbine_class": site["turbine_class"],
                "risk_class": site["risk_class"],
                "strict_boku_eligible": bool(site["strict_boku_eligible"]),
                "intake_lon": float(site["intake_lon"]),
                "intake_lat": float(site["intake_lat"]),
                "powerhouse_lon": float(site["powerhouse_lon"]),
                "powerhouse_lat": float(site["powerhouse_lat"]),
            }
        )

    cascade_steps.sort(key=lambda s: (s["dist_start_km"], s["cascade_order"]))
    mid_seg = raw_segments[len(raw_segments) // 2]
    basin_code = mid_seg.get("basin_code") or classify_basin(
        float(mid_seg["mid_lon"]), float(mid_seg["mid_lat"])
    )

    return {
        "backbone_id": backbone_id,
        "profile": profile,
        "basin_code": basin_code,
        "segment_count": len(segments_out),
        "total_length_km": round(cum_km, 3),
        "max_elevation_m": round(max_elev, 2) if max_elev > -math.inf else 0.0,
        "min_elevation_m": round(min_elev, 2) if min_elev < math.inf else 0.0,
        "center_lon": float(mid_seg["mid_lon"]),
        "center_lat": float(mid_seg["mid_lat"]),
        "segments": segments_out,
        "cascade_steps": cascade_steps,
        "excluded_ranges": excluded_ranges,
    }


def _normalize_site_row(row: dict[str, Any]) -> dict[str, Any]:
    d = dict(row)
    if "basin_code" not in d or not d["basin_code"]:
        mid_lon = (float(d["intake_lon"]) + float(d["powerhouse_lon"])) * 0.5
        mid_lat = (float(d["intake_lat"]) + float(d["powerhouse_lat"])) * 0.5
        d["basin_code"] = classify_basin(mid_lon, mid_lat)
    d["strict_boku_eligible"] = bool(d["strict_boku_eligible"])
    d["is_prefeasibility_estimate"] = bool(d["is_prefeasibility_estimate"])
    if "swot_blind_zone" in d:
        d["swot_blind_zone"] = bool(d["swot_blind_zone"]) if d["swot_blind_zone"] is not None else True
    d.setdefault("thing_id", None)
    d.setdefault("dist_hv_line_km", None)
    d.setdefault("nearest_hv_voltage_kv", None)
    d.setdefault("dist_substation_km", None)
    d.setdefault("nearest_substation_name", None)
    d.setdefault("nearest_substation_voltage_kv", None)
    d.setdefault("protected_status", None)
    d.setdefault("dist_protected_km", None)
    d.setdefault("nearest_protected_name", None)
    return d


def _build_site_siting_context(
    site: dict[str, Any],
    ctx_meta: dict[str, Any],
) -> dict[str, Any]:
    available = bool(ctx_meta.get("available"))
    mid_lon = (float(site["intake_lon"]) + float(site["powerhouse_lon"])) * 0.5
    mid_lat = (float(site["intake_lat"]) + float(site["powerhouse_lat"])) * 0.5
    osm_url = build_osm_url(mid_lon, mid_lat, zoom=13)
    if not available:
        return {
            "available": False,
            "dist_hv_line_km": None,
            "nearest_hv_voltage_kv": None,
            "dist_substation_km": None,
            "nearest_substation_name": None,
            "nearest_substation_voltage_kv": None,
            "protected_status": None,
            "dist_protected_km": None,
            "nearest_protected_name": None,
            "osm_extract_date": None,
            "attribution": OSM_ATTRIBUTION,
            "license": OSM_LICENSE,
            "osm_url": osm_url,
        }
    return {
        "available": True,
        "dist_hv_line_km": site.get("dist_hv_line_km"),
        "nearest_hv_voltage_kv": site.get("nearest_hv_voltage_kv"),
        "dist_substation_km": site.get("dist_substation_km"),
        "nearest_substation_name": site.get("nearest_substation_name"),
        "nearest_substation_voltage_kv": site.get("nearest_substation_voltage_kv"),
        "protected_status": site.get("protected_status") or "no_mapped_area",
        "dist_protected_km": site.get("dist_protected_km"),
        "nearest_protected_name": site.get("nearest_protected_name"),
        "osm_extract_date": ctx_meta.get("extract_date"),
        "attribution": ctx_meta.get("attribution") or OSM_ATTRIBUTION,
        "license": ctx_meta.get("license") or OSM_LICENSE,
        "osm_url": osm_url,
    }


def _normalize_plant_row(row: dict[str, Any]) -> dict[str, Any]:
    d = dict(row)
    if "basin_code" not in d or not d["basin_code"]:
        d["basin_code"] = classify_basin(d.get("longitude"), d.get("latitude"), d.get("basin_name"))
    d.setdefault("thing_id", None)
    return d


def _site_matches_filters(
    site: dict[str, Any],
    filters: SiteFilters,
    *,
    context_available: bool = False,
) -> bool:
    if filters.basin and site["basin_code"] != filters.basin:
        return False
    if filters.min_power_mw is not None and float(site["power_mw"]) < filters.min_power_mw:
        return False
    if filters.min_head_m is not None and float(site["net_head_m"]) < filters.min_head_m:
        return False
    if filters.max_head_m is not None and float(site["net_head_m"]) > filters.max_head_m:
        return False
    if filters.max_lcoe is not None and float(site["lcoe_usd_mwh"]) > filters.max_lcoe:
        return False
    if filters.risk_class and site["risk_class"] != filters.risk_class:
        return False
    if filters.strict_only and not site["strict_boku_eligible"]:
        return False
    if filters.swot_visibility == "observed" and site.get("swot_blind_zone", True):
        return False
    if filters.swot_visibility == "blind_zone" and not site.get("swot_blind_zone", True):
        return False
    if context_available:
        if filters.max_grid_km is not None:
            dist_grid = site.get("dist_hv_line_km")
            if dist_grid is None or float(dist_grid) > filters.max_grid_km:
                return False
        if filters.protected_filter == "exclude_overlap":
            if site.get("protected_status") == "overlap":
                return False
        elif filters.protected_filter == "no_mapped_5km":
            if site.get("protected_status") != "no_mapped_area":
                return False
    if filters.backbone_id is not None and int(site["backbone_id"]) != filters.backbone_id:
        return False
    return True


def _sort_sites(sites: list[dict[str, Any]], sort_by: str) -> list[dict[str, Any]]:
    if sort_by == "power_desc":
        return sorted(
            sites,
            key=lambda s: (-float(s["power_mw"]), -float(s["annual_energy_gwh"]), s["site_id"]),
        )
    if sort_by == "lcoe_asc":
        return sorted(
            sites,
            key=lambda s: (float(s["lcoe_usd_mwh"]), -float(s["annual_energy_gwh"]), s["site_id"]),
        )
    if sort_by == "risk_asc":
        return sorted(
            sites,
            key=lambda s: (
                float(s["feasibility_risk_score"]),
                -float(s["annual_energy_gwh"]),
                s["site_id"],
            ),
        )
    if sort_by == "grid_asc":
        return sorted(
            sites,
            key=lambda s: (
                s.get("dist_hv_line_km") is None,
                float(s["dist_hv_line_km"]) if s.get("dist_hv_line_km") is not None else math.inf,
                -float(s["annual_energy_gwh"]),
                s["site_id"],
            ),
        )
    return sorted(
        sites,
        key=lambda s: (-float(s["annual_energy_gwh"]), s["site_id"]),
    )


def _postgis_order_by_sql(sort_by: str) -> str:
    if sort_by == "power_desc":
        return "cs.power_mw DESC, cs.annual_energy_gwh DESC, cs.site_id ASC"
    if sort_by == "lcoe_asc":
        return "cs.lcoe_usd_mwh ASC, cs.annual_energy_gwh DESC, cs.site_id ASC"
    if sort_by == "risk_asc":
        return "cs.feasibility_risk_score ASC, cs.annual_energy_gwh DESC, cs.site_id ASC"
    if sort_by == "grid_asc":
        return "ssc.dist_hv_line_km ASC NULLS LAST, cs.annual_energy_gwh DESC, cs.site_id ASC"
    return "cs.annual_energy_gwh DESC, cs.site_id ASC"


def _assemble_validation_report(
    summary_rows: list[dict[str, Any]],
    residual_rows: list[dict[str, Any]],
) -> dict[str, Any]:
    residuals = []
    for r in residual_rows:
        d = dict(r)
        d["matched"] = bool(d["matched"])
        residuals.append(d)

    summary: dict[str, dict[str, Any]] = {}
    for r in summary_rows:
        scope = r["scope"]
        scope_entry = summary.setdefault(
            scope,
            {
                "plant_count": int(r["plant_count"]),
                "matched_count": int(r["matched_count"]),
            },
        )
        scope_entry[r["metric"]] = {
            "n_valid": int(r["n_valid"]),
            "n_evaluated": int(r["n_evaluated"]),
            "mae": r["mae"],
            "mape_pct": r["mape_pct"],
            "bias": r["bias"],
            "median_abs_error": r["median_abs_error"],
            "r2": r["r2"],
        }

    completeness = {
        "total_plants": len(residuals),
        "with_coordinates": sum(
            1 for r in residuals if r["latitude"] is not None and r["longitude"] is not None
        ),
        "matched_plants": sum(1 for r in residuals if r["matched"]),
        "valid_capacity": sum(1 for r in residuals if r["actual_capacity_mw"] is not None),
        "valid_generation": sum(1 for r in residuals if r["actual_generation_gwh"] is not None),
        "valid_head": sum(1 for r in residuals if r["actual_head_m"] is not None),
    }
    return {
        "completeness": completeness,
        "methodology_note": RESOLUTION_CEILING_NOTE,
        "summary": summary,
        "residuals": residuals,
    }


class SqliteHydroRepository:
    """Zero-dependency SQLite repository for standalone mode and offline CI tests."""

    backend_name = "sqlite"

    def __init__(
        self,
        sqlite_path: Path,
        context_sqlite_path: Path | None = None,
    ) -> None:
        self.sqlite_path = Path(sqlite_path)
        if not self.sqlite_path.exists():
            raise FileNotFoundError(f"SQLite catalog not found: {self.sqlite_path}")
        if context_sqlite_path is not None:
            self.context_sqlite_path: Path | None = Path(context_sqlite_path)
        else:
            env_ctx = os.environ.get("HYDRO_CONTEXT_OSM_SQLITE", "").strip()
            if env_ctx and Path(env_ctx).is_file():
                self.context_sqlite_path = Path(env_ctx)
            else:
                sibling = self.sqlite_path.parent / "context_osm.sqlite"
                self.context_sqlite_path = sibling if sibling.is_file() else None
        self._ctx_loaded = False
        self._ctx_meta: dict[str, Any] = {
            "available": False,
            "extract_date": None,
            "license": OSM_LICENSE,
            "attribution": OSM_ATTRIBUTION,
            "counts": {
                "hv_lines": 0,
                "substations": 0,
                "hv_substations": 0,
                "protected_areas": 0,
            },
        }
        self._ctx_hv_lines: list[dict[str, Any]] = []
        self._ctx_substations: list[dict[str, Any]] = []
        self._ctx_hv_substations: list[dict[str, Any]] = []
        self._ctx_protected: list[dict[str, Any]] = []
        self._site_ctx_cache: dict[str, dict[str, Any]] = {}
        self._national_rivers_cache: dict[str, Any] | None = None
        self._national_beacons_cache: dict[str, dict[str, Any]] = {}

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(self.sqlite_path)
        conn.row_factory = sqlite3.Row
        return conn

    def _ensure_context_loaded(self) -> None:
        if self._ctx_loaded:
            return
        self._ctx_loaded = True
        if self.context_sqlite_path is None or not self.context_sqlite_path.is_file():
            return
        ctx_conn = sqlite3.connect(self.context_sqlite_path)
        ctx_conn.row_factory = sqlite3.Row
        try:
            meta = {
                r["key"]: r["value"]
                for r in ctx_conn.execute("SELECT key, value FROM ctx_metadata")
            }
            hv_lines: list[dict[str, Any]] = []
            for r in ctx_conn.execute("SELECT * FROM ctx_grid_hv_lines"):
                coords = parse_wkt_linestring(r["geom_wkt"])
                if len(coords) < 2:
                    continue
                hv_lines.append(
                    {
                        "osm_id": r["osm_id"],
                        "voltage_kv": int(r["voltage_kv"]),
                        "voltages_raw": r["voltages_raw"],
                        "name": r["name"],
                        "operator": r["operator"],
                        "coords": coords,
                        "bbox": (
                            min(p[0] for p in coords),
                            min(p[1] for p in coords),
                            max(p[0] for p in coords),
                            max(p[1] for p in coords),
                        ),
                    }
                )
            substations: list[dict[str, Any]] = []
            for r in ctx_conn.execute("SELECT * FROM ctx_grid_substations"):
                substations.append(
                    {
                        "osm_id": r["osm_id"],
                        "voltage_kv": int(r["voltage_kv"]) if r["voltage_kv"] is not None else None,
                        "name": r["name"],
                        "operator": r["operator"],
                        "lon": float(r["lon"]),
                        "lat": float(r["lat"]),
                    }
                )
            hv_substations = [
                s for s in substations if s["voltage_kv"] is not None and s["voltage_kv"] >= 110
            ]
            protected: list[dict[str, Any]] = []
            for r in ctx_conn.execute("SELECT * FROM ctx_protected_areas"):
                polys = parse_wkt_multipolygon(r["geom_wkt"])
                if not polys:
                    continue
                all_pts = [pt for outer, _ in polys for pt in outer]
                protected.append(
                    {
                        "osm_id": r["osm_id"],
                        "name": r["name"],
                        "name_ru": r["name_ru"],
                        "name_kk": r["name_kk"],
                        "iucn_cat": r["iucn_cat"],
                        "protect_class": r["protect_class"],
                        "polygons": polys,
                        "bbox": (
                            min(p[0] for p in all_pts),
                            min(p[1] for p in all_pts),
                            max(p[0] for p in all_pts),
                            max(p[1] for p in all_pts),
                        ),
                    }
                )

            self._ctx_hv_lines = hv_lines
            self._ctx_substations = substations
            self._ctx_hv_substations = hv_substations
            self._ctx_protected = protected
            self._ctx_meta = {
                "available": bool(hv_lines or substations or protected),
                "extract_date": meta.get("extract_date"),
                "license": meta.get("license") or OSM_LICENSE,
                "attribution": meta.get("attribution") or OSM_ATTRIBUTION,
                "counts": {
                    "hv_lines": len(hv_lines),
                    "substations": len(substations),
                    "hv_substations": len(hv_substations),
                    "protected_areas": len(protected),
                },
            }
        finally:
            ctx_conn.close()

    def get_siting_context_metadata(self) -> dict[str, Any]:
        self._ensure_context_loaded()
        return dict(self._ctx_meta)

    def _compute_site_siting_fields(
        self,
        conn: sqlite3.Connection,
        site: dict[str, Any],
    ) -> dict[str, Any]:
        self._ensure_context_loaded()
        if not self._ctx_meta["available"]:
            return {}
        sid = str(site["site_id"])
        cached = self._site_ctx_cache.get(sid)
        if cached is not None:
            return cached

        ph = (float(site["powerhouse_lon"]), float(site["powerhouse_lat"]))

        # Nearest >=110 kV HV line (no cutoff)
        best_hv_dist = math.inf
        best_hv_kv: int | None = None
        for line in self._ctx_hv_lines:
            d = point_to_linestring_distance_km(ph, line["coords"])
            if d < best_hv_dist:
                best_hv_dist = d
                best_hv_kv = line["voltage_kv"]

        # Nearest substation (prefer >=110 kV if any exist)
        sub_pool = self._ctx_hv_substations or self._ctx_substations
        best_sub_dist = math.inf
        best_sub_name: str | None = None
        best_sub_kv: int | None = None
        for sub in sub_pool:
            d = haversine_km(ph[0], ph[1], sub["lon"], sub["lat"])
            if d < best_sub_dist:
                best_sub_dist = d
                best_sub_name = sub["name"]
                best_sub_kv = sub["voltage_kv"]

        # Full diversion corridor: intake->powerhouse chord + linked river_segments geometries
        corridor_lines: list[list[tuple[float, float]]] = [
            [
                (float(site["intake_lon"]), float(site["intake_lat"])),
                (float(site["powerhouse_lon"]), float(site["powerhouse_lat"])),
            ]
        ]
        if self._has_table(conn, "candidate_site_segments"):
            seg_rows = conn.execute(
                """
                SELECT rs.geom_wkt
                FROM candidate_site_segments css
                JOIN river_segments rs ON rs.segment_id = css.segment_id
                WHERE css.site_id = ?
                """,
                (sid,),
            ).fetchall()
            for sr in seg_rows:
                pts = parse_wkt_linestring(sr["geom_wkt"] or "")
                if len(pts) >= 2:
                    corridor_lines.append(pts)

        pa_overlap = False
        best_pa_dist = math.inf
        best_pa_name: str | None = None
        for pa in self._ctx_protected:
            intersects, dist_km = corridor_to_multipolygon_distance_km(
                corridor_lines, pa["polygons"]
            )
            if intersects:
                pa_overlap = True
                best_pa_dist = 0.0
                best_pa_name = pa["name"]
                break
            if dist_km < best_pa_dist:
                best_pa_dist = dist_km
                best_pa_name = pa["name"]

        dist_pa_val = (
            round(best_pa_dist, 2) if math.isfinite(best_pa_dist) else None
        )
        computed = {
            "dist_hv_line_km": round(best_hv_dist, 2) if math.isfinite(best_hv_dist) else None,
            "nearest_hv_voltage_kv": best_hv_kv,
            "dist_substation_km": round(best_sub_dist, 2) if math.isfinite(best_sub_dist) else None,
            "nearest_substation_name": best_sub_name,
            "nearest_substation_voltage_kv": best_sub_kv,
            "protected_status": classify_protected_status(pa_overlap, dist_pa_val),
            "dist_protected_km": dist_pa_val,
            "nearest_protected_name": best_pa_name,
        }
        self._site_ctx_cache[sid] = computed
        return computed

    def get_summary(self) -> dict[str, Any]:
        ctx_meta = self.get_siting_context_metadata()
        with self._connect() as conn:
            metadata = {
                r["key"]: r["value"]
                for r in conn.execute("SELECT key, value FROM catalog_metadata")
            }
            seg_count, bb_count = conn.execute(
                "SELECT COUNT(*), COUNT(DISTINCT backbone_id) FROM river_segments"
            ).fetchone()
            plant_count = conn.execute("SELECT COUNT(*) FROM existing_plants").fetchone()[0]
            profiles = [
                dict(r)
                for r in conn.execute("SELECT * FROM profile_summaries ORDER BY profile")
            ]

            basin_counts = {code: 0 for code in BASIN_CODES}
            for r in conn.execute(
                "SELECT intake_lon, intake_lat, powerhouse_lon, powerhouse_lat "
                "FROM candidate_sites WHERE profile = 'max_sustainable_energy'"
            ):
                code = classify_basin(
                    (r["intake_lon"] + r["powerhouse_lon"]) * 0.5,
                    (r["intake_lat"] + r["powerhouse_lat"]) * 0.5,
                )
                basin_counts[code] = basin_counts.get(code, 0) + 1

            basins = [
                {
                    "code": code,
                    "label_en": BASIN_LABELS[code]["en"],
                    "label_kz": BASIN_LABELS[code]["kz"],
                    "candidate_site_count": basin_counts.get(code, 0),
                }
                for code in BASIN_CODES
            ]
            return {
                "backend": self.backend_name,
                "metadata": metadata,
                "counts": {
                    "river_segments": int(seg_count),
                    "river_backbones": int(bb_count),
                    "existing_plants": int(plant_count),
                },
                "profiles": profiles,
                "basins": basins,
                "siting_context": ctx_meta,
            }

    def _query_matching_sites(self, filters: SiteFilters) -> tuple[list[dict[str, Any]], float, float, dict[str, Any]]:
        ctx_meta = self.get_siting_context_metadata()
        ctx_avail = bool(ctx_meta["available"])
        with self._connect() as conn:
            if self._has_table(conn, "swot_site_audit"):
                rows = conn.execute(
                    """
                    SELECT cs.*, COALESCE(ssa.blind_zone, 1) AS swot_blind_zone
                    FROM candidate_sites cs
                    LEFT JOIN swot_site_audit ssa
                      ON ssa.entity_kind = 'candidate_site' AND ssa.entity_id = cs.site_id
                    WHERE cs.profile = ?
                    ORDER BY cs.annual_energy_gwh DESC
                    """,
                    (filters.profile,),
                ).fetchall()
            else:
                rows = conn.execute(
                    "SELECT *, 1 AS swot_blind_zone FROM candidate_sites WHERE profile = ? ORDER BY annual_energy_gwh DESC",
                    (filters.profile,),
                ).fetchall()

            matched: list[dict[str, Any]] = []
            total_power = 0.0
            total_energy = 0.0
            for row in rows:
                site = _normalize_site_row(dict(row))
                if ctx_avail:
                    site.update(self._compute_site_siting_fields(conn, site))
                if _site_matches_filters(site, filters, context_available=ctx_avail):
                    matched.append(site)
                    total_power += float(site["power_mw"])
                    total_energy += float(site["annual_energy_gwh"])

        matched = _sort_sites(matched, filters.sort_by)
        return matched, total_power, total_energy, ctx_meta

    def list_candidate_sites(self, filters: SiteFilters) -> dict[str, Any]:
        matched, total_power, total_energy, ctx_meta = self._query_matching_sites(filters)
        page = matched[filters.offset : filters.offset + filters.limit]
        return {
            "profile": filters.profile,
            "sort_by": filters.sort_by,
            "siting_context_available": bool(ctx_meta["available"]),
            "total_matching": len(matched),
            "total_power_mw": round(total_power, 3),
            "total_annual_energy_gwh": round(total_energy, 3),
            "limit": filters.limit,
            "offset": filters.offset,
            "sites": page,
        }

    def export_candidate_sites(self, filters: SiteFilters) -> dict[str, Any]:
        matched, total_power, total_energy, ctx_meta = self._query_matching_sites(filters)
        return {
            "profile": filters.profile,
            "sort_by": filters.sort_by,
            "siting_context": ctx_meta,
            "total_matching": len(matched),
            "total_power_mw": round(total_power, 3),
            "total_annual_energy_gwh": round(total_energy, 3),
            "sites": matched,
        }

    def get_site_passport(self, site_id: str) -> dict[str, Any] | None:
        ctx_meta = self.get_siting_context_metadata()
        with self._connect() as conn:
            row = conn.execute(
                "SELECT * FROM candidate_sites WHERE site_id = ?", (site_id,)
            ).fetchone()
            if row is None:
                return None
            site = _normalize_site_row(dict(row))
            if ctx_meta["available"]:
                site.update(self._compute_site_siting_fields(conn, site))
            seg_rows = conn.execute(
                "SELECT segment_id FROM candidate_site_segments WHERE site_id = ? ORDER BY backbone_seq",
                (site_id,),
            ).fetchall()
            bb_row = conn.execute(
                "SELECT COUNT(*) AS cnt, COALESCE(MAX(glacier_presence), 0) AS gp FROM river_segments WHERE backbone_id = ?",
                (site["backbone_id"],),
            ).fetchone()
            bb_count = int(bb_row["cnt"])
            glacier_presence = int(bb_row["gp"] or 0)
            swot_info = self._lookup_entity_swot(conn, "candidate_site", site_id)
        return {
            "kind": "candidate_site",
            **site,
            "glacier_presence": glacier_presence,
            "segment_ids": [int(r["segment_id"]) for r in seg_rows],
            "backbone_segment_count": bb_count,
            "swot": swot_info,
            "siting_context": _build_site_siting_context(site, ctx_meta),
            "twin": {"thing_id": site["thing_id"], "promoted": site["thing_id"] is not None},
        }

    def list_existing_plants(
        self,
        basin: str | None = None,
        status: int | None = None,
        search: str | None = None,
    ) -> dict[str, Any]:
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT * FROM existing_plants ORDER BY COALESCE(design_capacity_mw, 0) DESC, name ASC"
            ).fetchall()
        plants = []
        q = search.strip().lower() if search else None
        for r in rows:
            p = _normalize_plant_row(dict(r))
            if basin and p["basin_code"] != basin:
                continue
            if status is not None and p.get("operational_status") != status:
                continue
            if q and q not in (p.get("name") or "").lower() and q not in (p.get("river_name") or "").lower():
                continue
            plants.append(p)
        return {"total": len(plants), "plants": plants}

    def get_plant_passport(self, feature_id: str) -> dict[str, Any] | None:
        with self._connect() as conn:
            row = conn.execute(
                "SELECT * FROM existing_plants WHERE feature_id = ?", (feature_id,)
            ).fetchone()
            if row is None:
                return None
            plant = _normalize_plant_row(dict(row))
            validation_row = self._lookup_plant_validation(conn, feature_id)
            swot_info = self._lookup_entity_swot(conn, "existing_plant", feature_id)
        return {
            "kind": "existing_plant",
            **plant,
            "osm_url": build_osm_url(plant.get("longitude"), plant.get("latitude"), zoom=13),
            "validation": validation_row,
            "swot": swot_info,
            "twin": {"thing_id": plant["thing_id"], "promoted": plant["thing_id"] is not None},
        }

    def list_backbones(
        self,
        profile: str = "max_sustainable_energy",
        basin: str | None = None,
        limit: int = 30,
    ) -> list[dict[str, Any]]:
        with self._connect() as conn:
            site_rows = conn.execute(
                """
                SELECT backbone_id,
                       COUNT(*) AS site_count,
                       SUM(power_mw) AS total_power_mw,
                       SUM(annual_energy_gwh) AS total_annual_energy_gwh,
                       AVG(intake_lon) AS center_lon,
                       AVG(intake_lat) AS center_lat,
                       MAX(elevation_intake_m) AS max_elevation_m,
                       MIN(elevation_powerhouse_m) AS min_elevation_m
                FROM candidate_sites
                WHERE profile = ?
                GROUP BY backbone_id
                ORDER BY total_annual_energy_gwh DESC
                """,
                (profile,),
            ).fetchall()

            results: list[dict[str, Any]] = []
            for r in site_rows:
                b_code = classify_basin(float(r["center_lon"]), float(r["center_lat"]))
                if basin and b_code != basin:
                    continue
                seg_meta = conn.execute(
                    """
                    SELECT COUNT(*) AS seg_count,
                           SUM(segment_length_m) / 1000.0 AS total_length_km,
                           MAX(elevation_up_m) AS max_elev,
                           MIN(elevation_down_m) AS min_elev
                    FROM river_segments
                    WHERE backbone_id = ?
                    """,
                    (r["backbone_id"],),
                ).fetchone()
                results.append(
                    {
                        "backbone_id": int(r["backbone_id"]),
                        "basin_code": b_code,
                        "site_count": int(r["site_count"]),
                        "segment_count": int(seg_meta["seg_count"]),
                        "total_length_km": round(float(seg_meta["total_length_km"] or 0.0), 2),
                        "total_power_mw": round(float(r["total_power_mw"]), 3),
                        "total_annual_energy_gwh": round(float(r["total_annual_energy_gwh"]), 3),
                        "max_elevation_m": round(float(seg_meta["max_elev"] or 0.0), 1),
                        "min_elevation_m": round(float(seg_meta["min_elev"] or 0.0), 1),
                        "center_lon": float(r["center_lon"]),
                        "center_lat": float(r["center_lat"]),
                    }
                )
                if len(results) >= limit:
                    break
        return results

    def get_river_backbone_profile(
        self,
        backbone_id: int,
        profile: str = "max_sustainable_energy",
    ) -> dict[str, Any] | None:
        with self._connect() as conn:
            seg_rows = [
                dict(r)
                for r in conn.execute(
                    "SELECT * FROM river_segments WHERE backbone_id = ? ORDER BY backbone_seq ASC",
                    (backbone_id,),
                ).fetchall()
            ]
            if not seg_rows:
                return None
            site_rows = [
                dict(r)
                for r in conn.execute(
                    """
                    SELECT * FROM candidate_sites
                    WHERE backbone_id = ? AND profile = ?
                    ORDER BY cascade_order ASC
                    """,
                    (backbone_id, profile),
                ).fetchall()
            ]
            seg_map: dict[str, list[int]] = {}
            for r in conn.execute(
                """
                SELECT site_id, segment_id
                FROM candidate_site_segments
                WHERE backbone_id = ? AND profile = ?
                ORDER BY backbone_seq ASC
                """,
                (backbone_id, profile),
            ).fetchall():
                seg_map.setdefault(r["site_id"], []).append(int(r["segment_id"]))
        return _assemble_backbone_profile(backbone_id, profile, seg_rows, site_rows, seg_map)

    def get_geojson_layer(self, layer: str, filters: SiteFilters) -> dict[str, Any]:
        features: list[dict[str, Any]] = []
        if layer == "existing_plants":
            plants = self.list_existing_plants(basin=filters.basin)["plants"]
            for p in plants:
                if p["longitude"] is None or p["latitude"] is None:
                    continue
                features.append(
                    {
                        "type": "Feature",
                        "geometry": {
                            "type": "Point",
                            "coordinates": [float(p["longitude"]), float(p["latitude"])],
                        },
                        "properties": {
                            "feature_id": p["feature_id"],
                            "name": p["name"],
                            "basin_code": p["basin_code"],
                            "design_capacity_mw": p["design_capacity_mw"],
                            "annual_generation_gwh": p["annual_generation_gwh"],
                            "hydraulic_head_m": p["hydraulic_head_m"],
                            "operational_status": p["operational_status"],
                        },
                    }
                )
        elif layer == "national_beacons":
            cache_key = (
                filters.profile
                if (
                    not filters.basin
                    and filters.min_power_mw is None
                    and filters.min_head_m is None
                    and filters.max_head_m is None
                    and filters.max_lcoe is None
                    and not filters.risk_class
                    and not filters.strict_only
                    and not filters.swot_visibility
                    and filters.max_grid_km is None
                    and filters.protected_filter == "all"
                    and filters.backbone_id is None
                )
                else None
            )
            if cache_key and cache_key in self._national_beacons_cache:
                return self._national_beacons_cache[cache_key]
            matched, _, _, _ = self._query_matching_sites(filters)
            fc = {
                "type": "FeatureCollection",
                "features": _build_national_beacon_features(matched),
            }
            if cache_key:
                self._national_beacons_cache[cache_key] = fc
            return fc
        elif layer in ("candidate_sites", "candidate_site_curtains"):
            sites_resp = self.list_candidate_sites(
                SiteFilters(
                    profile=filters.profile,
                    basin=filters.basin,
                    min_power_mw=filters.min_power_mw,
                    min_head_m=filters.min_head_m,
                    max_head_m=filters.max_head_m,
                    max_lcoe=filters.max_lcoe,
                    risk_class=filters.risk_class,
                    strict_only=filters.strict_only,
                    swot_visibility=filters.swot_visibility,
                    max_grid_km=filters.max_grid_km,
                    protected_filter=filters.protected_filter,
                    sort_by=filters.sort_by,
                    backbone_id=filters.backbone_id,
                    limit=min(filters.limit, 2500),
                    offset=0,
                )
            )
            for s in sites_resp["sites"]:
                props = {
                    "site_id": s["site_id"],
                    "profile": s["profile"],
                    "backbone_id": s["backbone_id"],
                    "basin_code": s["basin_code"],
                    "gross_head_m": s["gross_head_m"],
                    "net_head_m": s["net_head_m"],
                    "power_mw": s["power_mw"],
                    "annual_energy_gwh": s["annual_energy_gwh"],
                    "lcoe_usd_mwh": s["lcoe_usd_mwh"],
                    "risk_class": s["risk_class"],
                    "turbine_class": s["turbine_class"],
                    "strict_boku_eligible": 1 if s["strict_boku_eligible"] else 0,
                    "swot_blind_zone": 1 if s.get("swot_blind_zone", True) else 0,
                    "dist_hv_line_km": s.get("dist_hv_line_km"),
                    "nearest_hv_voltage_kv": s.get("nearest_hv_voltage_kv"),
                    "protected_status": s.get("protected_status"),
                }
                if layer == "candidate_site_curtains":
                    wkt = build_head_curtain_polygon_wkt(
                        s["intake_lon"],
                        s["intake_lat"],
                        s["powerhouse_lon"],
                        s["powerhouse_lat"],
                        s["power_mw"],
                    )
                    geom: dict[str, Any] = {
                        "type": "Polygon",
                        "coordinates": _parse_wkt_polygon_coords(wkt),
                    }
                else:
                    geom = {
                        "type": "LineString",
                        "coordinates": [
                            [float(s["intake_lon"]), float(s["intake_lat"])],
                            [float(s["powerhouse_lon"]), float(s["powerhouse_lat"])],
                        ],
                    }
                features.append({"type": "Feature", "geometry": geom, "properties": props})
        elif layer == "river_segments":
            with self._connect() as conn:
                if filters.backbone_id is not None:
                    rows = conn.execute(
                        "SELECT * FROM river_segments WHERE backbone_id = ? ORDER BY backbone_seq",
                        (filters.backbone_id,),
                    ).fetchall()
                    for r in rows:
                        coords = _parse_wkt_linestring_coords(r["geom_wkt"])
                        if len(coords) < 2:
                            coords = [
                                [float(r["start_lon"]), float(r["start_lat"])],
                                [float(r["end_lon"]), float(r["end_lat"])],
                            ]
                        features.append(
                            {
                                "type": "Feature",
                                "geometry": {"type": "LineString", "coordinates": coords},
                                "properties": {
                                    "segment_id": int(r["segment_id"]),
                                    "backbone_id": int(r["backbone_id"]),
                                    "q_avg_m3s": float(r["q_avg_m3s"]),
                                    "stream_order": int(r["stream_order"]),
                                    "head_segment_m": float(r["head_segment_m"]),
                                    "is_excluded": bool(
                                        r["ecological_sensitivity_class"] == 3
                                        or r["lake_presence"] != 0
                                        or r["glacier_presence"] != 0
                                        or r["hp_zone"] != 0
                                    ),
                                },
                            }
                        )
                else:
                    if self._national_rivers_cache is not None:
                        return self._national_rivers_cache
                    total_segs = int(conn.execute("SELECT COUNT(*) FROM river_segments").fetchone()[0])
                    if total_segs <= 2000:
                        rows = conn.execute(
                            "SELECT * FROM river_segments ORDER BY q_avg_m3s DESC LIMIT ?",
                            (min(filters.limit, 2500),),
                        ).fetchall()
                        for r in rows:
                            coords = _parse_wkt_linestring_coords(r["geom_wkt"])
                            if len(coords) < 2:
                                coords = [
                                    [float(r["start_lon"]), float(r["start_lat"])],
                                    [float(r["end_lon"]), float(r["end_lat"])],
                                ]
                            features.append(
                                {
                                    "type": "Feature",
                                    "geometry": {"type": "LineString", "coordinates": coords},
                                    "properties": {
                                        "segment_id": int(r["segment_id"]),
                                        "backbone_id": int(r["backbone_id"]),
                                        "q_avg_m3s": float(r["q_avg_m3s"]),
                                        "stream_order": int(r["stream_order"]),
                                        "head_segment_m": float(r["head_segment_m"]),
                                        "is_excluded": bool(
                                            r["ecological_sensitivity_class"] == 3
                                            or r["lake_presence"] != 0
                                            or r["glacier_presence"] != 0
                                            or r["hp_zone"] != 0
                                        ),
                                    },
                                }
                            )
                        return {"type": "FeatureCollection", "features": features}

                    # Full Kazakhstan catalog: assemble simplified nationwide river arteries by Strahler
                    # stream_order >= 5 OR q_avg_m3s >= 10.0 so West/North/Center/South/East rivers all read cleanly.
                    rows = conn.execute(
                        """
                        SELECT backbone_id, backbone_seq, stream_order, q_avg_m3s,
                               start_lon, start_lat, end_lon, end_lat,
                               lake_presence, glacier_presence, hp_zone, ecological_sensitivity_class
                        FROM river_segments
                        WHERE stream_order >= 5 OR q_avg_m3s >= 10.0
                        ORDER BY backbone_id ASC, backbone_seq ASC
                        """
                    ).fetchall()
                    cur_bb: int | None = None
                    cur_seq: int | None = None
                    cur_pts: list[list[float]] = []
                    cur_q: list[float] = []
                    cur_so: int = 0
                    cur_excl = False

                    def _flush_run() -> None:
                        if len(cur_pts) < 2 or cur_bb is None:
                            return
                        simp = _simplify_rdp(cur_pts, 0.014)
                        if len(simp) < 2:
                            return
                        cur_q.sort()
                        rep_q = cur_q[int(len(cur_q) * 0.75)]
                        features.append(
                            {
                                "type": "Feature",
                                "geometry": {"type": "LineString", "coordinates": simp},
                                "properties": {
                                    "backbone_id": cur_bb,
                                    "q_avg_m3s": round(float(rep_q), 2),
                                    "stream_order": int(cur_so),
                                    "is_excluded": bool(cur_excl),
                                },
                            }
                        )

                    for r in rows:
                        bb = int(r["backbone_id"])
                        seq = int(r["backbone_seq"])
                        s_pt = [float(r["start_lon"]), float(r["start_lat"])]
                        e_pt = [float(r["end_lon"]), float(r["end_lat"])]
                        is_excl = bool(
                            r["ecological_sensitivity_class"] == 3
                            or r["lake_presence"] != 0
                            or r["glacier_presence"] != 0
                            or r["hp_zone"] != 0
                        )
                        disjoint = (
                            cur_bb != bb
                            or cur_seq is None
                            or seq - cur_seq > 2
                            or (
                                cur_pts
                                and (
                                    abs(cur_pts[-1][0] - s_pt[0]) > 0.25
                                    or abs(cur_pts[-1][1] - s_pt[1]) > 0.25
                                )
                            )
                        )
                        if disjoint:
                            _flush_run()
                            cur_bb = bb
                            cur_pts = [s_pt, e_pt]
                            cur_q = [float(r["q_avg_m3s"])]
                            cur_so = int(r["stream_order"])
                            cur_excl = is_excl
                        else:
                            cur_pts.append(e_pt)
                            cur_q.append(float(r["q_avg_m3s"]))
                            if int(r["stream_order"]) > cur_so:
                                cur_so = int(r["stream_order"])
                            cur_excl = cur_excl or is_excl
                        cur_seq = seq
                    _flush_run()
                    self._national_rivers_cache = {"type": "FeatureCollection", "features": features}
                    return self._national_rivers_cache
        elif layer == "swot_reaches":
            for r in self.list_swot_reaches()["reaches"]:
                coords = _parse_wkt_linestring_coords(r.get("geom_wkt") or "")
                if len(coords) < 2:
                    continue
                features.append(
                    {
                        "type": "Feature",
                        "geometry": {"type": "LineString", "coordinates": coords},
                        "properties": {
                            "reach_id": r["reach_id"],
                            "river_name": r["river_name"],
                            "station_label": r["station_label"],
                            "basin_code": r["basin_code"],
                            "pass_count": r["pass_count"],
                            "valid_pass_count": r["valid_pass_count"],
                            "mean_wse_m": r["mean_wse_m"],
                            "mean_width_m": r["mean_width_m"],
                            "mean_slope": r["mean_slope"],
                            "data_source": r["data_source"],
                        },
                    }
                )
        elif layer == "swot_blind_zones":
            for z in self.list_swot_reaches()["blind_zones"]:
                wkt = z.get("geom_wkt") or ""
                if not wkt.startswith("POLYGON(("):
                    continue
                features.append(
                    {
                        "type": "Feature",
                        "geometry": {
                            "type": "Polygon",
                            "coordinates": _parse_wkt_polygon_coords(wkt),
                        },
                        "properties": {
                            "zone_id": z["zone_id"],
                            "name_en": z["name_en"],
                            "name_kz": z["name_kz"],
                            "basin_code": z["basin_code"],
                            "reason": z["reason"],
                            "segment_count": z["segment_count"],
                            "candidate_site_count": z["candidate_site_count"],
                        },
                    }
                )
        elif layer == "ctx_grid_hv_lines":
            self._ensure_context_loaded()
            for line in self._ctx_hv_lines:
                features.append(
                    {
                        "type": "Feature",
                        "geometry": {
                            "type": "LineString",
                            "coordinates": [[p[0], p[1]] for p in line["coords"]],
                        },
                        "properties": {
                            "osm_id": line["osm_id"],
                            "voltage_kv": line["voltage_kv"],
                            "name": line["name"],
                            "operator": line["operator"],
                        },
                    }
                )
        elif layer == "ctx_grid_substations":
            self._ensure_context_loaded()
            for sub in self._ctx_substations:
                features.append(
                    {
                        "type": "Feature",
                        "geometry": {
                            "type": "Point",
                            "coordinates": [sub["lon"], sub["lat"]],
                        },
                        "properties": {
                            "osm_id": sub["osm_id"],
                            "voltage_kv": sub["voltage_kv"],
                            "name": sub["name"],
                            "operator": sub["operator"],
                        },
                    }
                )
        elif layer == "ctx_protected_areas":
            self._ensure_context_loaded()
            for pa in self._ctx_protected:
                mp_coords = [
                    [
                        [[p[0], p[1]] for p in outer],
                        *[[[p[0], p[1]] for p in hole] for hole in inners],
                    ]
                    for outer, inners in pa["polygons"]
                ]
                features.append(
                    {
                        "type": "Feature",
                        "geometry": {
                            "type": "MultiPolygon",
                            "coordinates": mp_coords,
                        },
                        "properties": {
                            "osm_id": pa["osm_id"],
                            "name": pa["name"],
                            "name_ru": pa["name_ru"],
                            "name_kk": pa["name_kk"],
                            "iucn_cat": pa["iucn_cat"],
                            "protect_class": pa["protect_class"],
                        },
                    }
                )
        return {"type": "FeatureCollection", "features": features}

    def _has_table(self, conn: sqlite3.Connection, table_name: str) -> bool:
        return (
            conn.execute(
                "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (table_name,)
            ).fetchone()
            is not None
        )

    def _lookup_plant_validation(
        self, conn: sqlite3.Connection, feature_id: str
    ) -> dict[str, Any] | None:
        if not self._has_table(conn, "validation_residuals"):
            return None
        row = conn.execute(
            "SELECT * FROM validation_residuals WHERE feature_id = ?", (feature_id,)
        ).fetchone()
        if row is None:
            return None
        d = dict(row)
        d["matched"] = bool(d["matched"])
        return d

    def _lookup_entity_swot(
        self, conn: sqlite3.Connection, entity_kind: str, entity_id: str
    ) -> dict[str, Any] | None:
        if not self._has_table(conn, "swot_site_audit"):
            return None
        row = conn.execute(
            "SELECT * FROM swot_site_audit WHERE entity_kind = ? AND entity_id = ?",
            (entity_kind, entity_id),
        ).fetchone()
        if row is None:
            return {
                "blind_zone": True,
                "blind_zone_reason": "no_sword_reach_coverage",
                "reach_id": None,
                "distance_km": None,
                "reach": None,
                "observations": [],
            }
        blind_zone = bool(row["blind_zone"])
        reach_id = row["reach_id"]
        reach = None
        observations: list[dict[str, Any]] = []
        if not blind_zone and reach_id and self._has_table(conn, "swot_reaches"):
            r_row = conn.execute(
                "SELECT * FROM swot_reaches WHERE reach_id = ?", (reach_id,)
            ).fetchone()
            if r_row is not None:
                reach = dict(r_row)
                observations = [
                    dict(o)
                    for o in conn.execute(
                        "SELECT reach_id, time_str, wse_m, width_m, slope FROM swot_observations "
                        "WHERE reach_id = ? ORDER BY time_str ASC",
                        (reach_id,),
                    ).fetchall()
                ]
        return {
            "blind_zone": blind_zone,
            "blind_zone_reason": row["blind_zone_reason"],
            "reach_id": reach_id,
            "distance_km": row["distance_km"],
            "reach": reach,
            "observations": observations,
        }

    def get_validation_report(self) -> dict[str, Any]:
        with self._connect() as conn:
            if not self._has_table(conn, "validation_residuals"):
                return _assemble_validation_report([], [])
            summary_rows = [
                dict(r) for r in conn.execute("SELECT * FROM validation_summary").fetchall()
            ]
            residual_rows = [
                dict(r)
                for r in conn.execute(
                    "SELECT * FROM validation_residuals ORDER BY COALESCE(actual_capacity_mw, 0) DESC, name ASC"
                ).fetchall()
            ]
        return _assemble_validation_report(summary_rows, residual_rows)

    def list_swot_reaches(self) -> dict[str, Any]:
        with self._connect() as conn:
            if not self._has_table(conn, "swot_reaches"):
                return {"reaches": [], "blind_zones": [], "summary": {}}
            reaches = [
                dict(r)
                for r in conn.execute(
                    "SELECT * FROM swot_reaches ORDER BY basin_code, river_name, reach_id"
                ).fetchall()
            ]
            blind_zones = (
                [
                    dict(z)
                    for z in conn.execute(
                        "SELECT * FROM swot_blind_zones ORDER BY zone_id"
                    ).fetchall()
                ]
                if self._has_table(conn, "swot_blind_zones")
                else []
            )
            site_obs = site_bz = plant_obs = plant_bz = 0
            if self._has_table(conn, "swot_site_audit"):
                for r in conn.execute(
                    "SELECT entity_kind, blind_zone, COUNT(*) AS cnt "
                    "FROM swot_site_audit GROUP BY entity_kind, blind_zone"
                ).fetchall():
                    if r["entity_kind"] == "candidate_site":
                        if r["blind_zone"]:
                            site_bz = int(r["cnt"])
                        else:
                            site_obs = int(r["cnt"])
                    elif r["entity_kind"] == "existing_plant":
                        if r["blind_zone"]:
                            plant_bz = int(r["cnt"])
                        else:
                            plant_obs = int(r["cnt"])
        return {
            "summary": {
                "observed_reach_count": len(reaches),
                "blind_zone_polygon_count": len(blind_zones),
                "candidate_sites_observed": site_obs,
                "candidate_sites_blind_zone": site_bz,
                "existing_plants_observed": plant_obs,
                "existing_plants_blind_zone": plant_bz,
            },
            "reaches": reaches,
            "blind_zones": blind_zones,
        }

    def get_swot_reach(self, reach_id: str) -> dict[str, Any] | None:
        with self._connect() as conn:
            if not self._has_table(conn, "swot_reaches"):
                return None
            row = conn.execute(
                "SELECT * FROM swot_reaches WHERE reach_id = ?", (reach_id,)
            ).fetchone()
            if row is None:
                return None
            obs = [
                dict(o)
                for o in conn.execute(
                    "SELECT reach_id, time_str, wse_m, width_m, slope FROM swot_observations "
                    "WHERE reach_id = ? ORDER BY time_str ASC",
                    (reach_id,),
                ).fetchall()
            ]
        return {"reach": dict(row), "observations": obs}

    def update_swot_reach_observations(
        self,
        reach_id: str,
        parsed: dict[str, Any],
        data_source: str,
    ) -> dict[str, Any] | None:
        with self._connect() as conn:
            if not self._has_table(conn, "swot_reaches"):
                return None
            exists = conn.execute(
                "SELECT 1 FROM swot_reaches WHERE reach_id = ?", (reach_id,)
            ).fetchone()
            if exists is None:
                return None
            conn.execute(
                """
                UPDATE swot_reaches
                SET pass_count = ?, valid_pass_count = ?, first_obs_utc = ?,
                    last_obs_utc = ?, mean_wse_m = ?, min_wse_m = ?, max_wse_m = ?,
                    mean_width_m = ?, mean_slope = ?, data_source = ?
                WHERE reach_id = ?
                """,
                (
                    parsed["pass_count"],
                    parsed["valid_pass_count"],
                    parsed["first_obs_utc"],
                    parsed["last_obs_utc"],
                    parsed["mean_wse_m"],
                    parsed["min_wse_m"],
                    parsed["max_wse_m"],
                    parsed["mean_width_m"],
                    parsed["mean_slope"],
                    data_source,
                    reach_id,
                ),
            )
            if parsed.get("observations"):
                conn.execute("DELETE FROM swot_observations WHERE reach_id = ?", (reach_id,))
                conn.executemany(
                    "INSERT OR REPLACE INTO swot_observations VALUES (?, ?, ?, ?, ?)",
                    [
                        (o["reach_id"], o["time_str"], o["wse_m"], o["width_m"], o["slope"])
                        for o in parsed["observations"]
                    ],
                )
            conn.commit()
        return self.get_swot_reach(reach_id)
    def _ensure_sqlite_thing_id_column(self, conn: sqlite3.Connection, table: str) -> None:
        cols = {r["name"] for r in conn.execute(f"PRAGMA table_info({table})").fetchall()}
        if "thing_id" not in cols:
            conn.execute(f"ALTER TABLE {table} ADD COLUMN thing_id TEXT")

    def set_site_thing_id(self, site_id: str, thing_id: str) -> bool:
        with self._connect() as conn:
            self._ensure_sqlite_thing_id_column(conn, "candidate_sites")
            cur = conn.execute(
                "UPDATE candidate_sites SET thing_id = ? WHERE site_id = ?",
                (thing_id, site_id),
            )
            conn.commit()
            return cur.rowcount > 0

    def set_plant_thing_id(self, feature_id: str, thing_id: str) -> bool:
        with self._connect() as conn:
            self._ensure_sqlite_thing_id_column(conn, "existing_plants")
            cur = conn.execute(
                "UPDATE existing_plants SET thing_id = ? WHERE feature_id = ?",
                (thing_id, feature_id),
            )
            conn.commit()
            return cur.rowcount > 0

    def list_linked_twins(self) -> list[dict[str, Any]]:
        linked: list[dict[str, Any]] = []
        with self._connect() as conn:
            self._ensure_sqlite_thing_id_column(conn, "existing_plants")
            self._ensure_sqlite_thing_id_column(conn, "candidate_sites")
            for r in conn.execute(
                "SELECT * FROM existing_plants WHERE thing_id IS NOT NULL ORDER BY COALESCE(design_capacity_mw, 0) DESC"
            ).fetchall():
                p = _normalize_plant_row(dict(r))
                linked.append(
                    {
                        "thing_id": p["thing_id"],
                        "kind": "existing_plant",
                        "catalog_id": p["feature_id"],
                        "name": p["name"],
                        "basin_code": p["basin_code"],
                        "power_mw": p.get("design_capacity_mw"),
                        "net_head_m": p.get("hydraulic_head_m"),
                        "longitude": p.get("longitude"),
                        "latitude": p.get("latitude"),
                    }
                )
            for r in conn.execute(
                "SELECT * FROM candidate_sites WHERE thing_id IS NOT NULL ORDER BY annual_energy_gwh DESC"
            ).fetchall():
                s = _normalize_site_row(dict(r))
                linked.append(
                    {
                        "thing_id": s["thing_id"],
                        "kind": "candidate_site",
                        "catalog_id": s["site_id"],
                        "name": f"Candidate {s['site_id']}",
                        "basin_code": s["basin_code"],
                        "power_mw": s.get("power_mw"),
                        "net_head_m": s.get("net_head_m"),
                        "longitude": (float(s["intake_lon"]) + float(s["powerhouse_lon"])) * 0.5,
                        "latitude": (float(s["intake_lat"]) + float(s["powerhouse_lat"])) * 0.5,
                    }
                )
        return linked


class PostgisHydroRepository:
    """PostGIS-backed repository for Docker Compose runtime."""

    backend_name = "postgis"

    def __init__(self, dsn: str) -> None:
        self.dsn = dsn

    def _connect(self) -> Any:
        import psycopg
        from psycopg.rows import dict_row

        return psycopg.connect(self.dsn, row_factory=dict_row)

    def _has_pg_table(self, cur: Any, table_name: str) -> bool:
        cur.execute("SELECT to_regclass(%s) IS NOT NULL AS exists", (f"public.{table_name}",))
        row = cur.fetchone()
        return bool(row and row["exists"])

    def _read_siting_context_metadata(self, cur: Any) -> dict[str, Any]:
        default_meta: dict[str, Any] = {
            "available": False,
            "extract_date": None,
            "license": OSM_LICENSE,
            "attribution": OSM_ATTRIBUTION,
            "counts": {
                "hv_lines": 0,
                "substations": 0,
                "hv_substations": 0,
                "protected_areas": 0,
            },
        }
        if not self._has_pg_table(cur, "ctx_metadata") or not self._has_pg_table(
            cur, "site_siting_context"
        ):
            return default_meta
        cur.execute("SELECT key, value FROM ctx_metadata")
        meta = {r["key"]: r["value"] for r in cur.fetchall()}
        cur.execute(
            """
            SELECT
                (SELECT COUNT(*) FROM ctx_grid_hv_lines) AS hv_lines,
                (SELECT COUNT(*) FROM ctx_grid_substations) AS substations,
                (SELECT COUNT(*) FROM ctx_grid_substations WHERE voltage_kv >= 110) AS hv_substations,
                (SELECT COUNT(*) FROM ctx_protected_areas) AS protected_areas,
                (SELECT COUNT(*) FROM site_siting_context) AS site_ctx_rows
            """
        )
        c = cur.fetchone()
        hv_lines = int(c["hv_lines"])
        substations = int(c["substations"])
        hv_substations = int(c["hv_substations"])
        protected_areas = int(c["protected_areas"])
        site_ctx_rows = int(c["site_ctx_rows"])
        available = bool(site_ctx_rows > 0 and (hv_lines > 0 or substations > 0 or protected_areas > 0))
        return {
            "available": available,
            "extract_date": meta.get("extract_date"),
            "license": meta.get("license") or OSM_LICENSE,
            "attribution": meta.get("attribution") or OSM_ATTRIBUTION,
            "counts": {
                "hv_lines": hv_lines,
                "substations": substations,
                "hv_substations": hv_substations,
                "protected_areas": protected_areas,
            },
        }

    def get_siting_context_metadata(self) -> dict[str, Any]:
        with self._connect() as conn, conn.cursor() as cur:
            return self._read_siting_context_metadata(cur)

    def get_summary(self) -> dict[str, Any]:
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute("SELECT key, value FROM catalog_metadata")
            metadata = {r["key"]: r["value"] for r in cur.fetchall()}

            cur.execute(
                "SELECT COUNT(*) AS segs, COUNT(DISTINCT backbone_id) AS bbs FROM river_segments"
            )
            seg_row = cur.fetchone()
            cur.execute("SELECT COUNT(*) AS cnt FROM existing_plants")
            plant_count = int(cur.fetchone()["cnt"])

            cur.execute("SELECT * FROM profile_summaries ORDER BY profile")
            profiles = [dict(r) for r in cur.fetchall()]

            cur.execute(
                """
                SELECT basin_code, COUNT(*) AS cnt
                FROM candidate_sites
                WHERE profile = 'max_sustainable_energy'
                GROUP BY basin_code
                """
            )
            basin_counts = {r["basin_code"]: int(r["cnt"]) for r in cur.fetchall()}
            ctx_meta = self._read_siting_context_metadata(cur)

        basins = [
            {
                "code": code,
                "label_en": BASIN_LABELS[code]["en"],
                "label_kz": BASIN_LABELS[code]["kz"],
                "candidate_site_count": basin_counts.get(code, 0),
            }
            for code in BASIN_CODES
        ]
        return {
            "backend": self.backend_name,
            "metadata": metadata,
            "counts": {
                "river_segments": int(seg_row["segs"]),
                "river_backbones": int(seg_row["bbs"]),
                "existing_plants": plant_count,
            },
            "profiles": profiles,
            "basins": basins,
            "siting_context": ctx_meta,
        }

    def _build_pg_site_query(
        self,
        filters: SiteFilters,
        *,
        has_ctx_table: bool,
        ctx_available: bool,
    ) -> tuple[str, list[Any], str, str, str]:
        clauses = ["cs.profile = %s"]
        params: list[Any] = [filters.profile]
        if filters.basin:
            clauses.append("cs.basin_code = %s")
            params.append(filters.basin)
        if filters.min_power_mw is not None:
            clauses.append("cs.power_mw >= %s")
            params.append(filters.min_power_mw)
        if filters.min_head_m is not None:
            clauses.append("cs.net_head_m >= %s")
            params.append(filters.min_head_m)
        if filters.max_head_m is not None:
            clauses.append("cs.net_head_m <= %s")
            params.append(filters.max_head_m)
        if filters.max_lcoe is not None:
            clauses.append("cs.lcoe_usd_mwh <= %s")
            params.append(filters.max_lcoe)
        if filters.risk_class:
            clauses.append("cs.risk_class = %s")
            params.append(filters.risk_class)
        if filters.strict_only:
            clauses.append("cs.strict_boku_eligible = 1")
        if filters.swot_visibility == "observed":
            clauses.append("COALESCE(ssa.blind_zone, 1) = 0")
        elif filters.swot_visibility == "blind_zone":
            clauses.append("COALESCE(ssa.blind_zone, 1) = 1")
        if ctx_available and has_ctx_table:
            if filters.max_grid_km is not None:
                clauses.append("ssc.dist_hv_line_km IS NOT NULL AND ssc.dist_hv_line_km <= %s")
                params.append(filters.max_grid_km)
            if filters.protected_filter == "exclude_overlap":
                clauses.append("COALESCE(ssc.protected_status, 'no_mapped_area') <> 'overlap'")
            elif filters.protected_filter == "no_mapped_5km":
                clauses.append("COALESCE(ssc.protected_status, 'no_mapped_area') = 'no_mapped_area'")
        if filters.backbone_id is not None:
            clauses.append("cs.backbone_id = %s")
            params.append(filters.backbone_id)

        where_sql = " AND ".join(clauses)
        ctx_cols = (
            ", ssc.dist_hv_line_km, ssc.nearest_hv_voltage_kv, "
            "ssc.dist_substation_km, ssc.nearest_substation_name, ssc.nearest_substation_voltage_kv, "
            "ssc.protected_status, ssc.dist_protected_km, ssc.nearest_protected_name"
            if has_ctx_table
            else ""
        )
        cols = (
            "cs.site_id, cs.profile, cs.backbone_id, cs.basin_code, cs.subchain_index, cs.cascade_order, "
            "cs.start_seq, cs.end_seq, cs.segment_count, cs.intake_lon, cs.intake_lat, cs.powerhouse_lon, "
            "cs.powerhouse_lat, cs.elevation_intake_m, cs.elevation_powerhouse_m, cs.conveyance_length_m, "
            "cs.gross_head_m, cs.friction_loss_m, cs.net_head_m, cs.q_design_m3s, cs.eco_flow_m3s, "
            "cs.q_turbine_m3s, cs.q_avg_m3s, cs.q_min_m3s, cs.q_max_m3s, cs.svi, cs.power_mw, cs.capacity_factor, "
            "cs.annual_energy_gwh, cs.turbine_class, cs.feasibility_risk_score, cs.risk_class, "
            "cs.max_landslide_class, cs.max_pga_class, cs.max_ecological_class, cs.dist2road_km, "
            "cs.dist2population_km, cs.strict_boku_eligible, cs.capex_usd, cs.capex_per_kw, cs.opex_usd_yr, "
            "cs.wacc, cs.lifetime_yr, cs.lcoe_usd_mwh, cs.tariff_usd_mwh, cs.simple_payback_yr, "
            "cs.is_prefeasibility_estimate, cs.economics_basis, cs.thing_id, "
            "COALESCE(ssa.blind_zone, 1) AS swot_blind_zone"
            f"{ctx_cols}"
        )
        join_sql = (
            "LEFT JOIN swot_site_audit ssa "
            "ON ssa.entity_kind = 'candidate_site' AND ssa.entity_id = cs.site_id"
            + (
                " LEFT JOIN site_siting_context ssc ON ssc.site_id = cs.site_id"
                if has_ctx_table
                else ""
            )
        )
        order_sql = (
            _postgis_order_by_sql(filters.sort_by)
            if has_ctx_table
            else _postgis_order_by_sql("energy_desc" if filters.sort_by == "grid_asc" else filters.sort_by)
        )
        return where_sql, params, cols, join_sql, order_sql

    def list_candidate_sites(self, filters: SiteFilters) -> dict[str, Any]:
        with self._connect() as conn, conn.cursor() as cur:
            ctx_meta = self._read_siting_context_metadata(cur)
            has_ctx_table = self._has_pg_table(cur, "site_siting_context")
            where_sql, params, cols, join_sql, order_sql = self._build_pg_site_query(
                filters,
                has_ctx_table=has_ctx_table,
                ctx_available=bool(ctx_meta["available"]),
            )
            cur.execute(
                f"""
                SELECT COUNT(*) AS cnt,
                       COALESCE(SUM(cs.power_mw), 0) AS total_mw,
                       COALESCE(SUM(cs.annual_energy_gwh), 0) AS total_gwh
                FROM candidate_sites cs
                {join_sql}
                WHERE {where_sql}
                """,
                params,
            )
            agg = cur.fetchone()
            cur.execute(
                f"""
                SELECT {cols}
                FROM candidate_sites cs
                {join_sql}
                WHERE {where_sql}
                ORDER BY {order_sql}
                LIMIT %s OFFSET %s
                """,
                [*params, filters.limit, filters.offset],
            )
            sites = [_normalize_site_row(r) for r in cur.fetchall()]

        return {
            "profile": filters.profile,
            "sort_by": filters.sort_by,
            "siting_context_available": bool(ctx_meta["available"]),
            "total_matching": int(agg["cnt"]),
            "total_power_mw": round(float(agg["total_mw"]), 3),
            "total_annual_energy_gwh": round(float(agg["total_gwh"]), 3),
            "limit": filters.limit,
            "offset": filters.offset,
            "sites": sites,
        }

    def export_candidate_sites(self, filters: SiteFilters) -> dict[str, Any]:
        with self._connect() as conn, conn.cursor() as cur:
            ctx_meta = self._read_siting_context_metadata(cur)
            has_ctx_table = self._has_pg_table(cur, "site_siting_context")
            where_sql, params, cols, join_sql, order_sql = self._build_pg_site_query(
                filters,
                has_ctx_table=has_ctx_table,
                ctx_available=bool(ctx_meta["available"]),
            )
            cur.execute(
                f"""
                SELECT {cols}
                FROM candidate_sites cs
                {join_sql}
                WHERE {where_sql}
                ORDER BY {order_sql}
                """,
                params,
            )
            sites = [_normalize_site_row(r) for r in cur.fetchall()]

        total_power = sum(float(s["power_mw"]) for s in sites)
        total_energy = sum(float(s["annual_energy_gwh"]) for s in sites)
        return {
            "profile": filters.profile,
            "sort_by": filters.sort_by,
            "siting_context": ctx_meta,
            "total_matching": len(sites),
            "total_power_mw": round(total_power, 3),
            "total_annual_energy_gwh": round(total_energy, 3),
            "sites": sites,
        }

    def get_site_passport(self, site_id: str) -> dict[str, Any] | None:
        with self._connect() as conn, conn.cursor() as cur:
            ctx_meta = self._read_siting_context_metadata(cur)
            has_ctx_table = self._has_pg_table(cur, "site_siting_context")
            ctx_cols = (
                ", ssc.dist_hv_line_km, ssc.nearest_hv_voltage_kv, "
                "ssc.dist_substation_km, ssc.nearest_substation_name, ssc.nearest_substation_voltage_kv, "
                "ssc.protected_status, ssc.dist_protected_km, ssc.nearest_protected_name"
                if has_ctx_table
                else ""
            )
            ctx_join = (
                "LEFT JOIN site_siting_context ssc ON ssc.site_id = cs.site_id"
                if has_ctx_table
                else ""
            )
            cur.execute(
                f"""
                SELECT cs.site_id, cs.profile, cs.backbone_id, cs.basin_code, cs.subchain_index, cs.cascade_order,
                       cs.start_seq, cs.end_seq, cs.segment_count, cs.intake_lon, cs.intake_lat, cs.powerhouse_lon,
                       cs.powerhouse_lat, cs.elevation_intake_m, cs.elevation_powerhouse_m, cs.conveyance_length_m,
                       cs.gross_head_m, cs.friction_loss_m, cs.net_head_m, cs.q_design_m3s, cs.eco_flow_m3s,
                       cs.q_turbine_m3s, cs.q_avg_m3s, cs.q_min_m3s, cs.q_max_m3s, cs.svi, cs.power_mw, cs.capacity_factor,
                       cs.annual_energy_gwh, cs.turbine_class, cs.feasibility_risk_score, cs.risk_class,
                       cs.max_landslide_class, cs.max_pga_class, cs.max_ecological_class, cs.dist2road_km,
                       cs.dist2population_km, cs.strict_boku_eligible, cs.capex_usd, cs.capex_per_kw, cs.opex_usd_yr,
                       cs.wacc, cs.lifetime_yr, cs.lcoe_usd_mwh, cs.tariff_usd_mwh, cs.simple_payback_yr,
                       cs.is_prefeasibility_estimate, cs.economics_basis, cs.thing_id
                       {ctx_cols}
                FROM candidate_sites cs
                {ctx_join}
                WHERE cs.site_id = %s
                """,
                (site_id,),
            )
            row = cur.fetchone()
            if row is None:
                return None
            site = _normalize_site_row(row)
            cur.execute(
                "SELECT segment_id FROM candidate_site_segments WHERE site_id = %s ORDER BY backbone_seq",
                (site_id,),
            )
            seg_ids = [int(r["segment_id"]) for r in cur.fetchall()]
            cur.execute(
                "SELECT COUNT(*) AS cnt, COALESCE(MAX(glacier_presence), 0) AS gp FROM river_segments WHERE backbone_id = %s",
                (site["backbone_id"],),
            )
            bb_row = cur.fetchone()
            bb_count = int(bb_row["cnt"])
            glacier_presence = int(bb_row["gp"] or 0)
            swot_info = self._lookup_entity_swot(cur, "candidate_site", site_id)
        return {
            "kind": "candidate_site",
            **site,
            "glacier_presence": glacier_presence,
            "segment_ids": seg_ids,
            "backbone_segment_count": bb_count,
            "swot": swot_info,
            "siting_context": _build_site_siting_context(site, ctx_meta),
            "twin": {"thing_id": site["thing_id"], "promoted": site["thing_id"] is not None},
        }

    def list_existing_plants(
        self,
        basin: str | None = None,
        status: int | None = None,
        search: str | None = None,
    ) -> dict[str, Any]:
        clauses: list[str] = []
        params: list[Any] = []
        if basin:
            clauses.append("basin_code = %s")
            params.append(basin)
        if status is not None:
            clauses.append("operational_status = %s")
            params.append(status)
        if search:
            clauses.append("(LOWER(name) LIKE %s OR LOWER(COALESCE(river_name, '')) LIKE %s)")
            like = f"%{search.strip().lower()}%"
            params.extend([like, like])
        where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute(
                f"""
                SELECT feature_id, name, alt_name, river_name, basin_name, basin_code,
                       reservoir_name, cascade_name, country_1, country_2, operational_status,
                       operator, latitude, longitude, location_quality, year_of_commissioning,
                       design_capacity_mw, planned_increase_mw, annual_generation_gwh,
                       dam_height_m, hydraulic_head_m, reservoir_capacity_mcm,
                       classification_capacity, classification_storage, classification_powerhouse,
                       classification_head, classification_purpose, online_link, additional_info,
                       thing_id
                FROM existing_plants
                {where_sql}
                ORDER BY COALESCE(design_capacity_mw, 0) DESC, name ASC
                """,
                params,
            )
            plants = [_normalize_plant_row(r) for r in cur.fetchall()]
        return {"total": len(plants), "plants": plants}

    def get_plant_passport(self, feature_id: str) -> dict[str, Any] | None:
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute(
                """
                SELECT feature_id, name, alt_name, river_name, basin_name, basin_code,
                       reservoir_name, cascade_name, country_1, country_2, operational_status,
                       operator, latitude, longitude, location_quality, year_of_commissioning,
                       design_capacity_mw, planned_increase_mw, annual_generation_gwh,
                       dam_height_m, hydraulic_head_m, reservoir_capacity_mcm,
                       classification_capacity, classification_storage, classification_powerhouse,
                       classification_head, classification_purpose, online_link, additional_info,
                       thing_id
                FROM existing_plants
                WHERE feature_id = %s
                """,
                (feature_id,),
            )
            row = cur.fetchone()
            if row is None:
                return None
            plant = _normalize_plant_row(row)
            cur.execute(
                "SELECT * FROM validation_residuals WHERE feature_id = %s",
                (feature_id,),
            )
            val_row = cur.fetchone()
            validation_data = None
            if val_row is not None:
                validation_data = dict(val_row)
                validation_data["matched"] = bool(validation_data["matched"])
            swot_info = self._lookup_entity_swot(cur, "existing_plant", feature_id)
        return {
            "kind": "existing_plant",
            **plant,
            "osm_url": build_osm_url(plant.get("longitude"), plant.get("latitude"), zoom=13),
            "validation": validation_data,
            "swot": swot_info,
            "twin": {"thing_id": plant["thing_id"], "promoted": plant["thing_id"] is not None},
        }

    def list_backbones(
        self,
        profile: str = "max_sustainable_energy",
        basin: str | None = None,
        limit: int = 30,
    ) -> list[dict[str, Any]]:
        clauses = ["cs.profile = %s"]
        params: list[Any] = [profile]
        if basin:
            clauses.append("cs.basin_code = %s")
            params.append(basin)
        where_sql = " AND ".join(clauses)
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute(
                f"""
                WITH top_bb AS (
                    SELECT cs.backbone_id,
                           MIN(cs.basin_code) AS basin_code,
                           COUNT(*) AS site_count,
                           SUM(cs.power_mw) AS total_power_mw,
                           SUM(cs.annual_energy_gwh) AS total_annual_energy_gwh,
                           AVG(cs.intake_lon) AS center_lon,
                           AVG(cs.intake_lat) AS center_lat
                    FROM candidate_sites cs
                    WHERE {where_sql}
                    GROUP BY cs.backbone_id
                    ORDER BY total_annual_energy_gwh DESC
                    LIMIT %s
                )
                SELECT t.*,
                       COUNT(rs.segment_id) AS segment_count,
                       ROUND((SUM(rs.segment_length_m) / 1000.0)::numeric, 2) AS total_length_km,
                       ROUND(MAX(rs.elevation_up_m)::numeric, 1) AS max_elevation_m,
                       ROUND(MIN(rs.elevation_down_m)::numeric, 1) AS min_elevation_m
                FROM top_bb t
                JOIN river_segments rs ON rs.backbone_id = t.backbone_id
                GROUP BY t.backbone_id, t.basin_code, t.site_count,
                         t.total_power_mw, t.total_annual_energy_gwh,
                         t.center_lon, t.center_lat
                ORDER BY t.total_annual_energy_gwh DESC
                """,
                [*params, limit],
            )
            return [
                {
                    "backbone_id": int(r["backbone_id"]),
                    "basin_code": r["basin_code"],
                    "site_count": int(r["site_count"]),
                    "segment_count": int(r["segment_count"]),
                    "total_length_km": float(r["total_length_km"] or 0.0),
                    "total_power_mw": round(float(r["total_power_mw"]), 3),
                    "total_annual_energy_gwh": round(float(r["total_annual_energy_gwh"]), 3),
                    "max_elevation_m": float(r["max_elevation_m"] or 0.0),
                    "min_elevation_m": float(r["min_elevation_m"] or 0.0),
                    "center_lon": float(r["center_lon"]),
                    "center_lat": float(r["center_lat"]),
                }
                for r in cur.fetchall()
            ]

    def get_river_backbone_profile(
        self,
        backbone_id: int,
        profile: str = "max_sustainable_energy",
    ) -> dict[str, Any] | None:
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute(
                """
                SELECT segment_id, backbone_seq, segment_length_m, elevation_up_m,
                       elevation_down_m, head_segment_m, q_avg_m3s, q_design_m3s,
                       eco_flow_m3s, mid_lon, mid_lat, basin_code,
                       lake_presence, glacier_presence, hp_zone, ecological_sensitivity_class
                FROM river_segments
                WHERE backbone_id = %s
                ORDER BY backbone_seq ASC
                """,
                (backbone_id,),
            )
            seg_rows = [dict(r) for r in cur.fetchall()]
            if not seg_rows:
                return None
            cur.execute(
                """
                SELECT site_id, cascade_order, start_seq, end_seq,
                       elevation_intake_m, elevation_powerhouse_m,
                       gross_head_m, net_head_m, power_mw, annual_energy_gwh,
                       lcoe_usd_mwh, turbine_class, risk_class, strict_boku_eligible,
                       intake_lon, intake_lat, powerhouse_lon, powerhouse_lat
                FROM candidate_sites
                WHERE backbone_id = %s AND profile = %s
                ORDER BY cascade_order ASC
                """,
                (backbone_id, profile),
            )
            site_rows = [dict(r) for r in cur.fetchall()]
            cur.execute(
                """
                SELECT site_id, segment_id
                FROM candidate_site_segments
                WHERE backbone_id = %s AND profile = %s
                ORDER BY backbone_seq ASC
                """,
                (backbone_id, profile),
            )
            seg_map: dict[str, list[int]] = {}
            for r in cur.fetchall():
                seg_map.setdefault(r["site_id"], []).append(int(r["segment_id"]))
        return _assemble_backbone_profile(backbone_id, profile, seg_rows, site_rows, seg_map)

    def get_geojson_layer(self, layer: str, filters: SiteFilters) -> dict[str, Any]:
        # PostGIS mode primarily serves MVT via Martin; GeoJSON fallback mirrors SQLite shape.
        if layer in ("ctx_grid_hv_lines", "ctx_grid_substations", "ctx_protected_areas"):
            features = []
            with self._connect() as conn, conn.cursor() as cur:
                if not self._has_pg_table(cur, layer):
                    return {"type": "FeatureCollection", "features": []}
                if layer == "ctx_grid_hv_lines":
                    cur.execute(
                        "SELECT osm_id, voltage_kv, name, operator, ST_AsGeoJSON(geom) AS geojson "
                        "FROM ctx_grid_hv_lines ORDER BY voltage_kv DESC, osm_id ASC"
                    )
                    for r in cur.fetchall():
                        features.append(
                            {
                                "type": "Feature",
                                "geometry": json.loads(r["geojson"]),
                                "properties": {
                                    "osm_id": r["osm_id"],
                                    "voltage_kv": r["voltage_kv"],
                                    "name": r["name"],
                                    "operator": r["operator"],
                                },
                            }
                        )
                elif layer == "ctx_grid_substations":
                    cur.execute(
                        "SELECT osm_id, voltage_kv, name, operator, ST_AsGeoJSON(geom) AS geojson "
                        "FROM ctx_grid_substations ORDER BY COALESCE(voltage_kv, 0) DESC, osm_id ASC"
                    )
                    for r in cur.fetchall():
                        features.append(
                            {
                                "type": "Feature",
                                "geometry": json.loads(r["geojson"]),
                                "properties": {
                                    "osm_id": r["osm_id"],
                                    "voltage_kv": r["voltage_kv"],
                                    "name": r["name"],
                                    "operator": r["operator"],
                                },
                            }
                        )
                else:
                    cur.execute(
                        "SELECT osm_id, name, name_ru, name_kk, iucn_cat, protect_class, "
                        "ST_AsGeoJSON(geom) AS geojson "
                        "FROM ctx_protected_areas ORDER BY osm_id ASC"
                    )
                    for r in cur.fetchall():
                        features.append(
                            {
                                "type": "Feature",
                                "geometry": json.loads(r["geojson"]),
                                "properties": {
                                    "osm_id": r["osm_id"],
                                    "name": r["name"],
                                    "name_ru": r["name_ru"],
                                    "name_kk": r["name_kk"],
                                    "iucn_cat": r["iucn_cat"],
                                    "protect_class": r["protect_class"],
                                },
                            }
                        )
            return {"type": "FeatureCollection", "features": features}
        if layer == "swot_reaches":
            features = []
            for r in self.list_swot_reaches()["reaches"]:
                coords = _parse_wkt_linestring_coords(r.get("geom_wkt") or "")
                if len(coords) >= 2:
                    features.append(
                        {
                            "type": "Feature",
                            "geometry": {"type": "LineString", "coordinates": coords},
                            "properties": {
                                "reach_id": r["reach_id"],
                                "river_name": r["river_name"],
                                "station_label": r["station_label"],
                                "basin_code": r["basin_code"],
                                "pass_count": r["pass_count"],
                                "valid_pass_count": r["valid_pass_count"],
                                "mean_wse_m": r["mean_wse_m"],
                                "mean_width_m": r["mean_width_m"],
                                "mean_slope": r["mean_slope"],
                                "data_source": r["data_source"],
                            },
                        }
                    )
            return {"type": "FeatureCollection", "features": features}
        if layer == "swot_blind_zones":
            features = []
            for z in self.list_swot_reaches()["blind_zones"]:
                wkt = z.get("geom_wkt") or ""
                if wkt.startswith("POLYGON(("):
                    features.append(
                        {
                            "type": "Feature",
                            "geometry": {
                                "type": "Polygon",
                                "coordinates": _parse_wkt_polygon_coords(wkt),
                            },
                            "properties": {
                                "zone_id": z["zone_id"],
                                "name_en": z["name_en"],
                                "name_kz": z["name_kz"],
                                "basin_code": z["basin_code"],
                                "reason": z["reason"],
                                "segment_count": z["segment_count"],
                                "candidate_site_count": z["candidate_site_count"],
                            },
                        }
                    )
            return {"type": "FeatureCollection", "features": features}
        if layer == "existing_plants":
            plants = self.list_existing_plants(basin=filters.basin)["plants"]
            return {
                "type": "FeatureCollection",
                "features": [
                    {
                        "type": "Feature",
                        "geometry": {
                            "type": "Point",
                            "coordinates": [float(p["longitude"]), float(p["latitude"])],
                        },
                        "properties": {
                            "feature_id": p["feature_id"],
                            "name": p["name"],
                            "basin_code": p["basin_code"],
                            "design_capacity_mw": p["design_capacity_mw"],
                            "annual_generation_gwh": p["annual_generation_gwh"],
                            "hydraulic_head_m": p["hydraulic_head_m"],
                            "operational_status": p["operational_status"],
                        },
                    }
                    for p in plants
                    if p["longitude"] is not None and p["latitude"] is not None
                ],
            }
        if layer == "national_beacons":
            all_sites = self.export_candidate_sites(filters)["sites"]
            return {
                "type": "FeatureCollection",
                "features": _build_national_beacon_features(all_sites),
            }
        if layer == "river_segments":
            with self._connect() as conn, conn.cursor() as cur:
                if filters.backbone_id is not None:
                    cur.execute(
                        """
                        SELECT segment_id, backbone_id, q_avg_m3s, stream_order, head_segment_m,
                               is_excluded, ST_AsGeoJSON(geom) AS geojson
                        FROM river_segments
                        WHERE backbone_id = %s
                        ORDER BY backbone_seq ASC
                        """,
                        (filters.backbone_id,),
                    )
                else:
                    cur.execute(
                        """
                        SELECT segment_id, backbone_id, q_avg_m3s, stream_order, head_segment_m,
                               is_excluded, ST_AsGeoJSON(ST_Simplify(geom, 0.015)) AS geojson
                        FROM river_segments
                        WHERE stream_order >= 5 OR q_avg_m3s >= 10.0
                        ORDER BY stream_order DESC, q_avg_m3s DESC
                        LIMIT %s
                        """,
                        (min(filters.limit, 4000),),
                    )
                return {
                    "type": "FeatureCollection",
                    "features": [
                        {
                            "type": "Feature",
                            "geometry": json.loads(r["geojson"]),
                            "properties": {
                                "segment_id": int(r["segment_id"]),
                                "backbone_id": int(r["backbone_id"]),
                                "q_avg_m3s": float(r["q_avg_m3s"]),
                                "stream_order": int(r["stream_order"]),
                                "head_segment_m": float(r["head_segment_m"]),
                                "is_excluded": bool(r["is_excluded"]),
                            },
                        }
                        for r in cur.fetchall()
                        if r.get("geojson")
                    ],
                }
        sites = self.list_candidate_sites(filters)["sites"]
        features = []
        for s in sites:
            geom = (
                {
                    "type": "Polygon",
                    "coordinates": _parse_wkt_polygon_coords(
                        build_head_curtain_polygon_wkt(
                            s["intake_lon"],
                            s["intake_lat"],
                            s["powerhouse_lon"],
                            s["powerhouse_lat"],
                            s["power_mw"],
                        )
                    ),
                }
                if layer == "candidate_site_curtains"
                else {
                    "type": "LineString",
                    "coordinates": [
                        [float(s["intake_lon"]), float(s["intake_lat"])],
                        [float(s["powerhouse_lon"]), float(s["powerhouse_lat"])],
                    ],
                }
            )
            features.append(
                {
                    "type": "Feature",
                    "geometry": geom,
                    "properties": {
                        "site_id": s["site_id"],
                        "profile": s["profile"],
                        "backbone_id": s["backbone_id"],
                        "basin_code": s["basin_code"],
                        "gross_head_m": s["gross_head_m"],
                        "net_head_m": s["net_head_m"],
                        "power_mw": s["power_mw"],
                        "annual_energy_gwh": s["annual_energy_gwh"],
                        "lcoe_usd_mwh": s["lcoe_usd_mwh"],
                        "risk_class": s["risk_class"],
                        "turbine_class": s["turbine_class"],
                        "strict_boku_eligible": 1 if s["strict_boku_eligible"] else 0,
                        "swot_blind_zone": 1 if s.get("swot_blind_zone", True) else 0,
                        "dist_hv_line_km": s.get("dist_hv_line_km"),
                        "nearest_hv_voltage_kv": s.get("nearest_hv_voltage_kv"),
                        "protected_status": s.get("protected_status"),
                    },
                }
            )
        return {"type": "FeatureCollection", "features": features}

    def _lookup_entity_swot(
        self, cur: Any, entity_kind: str, entity_id: str
    ) -> dict[str, Any]:
        cur.execute(
            "SELECT * FROM swot_site_audit WHERE entity_kind = %s AND entity_id = %s",
            (entity_kind, entity_id),
        )
        row = cur.fetchone()
        if row is None:
            return {
                "blind_zone": True,
                "blind_zone_reason": "no_sword_reach_coverage",
                "reach_id": None,
                "distance_km": None,
                "reach": None,
                "observations": [],
            }
        blind_zone = bool(row["blind_zone"])
        reach_id = row["reach_id"]
        reach = None
        observations: list[dict[str, Any]] = []
        if not blind_zone and reach_id:
            cur.execute(
                """
                SELECT reach_id, river_name, station_label, basin_code, center_lon, center_lat,
                       pass_count, valid_pass_count, first_obs_utc, last_obs_utc,
                       mean_wse_m, min_wse_m, max_wse_m, mean_width_m, mean_slope, data_source,
                       ST_AsText(geom) AS geom_wkt
                FROM swot_reaches WHERE reach_id = %s
                """,
                (reach_id,),
            )
            r_row = cur.fetchone()
            if r_row is not None:
                reach = dict(r_row)
                cur.execute(
                    "SELECT reach_id, time_str, wse_m, width_m, slope FROM swot_observations "
                    "WHERE reach_id = %s ORDER BY time_str ASC",
                    (reach_id,),
                )
                observations = [dict(o) for o in cur.fetchall()]
        return {
            "blind_zone": blind_zone,
            "blind_zone_reason": row["blind_zone_reason"],
            "reach_id": reach_id,
            "distance_km": row["distance_km"],
            "reach": reach,
            "observations": observations,
        }

    def get_validation_report(self) -> dict[str, Any]:
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute("SELECT * FROM validation_summary")
            summary_rows = [dict(r) for r in cur.fetchall()]
            cur.execute(
                "SELECT * FROM validation_residuals ORDER BY COALESCE(actual_capacity_mw, 0) DESC, name ASC"
            )
            residual_rows = [dict(r) for r in cur.fetchall()]
        return _assemble_validation_report(summary_rows, residual_rows)

    def list_swot_reaches(self) -> dict[str, Any]:
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute(
                """
                SELECT reach_id, river_name, station_label, basin_code, center_lon, center_lat,
                       pass_count, valid_pass_count, first_obs_utc, last_obs_utc,
                       mean_wse_m, min_wse_m, max_wse_m, mean_width_m, mean_slope, data_source,
                       ST_AsText(geom) AS geom_wkt
                FROM swot_reaches ORDER BY basin_code, river_name, reach_id
                """
            )
            reaches = [dict(r) for r in cur.fetchall()]
            cur.execute(
                """
                SELECT zone_id, name_en, name_kz, basin_code, reason,
                       segment_count, candidate_site_count, ST_AsText(geom) AS geom_wkt
                FROM swot_blind_zones ORDER BY zone_id
                """
            )
            blind_zones = [dict(z) for z in cur.fetchall()]
            cur.execute(
                "SELECT entity_kind, blind_zone, COUNT(*) AS cnt "
                "FROM swot_site_audit GROUP BY entity_kind, blind_zone"
            )
            site_obs = site_bz = plant_obs = plant_bz = 0
            for r in cur.fetchall():
                if r["entity_kind"] == "candidate_site":
                    if r["blind_zone"]:
                        site_bz = int(r["cnt"])
                    else:
                        site_obs = int(r["cnt"])
                elif r["entity_kind"] == "existing_plant":
                    if r["blind_zone"]:
                        plant_bz = int(r["cnt"])
                    else:
                        plant_obs = int(r["cnt"])
        return {
            "summary": {
                "observed_reach_count": len(reaches),
                "blind_zone_polygon_count": len(blind_zones),
                "candidate_sites_observed": site_obs,
                "candidate_sites_blind_zone": site_bz,
                "existing_plants_observed": plant_obs,
                "existing_plants_blind_zone": plant_bz,
            },
            "reaches": reaches,
            "blind_zones": blind_zones,
        }

    def get_swot_reach(self, reach_id: str) -> dict[str, Any] | None:
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute(
                """
                SELECT reach_id, river_name, station_label, basin_code, center_lon, center_lat,
                       pass_count, valid_pass_count, first_obs_utc, last_obs_utc,
                       mean_wse_m, min_wse_m, max_wse_m, mean_width_m, mean_slope, data_source,
                       ST_AsText(geom) AS geom_wkt
                FROM swot_reaches WHERE reach_id = %s
                """,
                (reach_id,),
            )
            row = cur.fetchone()
            if row is None:
                return None
            cur.execute(
                "SELECT reach_id, time_str, wse_m, width_m, slope FROM swot_observations "
                "WHERE reach_id = %s ORDER BY time_str ASC",
                (reach_id,),
            )
            obs = [dict(o) for o in cur.fetchall()]
        return {"reach": dict(row), "observations": obs}

    def update_swot_reach_observations(
        self,
        reach_id: str,
        parsed: dict[str, Any],
        data_source: str,
    ) -> dict[str, Any] | None:
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute("SELECT 1 FROM swot_reaches WHERE reach_id = %s", (reach_id,))
            if cur.fetchone() is None:
                return None
            cur.execute(
                """
                UPDATE swot_reaches
                SET pass_count = %s, valid_pass_count = %s, first_obs_utc = %s,
                    last_obs_utc = %s, mean_wse_m = %s, min_wse_m = %s, max_wse_m = %s,
                    mean_width_m = %s, mean_slope = %s, data_source = %s
                WHERE reach_id = %s
                """,
                (
                    parsed["pass_count"],
                    parsed["valid_pass_count"],
                    parsed["first_obs_utc"],
                    parsed["last_obs_utc"],
                    parsed["mean_wse_m"],
                    parsed["min_wse_m"],
                    parsed["max_wse_m"],
                    parsed["mean_width_m"],
                    parsed["mean_slope"],
                    data_source,
                    reach_id,
                ),
            )
            if parsed.get("observations"):
                cur.execute("DELETE FROM swot_observations WHERE reach_id = %s", (reach_id,))
                cur.executemany(
                    "INSERT INTO swot_observations (reach_id, time_str, wse_m, width_m, slope) "
                    "VALUES (%s, %s, %s, %s, %s) ON CONFLICT (reach_id, time_str) DO UPDATE SET "
                    "wse_m = EXCLUDED.wse_m, width_m = EXCLUDED.width_m, slope = EXCLUDED.slope",
                    [
                        (o["reach_id"], o["time_str"], o["wse_m"], o["width_m"], o["slope"])
                        for o in parsed["observations"]
                    ],
                )
            conn.commit()
        return self.get_swot_reach(reach_id)
    def set_site_thing_id(self, site_id: str, thing_id: str) -> bool:
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute(
                "UPDATE candidate_sites SET thing_id = %s WHERE site_id = %s",
                (thing_id, site_id),
            )
            updated = cur.rowcount > 0
            conn.commit()
            return updated

    def set_plant_thing_id(self, feature_id: str, thing_id: str) -> bool:
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute(
                "UPDATE existing_plants SET thing_id = %s WHERE feature_id = %s",
                (thing_id, feature_id),
            )
            updated = cur.rowcount > 0
            conn.commit()
            return updated

    def list_linked_twins(self) -> list[dict[str, Any]]:
        linked: list[dict[str, Any]] = []
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute(
                """
                SELECT feature_id, name, basin_code, design_capacity_mw, hydraulic_head_m,
                       longitude, latitude, thing_id
                FROM existing_plants
                WHERE thing_id IS NOT NULL
                ORDER BY COALESCE(design_capacity_mw, 0) DESC
                """
            )
            for r in cur.fetchall():
                linked.append(
                    {
                        "thing_id": r["thing_id"],
                        "kind": "existing_plant",
                        "catalog_id": r["feature_id"],
                        "name": r["name"],
                        "basin_code": r["basin_code"],
                        "power_mw": r["design_capacity_mw"],
                        "net_head_m": r["hydraulic_head_m"],
                        "longitude": r["longitude"],
                        "latitude": r["latitude"],
                    }
                )
            cur.execute(
                """
                SELECT site_id, basin_code, power_mw, net_head_m,
                       intake_lon, intake_lat, powerhouse_lon, powerhouse_lat, thing_id
                FROM candidate_sites
                WHERE thing_id IS NOT NULL
                ORDER BY annual_energy_gwh DESC
                """
            )
            for r in cur.fetchall():
                linked.append(
                    {
                        "thing_id": r["thing_id"],
                        "kind": "candidate_site",
                        "catalog_id": r["site_id"],
                        "name": f"Candidate {r['site_id']}",
                        "basin_code": r["basin_code"],
                        "power_mw": r["power_mw"],
                        "net_head_m": r["net_head_m"],
                        "longitude": (float(r["intake_lon"]) + float(r["powerhouse_lon"])) * 0.5,
                        "latitude": (float(r["intake_lat"]) + float(r["powerhouse_lat"])) * 0.5,
                    }
                )
        return linked


def validate_profile(profile: str) -> str | None:
    if profile not in OPTIMIZATION_PROFILES:
        return f"Invalid profile '{profile}'. Expected one of: {', '.join(OPTIMIZATION_PROFILES)}"
    return None
