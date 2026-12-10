"""Shared business logic and HTTP route controller for OpenEgiz Hydro Portal."""

from __future__ import annotations

import csv
from dataclasses import dataclass
import io
import json
import urllib.parse
from typing import Any

from examples.hydro.pipeline.context_osm import OSM_ATTRIBUTION, OSM_LICENSE, build_osm_url
from examples.hydro.pipeline.economics import PREFEASIBILITY_BASIS
from examples.hydro.pipeline.swot import refresh_swot_reach_live
from examples.hydro.pipeline.hydrograph import (
    build_site_engineering_bundle,
    compute_whatif_prefeasibility,
    extract_engineering_params,
    get_hq_turbine_envelopes,
    validate_scenario,
)
from examples.hydro.portal.basins import BASIN_CODES
from examples.hydro.portal.repository import (
    VALID_PROTECTED_FILTERS,
    VALID_SORT_BY,
    HydroRepository,
    SiteFilters,
    validate_profile,
)
from examples.hydro.portal.twin_client import (
    HydroTwinController,
    build_default_twin_controller,
)

VALID_RISK_CLASSES = ("low", "medium", "high")
VALID_SWOT_VISIBILITY = ("all", "observed", "blind_zone")
VALID_GEOJSON_LAYERS = (
    "river_segments",
    "candidate_sites",
    "candidate_site_curtains",
    "national_beacons",
    "existing_plants",
    "swot_reaches",
    "swot_blind_zones",
    "ctx_grid_hv_lines",
    "ctx_grid_substations",
    "ctx_protected_areas",
)

EXPORT_DISCLAIMER = (
    "Pre-feasibility screening estimates only (not a bankable engineering or financial study). "
    "OpenStreetMap grid and protected-area (ООПТ) coverage is community-mapped and incomplete; "
    "official KEGOC interconnection and state cadastre verification are required."
)

EXPORT_CSV_COLUMNS = (
    "site_id",
    "profile",
    "basin_code",
    "backbone_id",
    "cascade_order",
    "intake_lon",
    "intake_lat",
    "powerhouse_lon",
    "powerhouse_lat",
    "elevation_intake_m",
    "elevation_powerhouse_m",
    "conveyance_length_m",
    "gross_head_m",
    "net_head_m",
    "q_design_m3s",
    "eco_flow_m3s",
    "q_turbine_m3s",
    "q_avg_m3s",
    "power_mw",
    "capacity_factor",
    "annual_energy_gwh",
    "turbine_class",
    "feasibility_risk_score",
    "risk_class",
    "strict_boku_eligible",
    "swot_blind_zone",
    "dist2road_km",
    "dist2population_km",
    "capex_usd",
    "capex_per_kw",
    "opex_usd_yr",
    "lcoe_usd_mwh",
    "simple_payback_yr",
    "dist_hv_line_km",
    "nearest_hv_voltage_kv",
    "dist_substation_km",
    "nearest_substation_name",
    "nearest_substation_voltage_kv",
    "protected_status",
    "dist_protected_km",
    "nearest_protected_name",
    "economics_basis",
    "osm_url",
)


@dataclass(frozen=True)
class ApiResponse:
    status: int
    body: dict[str, Any]


@dataclass(frozen=True)
class RawApiResponse:
    status: int
    body_bytes: bytes
    content_type: str
    headers: dict[str, str]


def _parse_float(raw: str | None) -> float | None:
    if raw is None or raw == "":
        return None
    return float(raw)


def _parse_int(raw: str | None, default: int | None = None) -> int | None:
    if raw is None or raw == "":
        return default
    return int(raw)


def _parse_bool(raw: str | None) -> bool:
    if raw is None:
        return False
    return raw.strip().lower() in ("1", "true", "yes", "on")


def _first(query: dict[str, list[str]], key: str) -> str | None:
    vals = query.get(key)
    return vals[0] if vals else None


