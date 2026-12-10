"""FastAPI ASGI application for OpenEgiz Hydro Portal (Docker Compose & production runtime)."""

import os
from pathlib import Path
from typing import Any, Optional

from examples.hydro.portal.repository import (
    HydroRepository,
    PostgisHydroRepository,
    SqliteHydroRepository,
)
from examples.hydro.portal.service import HydroPortalService

STATIC_DIR = Path(__file__).resolve().parent / "static"


def _build_default_repository() -> HydroRepository:
    dsn = os.environ.get("POSTGIS_DSN", "").strip()
    if dsn:
        return PostgisHydroRepository(dsn)
    sqlite_path = Path(
        os.environ.get("HYDRO_CATALOG_SQLITE", "examples/hydro/data/catalog.sqlite")
    )
    return SqliteHydroRepository(sqlite_path)


def create_fastapi_app(
    repo: Optional[HydroRepository] = None,
    martin_url: Optional[str] = None,
    static_dir: Path = STATIC_DIR,
) -> Any:
    """Create the FastAPI Hydro Portal application with same-origin Martin MVT proxy."""
    from contextlib import asynccontextmanager

    import httpx
    from fastapi import FastAPI, Request, Response
    from fastapi.middleware.gzip import GZipMiddleware
    from fastapi.responses import JSONResponse
    from fastapi.staticfiles import StaticFiles

    resolved_repo = repo or _build_default_repository()
    resolved_martin = (
        martin_url if martin_url is not None else os.environ.get("MARTIN_URL", "").strip() or None
    )
    service = HydroPortalService(repo=resolved_repo, martin_url=resolved_martin)

    optimized_layer_map = {
        "river_segments": "mvt_river_segments",
        "candidate_sites": "mvt_candidate_sites",
        "ctx_grid_hv_lines": "mvt_ctx_grid_hv_lines",
        "ctx_grid_substations": "mvt_ctx_grid_substations",
        "ctx_protected_areas": "mvt_ctx_protected_areas",
    }
    martin_state: dict[str, Any] = {
        "client": None,
        "available_sources": None,
    }

    def _get_http_client() -> httpx.AsyncClient:
        client = martin_state["client"]
        if client is None or client.is_closed:
            client = httpx.AsyncClient(
                timeout=15.0,
                limits=httpx.Limits(max_connections=32, max_keepalive_connections=16),
            )
            martin_state["client"] = client
        return client

    @asynccontextmanager
    async def _lifespan(_app: FastAPI):
        _get_http_client()
        try:
            yield
        finally:
            client = martin_state.get("client")
            if client is not None and not client.is_closed:
                await client.aclose()
            martin_state["client"] = None

    app = FastAPI(
        title="OpenEgiz Hydro Portal",
        version="1.0.0",
        docs_url="/api/docs",
        openapi_url="/api/openapi.json",
        lifespan=_lifespan,
    )
    app.add_middleware(GZipMiddleware, minimum_size=500)

    @app.middleware("http")
    async def _static_cache_headers(request: Request, call_next: Any) -> Response:
        response = await call_next(request)
        if response.status_code == 200 and "cache-control" not in response.headers:
            path = request.url.path
            if path.startswith("/vendor/") or path.startswith("/fonts/") or path.startswith("/img/") or path.startswith("/data/"):
                response.headers["Cache-Control"] = "public, max-age=604800"
            elif path in ("/", "/index.html") or path.startswith("/js/") or path.startswith("/i18n/") or path == "/styles.css":
                response.headers["Cache-Control"] = "no-cache"
        return response

    # Expose service & repository on app.state so #88/#89/#90 routers can attach cleanly
    app.state.hydro_service = service
    app.state.hydro_repo = resolved_repo

    def _query_dict(request: Request) -> dict[str, list[str]]:
        out: dict[str, list[str]] = {}
        for k, v in request.query_params.multi_items():
            out.setdefault(k, []).append(v)
        return out

    @app.get("/health")
    def health() -> JSONResponse:
        resp = service.health()
        return JSONResponse(status_code=resp.status, content=resp.body)

    @app.get("/api/summary")
    def api_summary() -> JSONResponse:
        resp = service.summary()
        return JSONResponse(status_code=resp.status, content=resp.body)

    @app.get("/api/sites")
    def api_sites(request: Request) -> JSONResponse:
        resp = service.list_sites(_query_dict(request))
        return JSONResponse(status_code=resp.status, content=resp.body)

    @app.get("/api/sites/{site_id}")
    def api_site_passport(site_id: str) -> JSONResponse:
        resp = service.site_passport(site_id)
        return JSONResponse(status_code=resp.status, content=resp.body)

    @app.get("/api/export.csv")
    def api_export_csv(request: Request) -> Response:
        resp = service.export_csv(_query_dict(request))
        return Response(
            content=resp.body_bytes,
            status_code=resp.status,
            media_type=resp.content_type,
            headers=resp.headers,
        )

    @app.get("/api/export.geojson")
    def api_export_geojson(request: Request) -> Response:
        resp = service.export_geojson(_query_dict(request))
        return Response(
            content=resp.body_bytes,
            status_code=resp.status,
            media_type=resp.content_type,
            headers=resp.headers,
        )

    @app.get("/api/plants")
    def api_plants(request: Request) -> JSONResponse:
        resp = service.list_plants(_query_dict(request))
        return JSONResponse(status_code=resp.status, content=resp.body)

    @app.get("/api/plants/{feature_id}")
    def api_plant_passport(feature_id: str) -> JSONResponse:
        resp = service.plant_passport(feature_id)
        return JSONResponse(status_code=resp.status, content=resp.body)

    @app.get("/api/backbones")
    def api_backbones(request: Request) -> JSONResponse:
        resp = service.list_backbones(_query_dict(request))
        return JSONResponse(status_code=resp.status, content=resp.body)

    @app.get("/api/backbones/{backbone_id}/profile")
    def api_backbone_profile(backbone_id: int, request: Request) -> JSONResponse:
        resp = service.backbone_profile(backbone_id, _query_dict(request))
        return JSONResponse(status_code=resp.status, content=resp.body)

    @app.get("/api/geojson/{layer}")
    def api_geojson(layer: str, request: Request) -> JSONResponse:
        resp = service.geojson_layer(layer, _query_dict(request))
        return JSONResponse(status_code=resp.status, content=resp.body)

    @app.get("/api/validation")
    def api_validation() -> JSONResponse:
        resp = service.validation_report()
        return JSONResponse(status_code=resp.status, content=resp.body)

    @app.get("/api/swot/reaches")
    def api_swot_reaches() -> JSONResponse:
        resp = service.list_swot_reaches()
        return JSONResponse(status_code=resp.status, content=resp.body)

    @app.get("/api/swot/reaches/{reach_id}")
    def api_swot_reach_detail(reach_id: str) -> JSONResponse:
        resp = service.swot_reach_detail(reach_id)
        return JSONResponse(status_code=resp.status, content=resp.body)

    @app.post("/api/swot/reaches/{reach_id}/refresh")
    def api_swot_reach_refresh(reach_id: str) -> JSONResponse:
        resp = service.refresh_swot_reach(reach_id)
        return JSONResponse(status_code=resp.status, content=resp.body)
    @app.get("/api/engineering/hq-context")
    def api_engineering_hq_context(request: Request) -> JSONResponse:
        resp = service.engineering_hq_context(_query_dict(request))
        return JSONResponse(status_code=resp.status, content=resp.body)

    @app.get("/api/engineering/whatif")
    def api_engineering_whatif(request: Request) -> JSONResponse:
        resp = service.engineering_whatif(_query_dict(request))
        return JSONResponse(status_code=resp.status, content=resp.body)

    @app.post("/api/sites/{site_id:path}/promote")
    async def api_promote_site(site_id: str, request: Request) -> JSONResponse:
        try:
            body = await request.json()
        except Exception:
            body = {}
        status, content = service.twins.promote_site(site_id, body if isinstance(body, dict) else {})
        return JSONResponse(status_code=status, content=content)

    @app.get("/api/twins")
    def api_list_twins() -> JSONResponse:
        status, content = service.twins.list_twins()
        return JSONResponse(status_code=status, content=content)

    @app.get("/api/twins/{thing_id:path}/telemetry")
    def api_twin_telemetry(thing_id: str) -> JSONResponse:
        status, content = service.twins.get_twin_telemetry(thing_id)
        return JSONResponse(status_code=status, content=content)

    @app.post("/api/twins/{thing_id:path}/scenario")
    async def api_twin_scenario(thing_id: str, request: Request) -> JSONResponse:
        try:
            body = await request.json()
        except Exception:
            body = {}
        status, content = service.twins.set_twin_scenario(
            thing_id, body if isinstance(body, dict) else {}
        )
        return JSONResponse(status_code=status, content=content)

    async def _resolve_martin_tile_path(tile_path: str) -> str:
        parts = tile_path.split("/", 1)
        if len(parts) != 2 or parts[0] not in optimized_layer_map:
            return tile_path
        available = martin_state.get("available_sources")
        if available is None and service.martin_url:
            try:
                client = _get_http_client()
                cat_resp = await client.get(f"{service.martin_url}/catalog", timeout=5.0)
                if cat_resp.status_code == 200:
                    payload = cat_resp.json()
                    tiles = payload.get("tiles") if isinstance(payload, dict) else None
                    if isinstance(tiles, dict):
                        available = set(tiles.keys())
                        martin_state["available_sources"] = available
            except Exception:
                available = set()
        if available and optimized_layer_map[parts[0]] in available:
            return f"{optimized_layer_map[parts[0]]}/{parts[1]}"
        return tile_path

    @app.get("/api/tiles/{tile_path:path}")
    async def api_tiles_proxy(tile_path: str, request: Request) -> Response:
        if not service.martin_url:
            return JSONResponse(
                status_code=503,
                content={"error": "Martin MVT tile backend is not configured"},
            )
        if ".." in tile_path.split("/") or tile_path.startswith("/"):
            return JSONResponse(status_code=400, content={"error": "Invalid tile path"})

        resolved_path = await _resolve_martin_tile_path(tile_path)
        target = f"{service.martin_url}/{resolved_path}"
        if request.url.query:
            target = f"{target}?{request.url.query}"

        accepts_gzip = "gzip" in (request.headers.get("accept-encoding") or "").lower()
        upstream_headers = {"Accept-Encoding": "gzip" if accepts_gzip else "identity"}
        client = _get_http_client()
        try:
            async with client.stream("GET", target, headers=upstream_headers) as upstream:
                raw_chunks = [chunk async for chunk in upstream.aiter_raw()]
                raw_body = b"".join(raw_chunks)
                status_code = upstream.status_code
                content_type = upstream.headers.get("content-type", "application/x-protobuf")
                content_encoding = upstream.headers.get("content-encoding")
        except httpx.HTTPError as exc:
            return JSONResponse(
                status_code=502,
                content={"error": f"Martin proxy upstream error: {exc}"},
            )

        headers: dict[str, str] = {
            "Cache-Control": "public, max-age=3600",
            "Vary": "Accept-Encoding",
        }
        if status_code == 204 or not raw_body:
            return Response(status_code=status_code, headers=headers)
        if content_encoding:
            headers["Content-Encoding"] = content_encoding
        return Response(
            content=raw_body,
            status_code=status_code,
            media_type=content_type,
            headers=headers,
        )

    if static_dir.is_dir():
        app.mount("/", StaticFiles(directory=str(static_dir), html=True), name="static")

    return app


def get_asgi_app() -> Any:
    return create_fastapi_app()
