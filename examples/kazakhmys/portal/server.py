"""Shatyrkul showcase portal server (`kazakhmys.egiz.net`), aiohttp.

Dual backend, selected by `KM_BACKEND`:

* `standalone` (default): every visitor gets a sandboxed plant — the shared physics
  simulator + MPC (`kazakhmys.sim.engine`), the imported Stage 2a Safety Gate from
  `services/control-gateway`, an in-memory `command_log` and Digital Thread ledger.
* `live`: one shared plant behind the real Stage 2a control-gateway, extended-api, Ditto
  and the `shatyrkul-sim` OPC UA simulator.

Either way the plant is a simulator and `/health` says so (`plant_dcs_connected: false`).
Also serves `static/` (no CDN; vendored fonts, three.js r149, MapLibre) with correct MIME
types for `.glb`, `.geojson`, `.woff2` and ES modules.

Run from the repo: `python3 examples/kazakhmys/portal/server.py` (adds `examples/` and
`services/control-gateway/` to `sys.path`); in the container: `python -m kazakhmys.portal.server`.
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import sys
import time
from pathlib import Path
from typing import Any

HERE = Path(__file__).resolve().parent
KM_ROOT = HERE.parent  # examples/kazakhmys (container: /app/kazakhmys)


def _bootstrap_paths() -> None:
    """Make `kazakhmys.*` and `control_gateway.*` importable in repo and container layouts."""
    examples = str(KM_ROOT.parent)
    if examples not in sys.path:
        sys.path.insert(0, examples)
    try:
        import control_gateway  # noqa: F401
    except ImportError:
        cg = KM_ROOT.parent.parent / "services" / "control-gateway"
        if cg.is_dir() and str(cg) not in sys.path:
            sys.path.insert(0, str(cg))


_bootstrap_paths()

from aiohttp import web  # noqa: E402

from control_gateway.policy import load_policy_file  # noqa: E402
from kazakhmys.common import schema  # noqa: E402
from kazakhmys.portal import views  # noqa: E402
from kazakhmys.portal.backend_standalone import ApiError, Sandbox, SessionManager, default_engine_factory  # noqa: E402

log = logging.getLogger("kazakhmys.portal")

STATIC = HERE / "static"
SITES_FILE = STATIC / "data" / "sites.json"
COOKIE = "km_session"
SESSION_HEADER = "X-KM-Session"
HEARTBEAT_S = 15.0

MIME = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".geojson": "application/geo+json; charset=utf-8",
    ".glb": "model/gltf-binary",
    ".gltf": "model/gltf+json",
    ".woff2": "font/woff2",
    ".woff": "font/woff",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".ico": "image/x-icon",
    ".txt": "text/plain; charset=utf-8",
    ".webmanifest": "application/manifest+json",
}
LONG_CACHE_DIRS = ("fonts", "vendor", "models", "img")

KEY_CFG = web.AppKey("km_cfg", dict)
KEY_BACKEND = web.AppKey("km_backend", object)
KEY_META = web.AppKey("km_meta", dict)


# --------------------------------------------------------------------------- config


def load_config(env: dict[str, str] | None = None) -> dict:
    env = dict(os.environ if env is None else env)
    backend = (env.get("KM_BACKEND") or schema.BACKEND_STANDALONE).strip().lower()
    if backend not in schema.BACKENDS:
        raise SystemExit(f"KM_BACKEND must be one of {schema.BACKENDS}, got {backend!r}")
    return {
        "backend": backend,
        "host": env.get("KM_HOST", "127.0.0.1"),
        "port": int(env.get("KM_PORT", "8088")),
        "policy_path": Path(env.get("KM_POLICY_PATH") or (KM_ROOT / "policy.shatyrkul.json")),
        "gateway_url": env.get("KM_CONTROL_GATEWAY_URL", "http://control-gateway:8091"),
        "extended_api_url": env.get("KM_EXTENDED_API_URL", "http://extended-api:8080"),
        "ditto_url": env.get("KM_DITTO_URL", "http://ditto-nginx:80"),
        "ditto_user": env.get("KM_DITTO_USER") or None,
        "ditto_password": env.get("KM_DITTO_PASSWORD") or None,
        "sim_url": env.get("KM_SIM_URL", "http://shatyrkul-sim:18093"),
        "grafana_base": (env.get("KM_GRAFANA_URL") or "").strip() or None,
        "max_sessions": int(env.get("KM_MAX_SESSIONS", "24")),
    }


# --------------------------------------------------------------------------- helpers


def json_response(data: Any, status: int = 200) -> web.Response:
    return web.Response(text=views.dumps(data), status=status, content_type="application/json", charset="utf-8")


def error_response(status: int, message: str, details: list | None = None) -> web.Response:
    body: dict[str, Any] = {"error": message}
    if details:
        body["details"] = details
    return json_response(body, status)


async def read_body(request: web.Request) -> dict:
    if not request.can_read_body:
        return {}
    try:
        data = await request.json()
    except (json.JSONDecodeError, ValueError, UnicodeDecodeError) as exc:
        raise ApiError(400, "Request body must be valid JSON") from exc
    if data is None:
        return {}
    if not isinstance(data, dict):
        raise ApiError(400, "Request body must be a JSON object")
    return data


def actor_reason(body: dict) -> tuple[str, str | None]:
    actor = body.get("actor", schema.GATE_ACTOR_PORTAL)
    reason = body.get("reason")
    if not isinstance(actor, str) or not actor.strip():
        raise ApiError(400, "Field 'actor' must be a non-empty string")
    if reason is not None and not isinstance(reason, str):
        raise ApiError(400, "Field 'reason' must be a string")
    return actor.strip()[:80], reason


def is_standalone(request: web.Request) -> bool:
    return request.app[KEY_CFG]["backend"] == schema.BACKEND_STANDALONE


async def sandbox_for(request: web.Request) -> Sandbox:
    """Resolve (or create) the visitor's sandbox from the `km_session` cookie."""
    cfg = request.app[KEY_CFG]
    if cfg.get("engine_error"):
        raise ApiError(503, "Physics simulator is not available")
    sessions: SessionManager = request.app[KEY_BACKEND]
    sid = request.cookies.get(COOKIE) or request.headers.get(SESSION_HEADER)
    sb = sessions.get(sid)
    if sb is None:
        sb = await sessions.create()
        request["km_new_sid"] = sb.sid
    return sb