class HydroPortalService:
    """Framework-agnostic portal controller shared by FastAPI (Compose) and stdlib (offline/test)."""

    def __init__(
        self,
        repo: HydroRepository,
        martin_url: str | None = None,
        twin_controller: HydroTwinController | None = None,
    ) -> None:
        self.repo = repo
        self.martin_url = martin_url.rstrip("/") if martin_url else None
        self.twins = twin_controller or build_default_twin_controller(repo)

    @property
    def tiles_mode(self) -> str:
        return "martin" if self.martin_url else "geojson_fallback"

    def health(self) -> ApiResponse:
        return ApiResponse(
            200,
            {
                "status": "ok",
                "backend": self.repo.backend_name,
                "tiles_mode": self.tiles_mode,
            },
        )

    def summary(self) -> ApiResponse:
        data = self.repo.get_summary()
        data["tiles_mode"] = self.tiles_mode
        return ApiResponse(200, data)

    def parse_site_filters(self, query: dict[str, list[str]]) -> tuple[SiteFilters | None, str | None]:
        profile = _first(query, "profile") or "max_sustainable_energy"
        err = validate_profile(profile)
        if err:
            return None, err

        basin = _first(query, "basin") or None
        if basin and basin not in BASIN_CODES:
            return None, f"Invalid basin '{basin}'. Expected one of: {', '.join(BASIN_CODES)}"

        risk_class = _first(query, "risk_class") or None
        if risk_class and risk_class not in VALID_RISK_CLASSES:
            return None, f"Invalid risk_class '{risk_class}'. Expected one of: {', '.join(VALID_RISK_CLASSES)}"

        swot_visibility = _first(query, "swot_visibility") or None
        if swot_visibility == "all":
            swot_visibility = None
        if swot_visibility and swot_visibility not in ("observed", "blind_zone"):
            return (
                None,
                f"Invalid swot_visibility '{swot_visibility}'. Expected one of: {', '.join(VALID_SWOT_VISIBILITY)}",
            )

        protected_filter = (_first(query, "protected_filter") or "all").strip()
        if protected_filter not in VALID_PROTECTED_FILTERS:
            return (
                None,
                f"Invalid protected_filter '{protected_filter}'. Expected one of: {', '.join(VALID_PROTECTED_FILTERS)}",
            )

        sort_by = (_first(query, "sort_by") or "energy_desc").strip()
        if sort_by not in VALID_SORT_BY:
            return (
                None,
                f"Invalid sort_by '{sort_by}'. Expected one of: {', '.join(VALID_SORT_BY)}",
            )

        try:
            min_power_mw = _parse_float(_first(query, "min_power_mw"))
            min_head_m = _parse_float(_first(query, "min_head_m"))
            max_head_m = _parse_float(_first(query, "max_head_m"))
            max_lcoe = _parse_float(_first(query, "max_lcoe"))
            max_grid_km = _parse_float(_first(query, "max_grid_km"))
            backbone_id = _parse_int(_first(query, "backbone_id"))
            limit = min(2000, max(1, _parse_int(_first(query, "limit"), 200) or 200))
            offset = max(0, _parse_int(_first(query, "offset"), 0) or 0)
        except ValueError as exc:
            return None, f"Invalid numeric filter parameter: {exc}"

        if max_grid_km is not None and max_grid_km < 0.0:
            return None, "Invalid max_grid_km: must be non-negative"

        return (
            SiteFilters(
                profile=profile,
                basin=basin,
                min_power_mw=min_power_mw,
                min_head_m=min_head_m,
                max_head_m=max_head_m,
                max_lcoe=max_lcoe,
                risk_class=risk_class,
                strict_only=_parse_bool(_first(query, "strict_only")),
                swot_visibility=swot_visibility,
                max_grid_km=max_grid_km,
                protected_filter=protected_filter,
                sort_by=sort_by,
                backbone_id=backbone_id,
                limit=limit,
                offset=offset,
            ),
            None,
        )

    def _active_filters_dict(self, filters: SiteFilters) -> dict[str, Any]:
        return {
            "profile": filters.profile,
            "basin": filters.basin,
            "min_power_mw": filters.min_power_mw,
            "min_head_m": filters.min_head_m,
            "max_head_m": filters.max_head_m,
            "max_lcoe": filters.max_lcoe,
            "risk_class": filters.risk_class,
            "strict_only": filters.strict_only,
            "swot_visibility": filters.swot_visibility,
            "max_grid_km": filters.max_grid_km,
            "protected_filter": filters.protected_filter,
            "sort_by": filters.sort_by,
            "backbone_id": filters.backbone_id,
        }

    def export_csv(self, query: dict[str, list[str]]) -> RawApiResponse:
        filters, err = self.parse_site_filters(query)
        if err or filters is None:
            return RawApiResponse(
                400,
                json.dumps({"error": err or "Invalid filters"}).encode("utf-8"),
                "application/json; charset=utf-8",
                {"Cache-Control": "no-store"},
            )
        exported = self.repo.export_candidate_sites(filters)
        sites = exported["sites"]
        ctx_meta = exported["siting_context"]
        extract_date = ctx_meta.get("extract_date") or "unavailable"
        active_filters = {
            k: v for k, v in self._active_filters_dict(filters).items() if v not in (None, False, "", "all")
        }

        buf = io.StringIO()
        buf.write("# OpenEgiz Hydro — Pre-Feasibility Candidate Site Export\n")
        buf.write(
            f"# Profile: {filters.profile} | Sort: {filters.sort_by} | "
            f"Total Exported: {len(sites)} | Total MW: {exported['total_power_mw']} | "
            f"Total GWh/yr: {exported['total_annual_energy_gwh']}\n"
        )
        buf.write(f"# Filters: {json.dumps(active_filters, ensure_ascii=False)}\n")
        buf.write(f"# Economics Basis: {PREFEASIBILITY_BASIS}\n")
        buf.write(
            "# Licenses: Hydrologic catalog BOKU/Hydro4U (CC-BY-4.0) & HP:CA (CC-BY-4.0); "
            f"Siting context {OSM_ATTRIBUTION} ({OSM_LICENSE})\n"
        )
        buf.write(f"# OSM Extract Date: {extract_date}\n")
        buf.write(f"# Disclaimer: {EXPORT_DISCLAIMER}\n")

        writer = csv.DictWriter(buf, fieldnames=list(EXPORT_CSV_COLUMNS), extrasaction="ignore")
        writer.writeheader()
        for s in sites:
            mid_lon = (float(s["intake_lon"]) + float(s["powerhouse_lon"])) * 0.5
            mid_lat = (float(s["intake_lat"]) + float(s["powerhouse_lat"])) * 0.5
            row = dict(s)
            row["osm_url"] = build_osm_url(mid_lon, mid_lat, zoom=13) or ""
            row.setdefault("economics_basis", PREFEASIBILITY_BASIS)
            writer.writerow(row)

        return RawApiResponse(
            200,
            buf.getvalue().encode("utf-8"),
            "text/csv; charset=utf-8",
            {
                "Content-Disposition": 'attachment; filename="openegiz-hydro-sites.csv"',
                "Cache-Control": "no-store",
            },
        )

    def export_geojson(self, query: dict[str, list[str]]) -> RawApiResponse:
        filters, err = self.parse_site_filters(query)
        if err or filters is None:
            return RawApiResponse(
                400,
                json.dumps({"error": err or "Invalid filters"}).encode("utf-8"),
                "application/json; charset=utf-8",
                {"Cache-Control": "no-store"},
            )
        exported = self.repo.export_candidate_sites(filters)
        sites = exported["sites"]
        ctx_meta = exported["siting_context"]

        features: list[dict[str, Any]] = []
        for s in sites:
            mid_lon = (float(s["intake_lon"]) + float(s["powerhouse_lon"])) * 0.5
            mid_lat = (float(s["intake_lat"]) + float(s["powerhouse_lat"])) * 0.5
            props = {col: s.get(col) for col in EXPORT_CSV_COLUMNS if col != "osm_url"}
            props["osm_url"] = build_osm_url(mid_lon, mid_lat, zoom=13)
            props.setdefault("economics_basis", PREFEASIBILITY_BASIS)
            features.append(
                {
                    "type": "Feature",
                    "geometry": {
                        "type": "LineString",
                        "coordinates": [
                            [float(s["intake_lon"]), float(s["intake_lat"])],
                            [float(s["powerhouse_lon"]), float(s["powerhouse_lat"])],
                        ],
                    },
                    "properties": props,
                }
            )

        payload = {
            "type": "FeatureCollection",
            "metadata": {
                "profile": filters.profile,
                "sort_by": filters.sort_by,
                "filters": self._active_filters_dict(filters),
                "total_exported": len(features),
                "total_power_mw": exported["total_power_mw"],
                "total_annual_energy_gwh": exported["total_annual_energy_gwh"],
                "economics_basis": PREFEASIBILITY_BASIS,
                "siting_context_available": bool(ctx_meta.get("available")),
                "osm_extract_date": ctx_meta.get("extract_date"),
                "licenses": {
                    "hydro_catalog": "BOKU/Hydro4U (Zenodo 18258361, CC-BY-4.0) & HP:CA (Zenodo 13320645, CC-BY-4.0)",
                    "siting_context": f"OpenStreetMap ({OSM_LICENSE})",
                    "attribution": ctx_meta.get("attribution") or OSM_ATTRIBUTION,
                },
                "disclaimer": EXPORT_DISCLAIMER,
            },
            "features": features,
        }
        return RawApiResponse(
            200,
            json.dumps(payload, ensure_ascii=False).encode("utf-8"),
            "application/geo+json; charset=utf-8",
            {
                "Content-Disposition": 'attachment; filename="openegiz-hydro-sites.geojson"',
                "Cache-Control": "no-store",
            },
        )

    def list_sites(self, query: dict[str, list[str]]) -> ApiResponse:
        filters, err = self.parse_site_filters(query)
        if err or filters is None:
            return ApiResponse(400, {"error": err or "Invalid filters"})
        return ApiResponse(200, self.repo.list_candidate_sites(filters))

    def site_passport(self, site_id: str) -> ApiResponse:
        passport = self.repo.get_site_passport(site_id)
        if passport is None:
            return ApiResponse(404, {"error": f"Candidate site '{site_id}' not found"})
        passport["engineering"] = build_site_engineering_bundle(passport)
        return ApiResponse(200, passport)

    def list_plants(self, query: dict[str, list[str]]) -> ApiResponse:
        basin = _first(query, "basin") or None
        if basin and basin not in BASIN_CODES:
            return ApiResponse(400, {"error": f"Invalid basin '{basin}'"})
        try:
            status = _parse_int(_first(query, "status"))
        except ValueError:
            return ApiResponse(400, {"error": "Invalid status parameter"})
        search = _first(query, "search") or None
        return ApiResponse(200, self.repo.list_existing_plants(basin=basin, status=status, search=search))

    def plant_passport(self, feature_id: str) -> ApiResponse:
        passport = self.repo.get_plant_passport(feature_id)
        if passport is None:
            return ApiResponse(404, {"error": f"Existing plant '{feature_id}' not found"})
        passport["engineering"] = build_site_engineering_bundle(passport)
        return ApiResponse(200, passport)

    def list_backbones(self, query: dict[str, list[str]]) -> ApiResponse:
        profile = _first(query, "profile") or "max_sustainable_energy"
        err = validate_profile(profile)
        if err:
            return ApiResponse(400, {"error": err})
        basin = _first(query, "basin") or None
        if basin and basin not in BASIN_CODES:
            return ApiResponse(400, {"error": f"Invalid basin '{basin}'"})
        try:
            limit = min(100, max(1, _parse_int(_first(query, "limit"), 30) or 30))
        except ValueError:
            return ApiResponse(400, {"error": "Invalid limit parameter"})
        backbones = self.repo.list_backbones(profile=profile, basin=basin, limit=limit)
        return ApiResponse(200, {"profile": profile, "backbones": backbones})

    def backbone_profile(self, backbone_id: int, query: dict[str, list[str]]) -> ApiResponse:
        profile = _first(query, "profile") or "max_sustainable_energy"
        err = validate_profile(profile)
        if err:
            return ApiResponse(400, {"error": err})
        data = self.repo.get_river_backbone_profile(backbone_id=backbone_id, profile=profile)
        if data is None:
            return ApiResponse(404, {"error": f"River backbone {backbone_id} not found"})
        return ApiResponse(200, data)

    def geojson_layer(self, layer: str, query: dict[str, list[str]]) -> ApiResponse:
        if layer not in VALID_GEOJSON_LAYERS:
            return ApiResponse(
                404,
                {"error": f"Unknown layer '{layer}'. Expected one of: {', '.join(VALID_GEOJSON_LAYERS)}"},
            )
        filters, err = self.parse_site_filters(query)
        if err or filters is None:
            return ApiResponse(400, {"error": err or "Invalid filters"})
        return ApiResponse(200, self.repo.get_geojson_layer(layer, filters))

    def validation_report(self) -> ApiResponse:
        return ApiResponse(200, self.repo.get_validation_report())

    def list_swot_reaches(self) -> ApiResponse:
        return ApiResponse(200, self.repo.list_swot_reaches())

    def swot_reach_detail(self, reach_id: str) -> ApiResponse:
        detail = self.repo.get_swot_reach(reach_id)
        if detail is None:
            return ApiResponse(404, {"error": f"SWOT reach '{reach_id}' not found"})
        return ApiResponse(200, detail)

    def refresh_swot_reach(self, reach_id: str) -> ApiResponse:
        existing = self.repo.get_swot_reach(reach_id)
        if existing is None:
            return ApiResponse(404, {"error": f"SWOT reach '{reach_id}' not found"})
        live = refresh_swot_reach_live(reach_id)
        if live.get("ok") and live["data"]["valid_pass_count"] > 0:
            updated = self.repo.update_swot_reach_observations(
                reach_id,
                live["data"],
                data_source=live["data_source"],
            )
            detail = updated or existing
            return ApiResponse(
                200,
                {
                    "refreshed": True,
                    "status": live["status"],
                    "message": live["message"],
                    "refreshed_at_utc": live["refreshed_at_utc"],
                    **detail,
                },
            )
        return ApiResponse(
            200,
            {
                "refreshed": False,
                "status": live.get("status", "offline_unavailable"),
                "message": live.get(
                    "message",
                    "Live NASA SWOT Hydrocron refresh unavailable offline; serving cached data.",
                ),
                **existing,
            },
        )

    def engineering_hq_context(self, query: dict[str, list[str]]) -> ApiResponse:
        profile = _first(query, "profile") or "max_sustainable_energy"
        err = validate_profile(profile)
        if err:
            return ApiResponse(400, {"error": err})
        try:
            limit = min(500, max(10, _parse_int(_first(query, "limit"), 250) or 250))
        except ValueError:
            return ApiResponse(400, {"error": "Invalid limit parameter"})

        sites_resp = self.repo.list_candidate_sites(SiteFilters(profile=profile, limit=limit, offset=0))
        plants_resp = self.repo.list_existing_plants()

        candidate_points = [
            {
                "site_id": s["site_id"],
                "net_head_m": round(float(s["net_head_m"]), 2),
                "q_turbine_m3s": round(float(s["q_turbine_m3s"]), 3),
                "power_mw": round(float(s["power_mw"]), 2),
                "turbine_class": s["turbine_class"],
                "basin_code": s["basin_code"],
            }
            for s in sites_resp["sites"]
            if s.get("net_head_m") and s.get("q_turbine_m3s")
        ]

        plant_points = []
        for p in plants_resp["plants"]:
            head = p.get("hydraulic_head_m")
            cap = p.get("design_capacity_mw")
            if head is None or cap is None or float(head) <= 0.0 or float(cap) <= 0.0:
                continue
            params = extract_engineering_params({"kind": "existing_plant", **p})
            plant_points.append(
                {
                    "feature_id": p["feature_id"],
                    "name": p["name"],
                    "net_head_m": params["net_head_m"],
                    "q_turbine_m3s": params["q_turbine_m3s"],
                    "power_mw": params["power_mw"],
                    "turbine_class": params["turbine_class"],
                    "basin_code": p["basin_code"],
                }
            )

        return ApiResponse(
            200,
            {
                "profile": profile,
                "envelopes": get_hq_turbine_envelopes(),
                "candidate_sites": candidate_points,
                "existing_plants": plant_points,
            },
        )

    def engineering_whatif(self, query: dict[str, list[str]]) -> ApiResponse:
        site_id = _first(query, "site_id")
        feature_id = _first(query, "feature_id")
        if not site_id and not feature_id:
            return ApiResponse(400, {"error": "Provide site_id or feature_id"})
        scenario = _first(query, "scenario") or "normal"
        err = validate_scenario(scenario)
        if err:
            return ApiResponse(400, {"error": err})

        passport = (
            self.repo.get_site_passport(site_id)
            if site_id
            else self.repo.get_plant_passport(feature_id or "")
        )
        if passport is None:
            return ApiResponse(404, {"error": "Requested site or plant not found"})

        params = extract_engineering_params(passport)
        try:
            tariff = _parse_float(_first(query, "tariff_usd_mwh"))
            capex_kw = _parse_float(_first(query, "capex_per_kw"))
            wacc_pct = _parse_float(_first(query, "wacc_pct"))
        except ValueError as exc:
            return ApiResponse(400, {"error": f"Invalid numeric parameter: {exc}"})

        use_mapped_grid_distance = _parse_bool(_first(query, "use_mapped_grid_distance"))
        result = compute_whatif_prefeasibility(
            power_mw=params["power_mw"],
            net_head_m=params["net_head_m"],
            q_avg_m3s=params["q_avg_m3s"],
            q_min_m3s=params["q_min_m3s"],
            q_max_m3s=params["q_max_m3s"],
            svi=params["svi"],
            q_design_m3s=params["q_design_m3s"],
            eco_flow_m3s=params["eco_flow_m3s"],
            glacier_presence=params["glacier_presence"],
            scenario=scenario,
            tariff_usd_mwh=tariff if tariff is not None else params["default_tariff_usd_mwh"],
            capex_per_kw=capex_kw if capex_kw is not None else params["default_capex_per_kw"],
            wacc_pct=wacc_pct if wacc_pct is not None else params["default_wacc_pct"],
            use_mapped_grid_distance=use_mapped_grid_distance,
            dist2population_km=params["dist2population_km"],
            dist_hv_line_km=params["dist_hv_line_km"],
        )
        return ApiResponse(200, result)

    def dispatch_raw_get(self, path: str, query: dict[str, list[str]]) -> RawApiResponse | None:
        if path == "/api/export.csv":
            return self.export_csv(query)
        if path == "/api/export.geojson":
            return self.export_geojson(query)
        return None

    def dispatch_api_get(self, path: str, query: dict[str, list[str]]) -> ApiResponse | None:
        """Dispatch JSON API GET requests; returns None if path is not an API route."""
        if path == "/api/engineering/hq-context":
            return self.engineering_hq_context(query)
        if path == "/api/engineering/whatif":
            return self.engineering_whatif(query)
        if path == "/health":
            return self.health()
        if path == "/api/summary":
            return self.summary()
        if path == "/api/validation":
            return self.validation_report()
        if path == "/api/swot/reaches":
            return self.list_swot_reaches()
        if path.startswith("/api/swot/reaches/"):
            reach_id = path[len("/api/swot/reaches/") :].strip("/")
            if reach_id and "/" not in reach_id:
                return self.swot_reach_detail(reach_id)
        if path == "/api/sites":
            return self.list_sites(query)
        if path.startswith("/api/sites/"):
            site_id = urllib.parse.unquote(path[len("/api/sites/") :].strip("/"))
            if site_id and "/" not in site_id:
                return self.site_passport(site_id)
        if path == "/api/plants":
            return self.list_plants(query)
        if path.startswith("/api/plants/"):
            feature_id = path[len("/api/plants/") :].strip("/")
            if feature_id and "/" not in feature_id:
                return self.plant_passport(feature_id)
        if path == "/api/backbones":
            return self.list_backbones(query)
        if path.startswith("/api/backbones/") and path.endswith("/profile"):
            raw_id = path[len("/api/backbones/") : -len("/profile")].strip("/")
            try:
                backbone_id = int(raw_id)
            except ValueError:
                return ApiResponse(400, {"error": f"Invalid backbone_id '{raw_id}'"})
            return self.backbone_profile(backbone_id, query)
        if path.startswith("/api/geojson/"):
            layer = path[len("/api/geojson/") :].strip("/")
            return self.geojson_layer(layer, query)
        if path == "/api/twins":
            status, body = self.twins.list_twins()
            return ApiResponse(status, body)
        if path.startswith("/api/twins/") and path.endswith("/telemetry"):
            raw_tid = path[len("/api/twins/") : -len("/telemetry")].strip("/")
            thing_id = urllib.parse.unquote(raw_tid)
            if thing_id:
                status, body = self.twins.get_twin_telemetry(thing_id)
                return ApiResponse(status, body)
        return None

    def dispatch_api_post(self, path: str, payload: dict[str, Any] | None = None) -> ApiResponse | None:
        """Dispatch JSON API POST requests; returns None if path is not a handled POST route."""
        if path.startswith("/api/swot/reaches/") and path.endswith("/refresh"):
            reach_id = path[len("/api/swot/reaches/") : -len("/refresh")].strip("/")
            if reach_id and "/" not in reach_id:
                return self.refresh_swot_reach(reach_id)
        if path.startswith("/api/sites/") and path.endswith("/promote"):
            raw_sid = path[len("/api/sites/") : -len("/promote")].strip("/")
            site_id = urllib.parse.unquote(raw_sid)
            if site_id:
                status, body = self.twins.promote_site(site_id, payload)
                return ApiResponse(status, body)
        if path.startswith("/api/twins/") and path.endswith("/scenario"):
            raw_tid = path[len("/api/twins/") : -len("/scenario")].strip("/")
            thing_id = urllib.parse.unquote(raw_tid)
            if thing_id:
                status, body = self.twins.set_twin_scenario(thing_id, payload or {})
                return ApiResponse(status, body)
        return None