def attach_cookie(request: web.Request, resp: web.StreamResponse) -> None:
    sid = request.get("km_new_sid")
    if sid:
        resp.set_cookie(COOKIE, sid, httponly=True, samesite="Lax", path="/")
        resp.headers[SESSION_HEADER] = sid


@web.middleware
async def api_middleware(request: web.Request, handler: Any) -> web.StreamResponse:
    try:
        resp = await handler(request)
    except ApiError as exc:
        resp = error_response(exc.status, exc.message, exc.details)
    except web.HTTPException as exc:
        if not request.path.startswith("/api/"):
            raise
        resp = error_response(exc.status, exc.reason or "error")
    except Exception:  # pragma: no cover - defensive
        log.exception("unhandled error on %s", request.path)
        resp = error_response(500, "Internal server error")
    if not resp.prepared:
        attach_cookie(request, resp)
        resp.headers.setdefault("X-Content-Type-Options", "nosniff")
        resp.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
        resp.headers.setdefault("X-Frame-Options", "SAMEORIGIN")
        if request.path.startswith("/api/") or request.path == "/health":
            resp.headers.setdefault("Cache-Control", "no-store")
    return resp


# --------------------------------------------------------------------------- handlers: read


async def handle_health(request: web.Request) -> web.Response:
    app = request.app
    cfg = app[KEY_CFG]
    policy_info = views.policy_summary(cfg["policy"], cfg["policy_path"].name)
    base = {"schema": "km.health.v1", "service": "kazakhmys-portal", "backend": cfg["backend"],
            "simulated": True, "data_source": "physics-simulator", "plant_dcs_connected": False,
            "uptime_s": int(time.monotonic() - cfg["started"]), "policy": policy_info}
    if cfg["backend"] == schema.BACKEND_STANDALONE:
        sessions: SessionManager = app[KEY_BACKEND]
        engine_ok = not cfg.get("engine_error")
        tick_errors = sessions.errors()
        comps = {"physics": "ok" if engine_ok and not tick_errors else "down",
                 "mpc": "ok" if engine_ok and not tick_errors else "down",
                 "safety_gate": "ok", "digital_thread": "ok",
                 "control_gateway": "n/a", "extended_api": "n/a", "ditto": "n/a", "opcua_sim": "n/a"}
        status = "ok" if engine_ok and not tick_errors else ("degraded" if engine_ok else "down")
        body = {**base, "status": status, "sessions": len(sessions), "components": comps,
                "mpc": {"solver": sessions.stats.solver, "mean_solve_ms": sessions.stats.mean()}}
        if cfg.get("engine_error"):
            body["error"] = cfg["engine_error"]
    else:
        live = app[KEY_BACKEND]
        comps = live.health_components()
        status = "degraded" if any(v == "down" for v in comps.values()) else "ok"
        if comps.get("opcua_sim") == "down" and comps.get("control_gateway") == "down":
            status = "down"
        body = {**base, "status": status, "sessions": len(live.subscribers), "components": comps,
                "mpc": {"solver": None, "mean_solve_ms": None}}
    body = {k: body[k] for k in ("schema", "status", "service", "backend", "simulated", "data_source",
                                 "plant_dcs_connected", "uptime_s", "sessions", "components", "mpc", "policy",
                                 *(["error"] if "error" in body else []))}
    return json_response(body, 503 if body["status"] == "down" else 200)


async def handle_meta(request: web.Request) -> web.Response:
    return json_response(request.app[KEY_META])


async def handle_sites(_request: web.Request) -> web.Response:
    return web.Response(body=SITES_FILE.read_bytes(), content_type="application/json", charset="utf-8")


async def handle_state(request: web.Request) -> web.Response:
    if is_standalone(request):
        sb = await sandbox_for(request)
        return json_response(sb.state)
    return json_response(request.app[KEY_BACKEND].current_state())


async def handle_history(request: web.Request) -> web.Response:
    try:
        window = views.parse_window(request.query.get("window_s"))
    except ValueError as exc:
        raise ApiError(400, str(exc)) from exc
    if is_standalone(request):
        sb = await sandbox_for(request)
        return json_response(sb.history.view(window))
    return json_response(request.app[KEY_BACKEND].history.view(window))


async def handle_twin(request: web.Request) -> web.Response:
    thing_id = request.match_info["thingId"]
    if is_standalone(request):
        sb = await sandbox_for(request)
        return json_response(sb.passport(thing_id))
    return json_response(request.app[KEY_BACKEND].passport(thing_id))


async def handle_proposals(request: web.Request) -> web.Response:
    status = request.query.get("status") or None
    thing_id = request.query.get("thing_id") or None
    if is_standalone(request):
        sb = await sandbox_for(request)
        async with sb.lock:
            return json_response(sb.list_proposals(status=status, thing_id=thing_id))
    return json_response(await request.app[KEY_BACKEND].list_proposals(status=status, thing_id=thing_id))


async def handle_commands(request: web.Request) -> web.Response:
    query = dict(request.query)
    if is_standalone(request):
        sb = await sandbox_for(request)
        return json_response(sb.commands(query))
    return json_response(await request.app[KEY_BACKEND].commands(query))


async def handle_thread(request: web.Request) -> web.Response:
    thread_id = request.match_info.get("threadId", "current")
    if is_standalone(request):
        sb = await sandbox_for(request)
        return json_response(sb.thread_view(thread_id))
    return json_response(await request.app[KEY_BACKEND].thread_view(thread_id))


async def handle_digital_thread(request: web.Request) -> web.Response:
    twin_id = request.match_info.get("twinId")
    action = "lineage" if twin_id is not None else request.match_info["action"]
    body = await read_body(request) if request.method == "POST" else None
    if is_standalone(request):
        sb = await sandbox_for(request)
        return json_response(sb.digital_thread(action, dict(request.query), body, twin_id))
    path = f"lineage/{twin_id}" if action == "lineage" else action
    status, data = await request.app[KEY_BACKEND].digital_thread(request.method, path, dict(request.query), body)
    return json_response(data, status)


# --------------------------------------------------------------------------- handlers: write


async def handle_mode(request: web.Request) -> web.Response:
    body = await read_body(request)
    actor, reason = actor_reason(body)
    mode = body.get("mode")
    if not isinstance(mode, str) or mode.upper() not in schema.MODES:
        raise ApiError(400, "Field 'mode' must be MONITOR, ADVISORY, or AUTO")
    if is_standalone(request):
        sb = await sandbox_for(request)
        async with sb.lock:
            return json_response(sb.set_mode(mode.upper(), actor=actor, reason=reason))
    return json_response(await request.app[KEY_BACKEND].set_mode(mode.upper(), actor=actor, reason=reason))


async def handle_kill_switch(request: web.Request) -> web.Response:
    body = await read_body(request)
    actor, reason = actor_reason(body)
    engaged = body.get("engaged")
    if is_standalone(request):
        sb = await sandbox_for(request)
        async with sb.lock:
            return json_response(sb.set_kill_switch(engaged, actor=actor, reason=reason))
    return json_response(await request.app[KEY_BACKEND].set_kill_switch(engaged, actor=actor, reason=reason))


async def handle_scenario(request: web.Request) -> web.Response:
    body = await read_body(request)
    scenario_id = body.get("scenario_id")
    if is_standalone(request):
        sb = await sandbox_for(request)
        async with sb.lock:
            return json_response(sb.set_scenario(scenario_id))
    return json_response(await request.app[KEY_BACKEND].set_scenario(scenario_id))


async def handle_setpoint(request: web.Request) -> web.Response:
    body = await read_body(request)
    actor, reason = actor_reason(body)
    if is_standalone(request):
        sb = await sandbox_for(request)
        async with sb.lock:
            return json_response(await sb.post_setpoint(body.get("key"), body.get("value"), actor=actor, reason=reason))
    status, data = await request.app[KEY_BACKEND].post_setpoint(body.get("key"), body.get("value"),
                                                                actor=actor, reason=reason)
    return json_response(data, status)


async def handle_proposal_action(request: web.Request) -> web.Response:
    action = request.match_info["action"]
    if action not in ("approve", "reject"):
        raise ApiError(404, "Unknown proposal action")
    body = await read_body(request)
    actor, reason = actor_reason(body)
    pid = request.match_info["id"]
    if is_standalone(request):
        sb = await sandbox_for(request)
        async with sb.lock:
            return json_response(await sb.decide(pid, action == "approve", actor=actor, reason=reason))
    return json_response(await request.app[KEY_BACKEND].decide(pid, action == "approve", actor=actor, reason=reason))


async def handle_cycle_action(request: web.Request) -> web.Response:
    action = request.match_info["action"]
    if action not in ("approve", "reject"):
        raise ApiError(404, "Unknown cycle action")
    body = await read_body(request)
    actor, reason = actor_reason(body)
    cid = request.match_info["cycleId"]
    if is_standalone(request):
        sb = await sandbox_for(request)
        async with sb.lock:
            return json_response(await sb.decide_cycle(cid, action == "approve", actor=actor, reason=reason))
    return json_response(await request.app[KEY_BACKEND].decide_cycle(cid, action == "approve", actor=actor,
                                                                     reason=reason))


async def handle_sim_reset(request: web.Request) -> web.Response:
    if not is_standalone(request):
        raise ApiError(404, "Simulator reset is available in standalone mode only")
    await read_body(request)
    sb = await sandbox_for(request)
    async with sb.lock:
        return json_response(await sb.reset())


async def handle_sim_advance(request: web.Request) -> web.Response:
    if not is_standalone(request):
        raise ApiError(404, "Simulator advance is available in standalone mode only")
    body = await read_body(request)
    sb = await sandbox_for(request)
    async with sb.lock:
        return json_response(await sb.advance(body.get("seconds", 60)))


async def handle_sim_prepare(request: web.Request) -> web.Response:
    if not is_standalone(request):
        raise ApiError(404, "Simulator prepare is available in standalone mode only")
    body = await read_body(request)
    sb = await sandbox_for(request)
    async with sb.lock:
        return json_response(await sb.prepare(body))


# --------------------------------------------------------------------------- SSE


async def handle_stream(request: web.Request) -> web.StreamResponse:
    if is_standalone(request):
        backend: Any = await sandbox_for(request)
        initial = backend.state
    else:
        backend = request.app[KEY_BACKEND]
        initial = backend.state
    resp = web.StreamResponse(status=200, headers={
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Accel-Buffering": "no",
        "X-Content-Type-Options": "nosniff",
    })
    attach_cookie(request, resp)
    await resp.prepare(request)
    queue = backend.subscribe()
    try:
        await resp.write(b"retry: 3000\n\n")
        await resp.write(views.sse_event("hello", backend.hello(), backend.seq))
        if initial is not None:
            await resp.write(views.sse_event("snapshot", initial, initial.get("seq")))
        while True:
            try:
                item = await asyncio.wait_for(queue.get(), timeout=HEARTBEAT_S)
            except asyncio.TimeoutError:
                await resp.write(b": ping\n\n")
                continue
            if item is None:
                break
            await resp.write(item)
    except (ConnectionResetError, asyncio.CancelledError, RuntimeError):
        pass
    finally:
        backend.unsubscribe(queue)
    return resp


# --------------------------------------------------------------------------- static


def _static_file(rel: str) -> Path | None:
    rel = rel.lstrip("/") or "index.html"
    try:
        path = (STATIC / rel).resolve()
    except (OSError, ValueError):
        return None
    if STATIC.resolve() not in path.parents and path != STATIC.resolve():
        return None
    if path.is_dir():
        path = path / "index.html"
    return path if path.is_file() else None


async def handle_static(request: web.Request) -> web.StreamResponse:
    rel = request.match_info.get("path", "")
    if rel.startswith("api/"):
        raise ApiError(404, "Unknown API route")
    path = _static_file(rel)
    if path is None:
        raise web.HTTPNotFound(text="Not found")
    ctype = MIME.get(path.suffix.lower(), "application/octet-stream")
    headers = {"Content-Type": ctype}
    top = path.relative_to(STATIC.resolve()).parts[0] if path != STATIC else ""
    if path.suffix == ".html":
        headers["Cache-Control"] = "no-cache"
    elif top in LONG_CACHE_DIRS:
        headers["Cache-Control"] = "public, max-age=86400"
    else:
        headers["Cache-Control"] = "no-cache"
    return web.FileResponse(path, headers=headers)


# --------------------------------------------------------------------------- app


async def _on_startup(app: web.Application) -> None:
    cfg = app[KEY_CFG]
    if cfg["backend"] == schema.BACKEND_STANDALONE:
        factory = cfg.get("engine_factory")
        try:
            if factory is None:
                factory = default_engine_factory()
            factory()  # probe: the simulator must construct before we accept visitors
        except Exception as exc:
            cfg["engine_error"] = f"{type(exc).__name__}: {exc}"
            log.error("physics simulator unavailable: %s", cfg["engine_error"])
            factory = None
        sessions = SessionManager(engine_factory=factory or (lambda: None), policy_path=cfg["policy_path"],
                                  max_sessions=cfg["max_sessions"], grafana_base=cfg["grafana_base"])
        sessions.start()
        app[KEY_BACKEND] = sessions
    else:
        from kazakhmys.portal.backend_live import LiveBackend

        live = LiveBackend(sim_url=cfg["sim_url"], gateway_url=cfg["gateway_url"],
                           extended_api_url=cfg["extended_api_url"], ditto_url=cfg["ditto_url"],
                           ditto_user=cfg["ditto_user"], ditto_password=cfg["ditto_password"],
                           policy=cfg["policy"], grafana_base=cfg["grafana_base"])
        await live.start()
        app[KEY_BACKEND] = live


async def _on_shutdown(app: web.Application) -> None:
    backend = app.get(KEY_BACKEND)
    if backend is not None:
        await backend.close()


def create_app(cfg: dict | None = None, *, engine_factory: Any = None) -> web.Application:
    cfg = dict(cfg or load_config())
    cfg["policy"] = load_policy_file(cfg["policy_path"])
    cfg["started"] = time.monotonic()
    if engine_factory is not None:
        cfg["engine_factory"] = engine_factory
    app = web.Application(middlewares=[api_middleware], client_max_size=64 * 1024)
    app[KEY_CFG] = cfg
    app[KEY_META] = views.build_meta(policy=cfg["policy"], backend=cfg["backend"], grafana_base=cfg["grafana_base"])
    r = app.router
    r.add_get("/health", handle_health)
    r.add_get("/api/meta", handle_meta)
    r.add_get("/api/state", handle_state)
    r.add_get("/api/history", handle_history)
    r.add_get("/api/stream", handle_stream)
    r.add_get("/api/sites", handle_sites)
    r.add_get("/api/twins/{thingId}", handle_twin)
    r.add_post("/api/mode", handle_mode)
    r.add_post("/api/kill-switch", handle_kill_switch)
    r.add_post("/api/scenario", handle_scenario)
    r.add_post("/api/setpoints", handle_setpoint)
    r.add_get("/api/proposals", handle_proposals)
    r.add_post("/api/proposals/cycle/{cycleId}/{action}", handle_cycle_action)
    r.add_post("/api/proposals/{id}/{action}", handle_proposal_action)
    r.add_get("/api/commands", handle_commands)
    r.add_get("/api/thread/current", handle_thread)
    r.add_get("/api/thread/{threadId}", handle_thread)
    r.add_get("/api/digital-thread/lineage/{twinId}", handle_digital_thread)
    r.add_get(r"/api/digital-thread/{action:links|events}", handle_digital_thread)
    r.add_post(r"/api/digital-thread/{action:validate}", handle_digital_thread)
    r.add_post("/api/sim/reset", handle_sim_reset)
    r.add_post("/api/sim/advance", handle_sim_advance)
    r.add_post("/api/sim/prepare", handle_sim_prepare)
    r.add_get("/{path:.*}", handle_static)
    app.on_startup.append(_on_startup)
    app.on_shutdown.append(_on_shutdown)
    return app


def main() -> None:
    logging.basicConfig(level=os.environ.get("KM_LOG_LEVEL", "INFO").upper(),
                        format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    logging.getLogger("aiohttp.access").setLevel(logging.WARNING)
    cfg = load_config()
    log.info("kazakhmys portal: backend=%s on %s:%s", cfg["backend"], cfg["host"], cfg["port"])
    web.run_app(create_app(cfg), host=cfg["host"], port=cfg["port"], access_log=None,
                handle_signals=True, shutdown_timeout=5)


if __name__ == "__main__":
    main()
