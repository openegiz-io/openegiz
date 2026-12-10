#!/usr/bin/env python3
"""Generate `examples/kazakhmys/grafana/dashboard.json` from `common/schema.py`.

The dashboard (uid `openegiz-kazakhmys`, variable `thing`) is what the portal passport links to:
`{KM_GRAFANA_URL}/d/openegiz-kazakhmys/shatyrkul?orgId=1&var-thing=<thingId>` (contract §3.5).

Panels:
  * `openegiz-gltf-panel` 3D scene of `shatyrkul-plant.glb`: one binding per canonical node (all
    23), coloured from `telemetry_latest` with contract §7 tokens; clicking a node sets `thing`.
  * TimescaleDB (`openegiz-telemetry`, `grafana-postgresql-datasource`) stats and trajectories:
    control mode, kill-switch, headline KPIs on the fixed schema.KPIS axes, power vs cap, pump
    bearing health with the policy derate thresholds, the 5 setpoints vs process values on their
    Safety Gate bounds, lab Bond Wi vs model, and the selected twin's telemetry.

UI copy is Russian (default portal language); mode names stay MONITOR / ADVISORY / AUTO and
every simulated figure carries `СИМ` (contract §9).

The 3D scene URL is same-origin `public/openegiz/kazakhmys/shatyrkul-plant.glb`: the compose
overlay mounts the model read-only at
`/usr/share/grafana/public/openegiz/kazakhmys/shatyrkul-plant.glb` (Grafana serves `/public/`).

Usage: python3 examples/kazakhmys/scripts/generate_grafana_dashboard.py [--out PATH]
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
KM_ROOT = HERE.parent
sys.path.insert(0, str(KM_ROOT.parent))

from kazakhmys.common import schema  # noqa: E402

DEFAULT_OUT = KM_ROOT / "grafana" / "dashboard.json"
DASHBOARD_UID = "openegiz-kazakhmys"
SCENE_URL = "public/openegiz/kazakhmys/shatyrkul-plant.glb"
DS = {"type": "grafana-postgresql-datasource", "uid": "openegiz-telemetry"}
PREFIX = schema.NAMESPACE + ":"
SIM = " · СИМ"

# Contract §7 tokens (hex only; Grafana cannot read CSS variables).
INK3 = "#55606a"
STEEL = "#8e959b"
STEEL_DARK = "#4a5259"
CONCRETE = "#c9c2b4"
CONCRETE_DARK = "#a59d8e"
BRASS = "#b08d57"
COPPER_METAL = "#b5683f"
GLASS = "#dfe7e6"
PULP = "#6f6a5f"
FROTH = "#d9cfa8"
FROTH_COPPER = "#b77a3c"
COPPER = "#c84b31"
COPPER_INK = "#a63a22"
TEAL = "#1f7a6e"
OCHRE = "#9a6b2f"
INK = "#18222b"
STAGE_BG = "#e3ded3"

UNIT_RU = {
    "kWh/t": "suffix: кВт·ч/т", "kW": "suffix: кВт", "µm": "suffix: мкм", "t/h": "suffix: т/ч",
    "m³/h": "suffix: м³/ч", "g/t": "suffix: г/т", "rpm": "suffix: об/мин", "mm/s": "suffix: мм/с",
    "kPa": "suffix: кПа", "h": "suffix: ч", "ms": "suffix: мс", "A": "suffix: А", "%": "percent",
    "°C": "celsius", "": "none",
}

# Numeric codes for string features so the 3D scene can colour them.
STATE_CODE_SQL = ("CASE value_str WHEN 'running' THEN 0 WHEN 'derated' THEN 1 WHEN 'alarm' THEN 2 "
                  "WHEN 'stopped' THEN 3 END")
MODE_CODE_SQL = "CASE value_str WHEN 'MONITOR' THEN 0 WHEN 'ADVISORY' THEN 1 WHEN 'AUTO' THEN 2 END"
BOOL_SQL = "COALESCE(value_bool, value_num > 0.5, lower(value_str) IN ('true', '1'))"


def tid(short: str) -> str:
    return schema.thing_id(short)


def th(*steps):
    """Threshold list [(value, color), ...] -> gltf-panel binding colour rule."""
    return {"thresholds": [{"value": v, "color": c} for v, c in steps]}


# node -> (field column in the scene query, colour thresholds). Twin comes from schema.GLB_NODES.
target_p80 = schema.TARGET_P80_UM
mill_overload = schema.MILL_OVERLOAD_RULE[3]
vib_1 = schema.PUMP_DERATE_RULES[0][3]
vib_2 = schema.PUMP_DERATE_RULES[1][3]
sp = schema.SETPOINT_BY_KEY
BINDINGS: dict[str, tuple[str, dict]] = {
    "Crusher_01": ("state_code", th((0, STEEL), (1, OCHRE), (2, COPPER), (3, INK3))),
    "FeedConveyor_01": ("throughput_tph", th((0, INK3), (sp["conveyor-01.feed_rate_sp_tph"].min, STEEL),
                                             (sp["conveyor-01.feed_rate_sp_tph"].max - 5, OCHRE))),
    "Mill_01": ("mill_load_pct", th((0, STEEL), (mill_overload - 4, OCHRE), (mill_overload, COPPER))),
    "Mill_01_Drum": ("liner_wear_pct", th((0, STEEL), (70, OCHRE), (85, COPPER))),
    "Mill_01_Drive": ("bearing_temp_c", th((0, COPPER_METAL), (70, OCHRE), (80, COPPER))),
    "Sump_01": ("sump_level_pct", th((0, COPPER), (15, CONCRETE), (85, OCHRE), (95, COPPER))),
    "SlurryPump_01": ("pump_vib_mm_s", th((0, STEEL), (vib_1, COPPER), (vib_2, COPPER_INK))),
    "CyclonePack_01": ("est_p80_um", th((0, STEEL), (target_p80 + 10, OCHRE), (target_p80 + 40, COPPER))),
    "ReagentDoser_01": ("reagent_gpt", th((0, INK3), (sp["doser-01.collector_sp_gpt"].min, BRASS),
                                          (sp["doser-01.collector_sp_gpt"].max - 5, OCHRE))),
    "FlotationBank_01": ("cell_level_pct", th((0, OCHRE), (20, STEEL), (90, OCHRE))),
    "FlotationFroth_01": ("est_recovery_pct", th((0, PULP), (82, FROTH), (88, FROTH_COPPER))),
    "Thickener_01": ("underflow_density_pct", th((0, CONCRETE_DARK), (70, OCHRE))),
    "Thickener_01_Rake": ("rake_torque_pct", th((0, STEEL), (70, OCHRE), (85, COPPER))),
    "Aspiration_01": ("power_kw", th((0, INK3), (1, STEEL))),
    "PowerBus_01": ("power_cap_load_pct", th((0, STEEL_DARK), (95, OCHRE), (100, COPPER))),
    "SlurryPipe_Feed": ("throughput_tph", th((0, INK3), (1, STEEL))),
    "SlurryPipe_Underflow": ("circulating_load_pct", th((0, STEEL), (300, OCHRE), (400, COPPER))),
    "SlurryPipe_Overflow": ("est_recovery_pct", th((0, PULP), (82, STEEL))),
    "SlurryPipe_Concentrate": ("conc_tph", th((0, INK3), (1, COPPER_METAL))),
    "SlurryPipe_Tailings": ("return_water_m3h", th((0, INK3), (1, STEEL))),
    "WaterPipe_Makeup": ("makeup_water_m3h", th((0, INK3), (sp["mill-01.water_sp_m3h"].min, GLASS),
                                                (sp["mill-01.water_sp_m3h"].max - 5, OCHRE))),
    "AirHeader_Flotation": ("air_flow_m3h", th((0, INK3), (sp["flotation-01.air_sp_m3h"].min, STEEL),
                                               (sp["flotation-01.air_sp_m3h"].max - 20, OCHRE))),
    "FeedbackConduit_01": ("control_mode_code", th((0, INK3), (1, OCHRE), (2, TEAL))),
}
DERIVED_COLUMNS = {"state_code", "control_mode_code", "power_cap_load_pct"}


def scene_sql() -> str:
    numeric = sorted({f for f, _ in BINDINGS.values()} - DERIVED_COLUMNS)
    cols = [f"  max(value_num) FILTER (WHERE feature = '{f}') AS {f}" for f in numeric]
    cols.append(f"  max({STATE_CODE_SQL}) FILTER (WHERE feature = 'state') AS state_code")
    cols.append(f"  max({MODE_CODE_SQL}) FILTER (WHERE feature = 'control_mode') AS control_mode_code")
    cols.append("  100.0 * max(value_num) FILTER (WHERE feature = 'power_kw')\n"
                "    / NULLIF(max(value_num) FILTER (WHERE feature = 'power_cap_kw'), 0) AS power_cap_load_pct")
    return ("SELECT thing_id AS \"thingId\", max(time) AS time,\n" + ",\n".join(cols) +
            f"\nFROM telemetry_latest\nWHERE thing_id LIKE '{PREFIX}%'\nGROUP BY thing_id")


def target(sql: str, ref: str = "A", fmt: str = "time_series") -> dict:
    return {"refId": ref, "datasource": DS, "editorMode": "code", "rawQuery": True, "format": fmt, "rawSql": sql}


def series_sql(short: str, feature: str, alias: str) -> str:
    return (f"SELECT $__timeGroupAlias(time, $__interval), avg(value_num) AS \"{alias}\"\n"
            f"FROM telemetry\nWHERE thing_id = '{tid(short)}' AND feature = '{feature}' AND $__timeFilter(time)\n"
            "GROUP BY 1 ORDER BY 1")


def latest_sql(short: str, feature: str, alias: str, expr: str = "value_num") -> str:
    return (f"SELECT {expr} AS \"{alias}\"\nFROM telemetry_latest\n"
            f"WHERE thing_id = '{tid(short)}' AND feature = '{feature}'")


def fixed(color: str) -> dict:
    return {"mode": "fixed", "fixedColor": color}


def override(name: str, **props) -> dict:
    items = []
    for key, value in props.items():
        items.append({"id": key.replace("__", "."), "value": value})
    return {"matcher": {"id": "byName", "options": name}, "properties": items}


def thresholds(*steps, mode="absolute") -> dict:
    return {"mode": mode, "steps": [{"color": c, "value": v} for v, c in steps]}


def timeseries(pid, title, grid, targets, unit, axis=None, overrides=(), description="", ts_thresholds=None,
               color=INK):
    custom = {"lineWidth": 2, "fillOpacity": 0, "showPoints": "never", "spanNulls": True,
              "drawStyle": "line", "lineInterpolation": "linear",
              "gradientMode": "none", "axisPlacement": "auto"}
    defaults: dict = {"unit": unit, "color": fixed(color), "custom": custom}
    if axis:
        defaults["min"], defaults["max"] = axis
    if ts_thresholds:
        defaults["thresholds"] = ts_thresholds
        custom["thresholdsStyle"] = {"mode": "dashed"}
    else:
        defaults["thresholds"] = thresholds((None, INK3))
        custom["thresholdsStyle"] = {"mode": "off"}
    return {
        "id": pid, "type": "timeseries", "title": title, "description": description, "gridPos": grid,
        "datasource": DS, "targets": targets,
        "fieldConfig": {"defaults": defaults, "overrides": list(overrides)},
        "options": {"legend": {"displayMode": "list", "placement": "bottom", "showLegend": True},
                    "tooltip": {"mode": "multi", "sort": "none"}},
    }


def stat(pid, title, grid, targets, unit="none", mappings=(), overrides=(), color=INK, description="",
         decimals=None, text_mode="value_and_name"):
    defaults: dict = {"unit": unit, "color": fixed(color), "mappings": list(mappings),
                      "thresholds": thresholds((None, color))}
    if decimals is not None:
        defaults["decimals"] = decimals
    return {
        "id": pid, "type": "stat", "title": title, "description": description, "gridPos": grid,
        "datasource": DS, "targets": targets,
        "fieldConfig": {"defaults": defaults, "overrides": list(overrides)},
        "options": {"reduceOptions": {"calcs": ["lastNotNull"], "fields": "/.*/", "values": False},
                    "colorMode": "value", "graphMode": "none", "textMode": text_mode, "justifyMode": "center",
                    "orientation": "horizontal", "wideLayout": True, "showPercentChange": False},
    }


def value_map(*pairs) -> dict:
    return {"type": "value", "options": {k: {"text": text, "color": color, "index": i}
                                         for i, (k, text, color) in enumerate(pairs)}}


def build() -> dict:
    panels = []
    grid = lambda x, y, w, h: {"x": x, "y": y, "w": w, "h": h}  # noqa: E731

    # --- 3D scene -----------------------------------------------------------------------
    bindings = [{"node": node, "thingId": tid(schema.GLB_NODES[node]), "field": field, "color": rule}
                for node in schema.GLB_NODE_NAMES for field, rule in [BINDINGS[node]]]
    panels.append({
        "id": 1, "type": "openegiz-gltf-panel", "title": "Шатыркульская фабрика — 3D-сцена" + SIM,
        "description": ("Макет фабрики (.glb, 23 узла). Цвет узла — по последнему значению телеметрии "
                        "двойника; щелчок по узлу выбирает двойник для графиков ниже. Данные симулятора."),
        "gridPos": grid(0, 0, 16, 18), "datasource": DS,
        "targets": [target(scene_sql(), fmt="table")],
        "options": {
            "sceneUrl": SCENE_URL, "background": "color", "backgroundColor": STAGE_BG,
            "camera": {"position": [44.0, 34.0, 62.0], "target": [0.0, 5.0, 0.0]},
            "selectionVariable": "thing", "bindings": bindings,
        },
    })

    # --- right column stats --------------------------------------------------------------
    panels.append(stat(
        2, "Режим управления", grid(16, 0, 8, 4),
        [target(latest_sql("mpc-controller-01", "control_mode", "Режим", "value_str"), fmt="table")],
        mappings=[value_map(("MONITOR", "MONITOR", INK3), ("ADVISORY", "ADVISORY", OCHRE), ("AUTO", "AUTO", TEAL))],
        description="Режим супервизорного контроллера MPC: MONITOR, ADVISORY или AUTO.", text_mode="value"))
    panels.append(stat(
        3, "Аварийный стоп", grid(16, 4, 8, 4),
        [target(latest_sql("mpc-controller-01", "kill_switch_engaged", "Аварийный стоп",
                           f"CASE WHEN {BOOL_SQL} THEN 1 ELSE 0 END"), fmt="table")],
        mappings=[value_map(("0", "Отключён", TEAL), ("1", "Включён — команды заблокированы", COPPER))],
        description="При включённом аварийном стопе Safety Gate отклоняет все команды.", text_mode="value"))
    kpi_sql = "SELECT\n" + ",\n".join(
        f"  max(value_num) FILTER (WHERE thing_id = '{tid(t)}' AND feature = '{f}') AS \"{key}\""
        for key, (t, f, *_r) in schema.KPIS.items()) + f"\nFROM telemetry_latest\nWHERE thing_id LIKE '{PREFIX}%'"
    kpi_names = {"recovery_pct": "Извлечение", "p80_um": "Крупность P80", "specific_energy_kwh_t": "Удельная энергия"}
    panels.append(stat(
        4, "Ключевые показатели" + SIM, grid(16, 8, 8, 5), [target(kpi_sql, fmt="table")],
        overrides=[override(k, displayName=kpi_names[k], unit=UNIT_RU[schema.KPIS[k][2]], decimals=1)
                   for k in schema.KPIS],
        description="Оценки модели в реальном времени (симулятор). Оси графиков ниже фиксированы."))
    power_sql = ("SELECT\n"
                 f"  max(value_num) FILTER (WHERE feature = 'power_kw') AS \"power_kw\",\n"
                 f"  max(value_num) FILTER (WHERE feature = 'power_cap_kw') AS \"power_cap_kw\"\n"
                 f"FROM telemetry_latest\nWHERE thing_id = '{tid('power-bus')}'")
    panels.append(stat(
        5, "Мощность фабрики" + SIM, grid(16, 13, 8, 5), [target(power_sql, fmt="table")],
        unit=UNIT_RU["kW"], decimals=0,
        overrides=[override("power_kw", displayName="Потребление"),
                   override("power_cap_kw", displayName="Лимит", color=fixed(OCHRE))],
        description="Потребление шины электропитания и действующий лимит мощности (сценарий −12 %)."))

    # --- KPI trajectories on the fixed schema axes ------------------------------------------
    y = 18
    kpi_titles = {"recovery_pct": "Извлечение, %", "p80_um": "Крупность P80, мкм",
                  "specific_energy_kwh_t": "Удельная энергия, кВт·ч/т"}
    for i, (key, (twin, feat, unit, axis, *_r)) in enumerate(schema.KPIS.items()):
        targets = [target(series_sql(twin, feat, "Оценка модели"))]
        overrides = []
        if key == "p80_um":
            targets.append(target(series_sql("circuit-comminution", "target_p80_um", "Цель"), "B"))
            targets.append(target(series_sql("cyclone-01", "lab_p80_um", "Лаборатория"), "C"))
            overrides = [override("Цель", color=fixed(INK3), custom__lineStyle={"fill": "dash", "dash": [4, 3]}),
                         override("Лаборатория", color=fixed(OCHRE), custom__drawStyle="points",
                                  custom__pointSize=7)]
        panels.append(timeseries(10 + i, kpi_titles[key] + SIM, grid(8 * i, y, 8, 8), targets, UNIT_RU[unit],
                                 axis=axis, overrides=overrides, color=TEAL))

    # --- power and pump health --------------------------------------------------------------
    y += 8
    panels.append(timeseries(
        20, "Мощность и лимит, кВт" + SIM, grid(0, y, 12, 8),
        [target(series_sql("power-bus", "power_kw", "Потребление")),
         target(series_sql("power-bus", "power_cap_kw", "Лимит"), "B")],
        UNIT_RU["kW"], color=INK,
        overrides=[override("Лимит", color=fixed(OCHRE), custom__lineStyle={"fill": "dash", "dash": [4, 3]})],
        description="В сценарии «Мощность −12%» контроллер в AUTO удерживает потребление под лимитом."))
    panels.append(timeseries(
        21, "Шламовый насос: вибрация и температура подшипника" + SIM, grid(12, y, 12, 8),
        [target(series_sql("pump-01", "pump_vib_mm_s", "Вибрация")),
         target(series_sql("pump-01", "bearing_temp_c", "Температура подшипника"), "B")],
        UNIT_RU["mm/s"], axis=(0, 10), color=INK,
        ts_thresholds=thresholds((None, "transparent"), (vib_1, OCHRE), (vib_2, COPPER)),
        overrides=[override("Температура подшипника", unit="celsius", min=20, max=100,
                            color=fixed(COPPER_METAL), custom__axisPlacement="right")],
        description=(f"Пороги ограничения скорости насоса в Safety Gate: {vib_1} и {vib_2} мм/с "
                     f"(пунктир), {schema.PUMP_DERATE_RULES[2][3]:.0f} °C по температуре.")))

    # --- setpoints vs process values -------------------------------------------------------
    y += 8
    sp_titles = {
        "conveyor-01.feed_rate_sp_tph": "Питание мельницы, т/ч",
        "mill-01.water_sp_m3h": "Вода в мельницу, м³/ч",
        "pump-01.speed_sp_rpm": "Скорость насоса, об/мин",
        "doser-01.collector_sp_gpt": "Расход собирателя, г/т",
        "flotation-01.air_sp_m3h": "Воздух во флотацию, м³/ч",
    }
    layout = [(0, 8), (8, 8), (16, 8), (0, 12), (12, 12)]
    for i, s in enumerate(schema.SETPOINTS):
        x, w = layout[i]
        row_y = y if i < 3 else y + 8
        pv = schema.SETPOINT_PV[s.key]
        panels.append(timeseries(
            30 + i, sp_titles[s.key] + SIM, grid(x, row_y, w, 8),
            [target(series_sql(s.twin, pv, "Факт")), target(series_sql(s.twin, s.field, "Уставка"), "B")],
            UNIT_RU[s.unit], axis=(s.min, s.max), color=INK,
            overrides=[override("Уставка", color=fixed(TEAL), custom__lineStyle={"fill": "dash", "dash": [4, 3]})],
            description=(f"Ось = допустимый диапазон Safety Gate {s.min:g}–{s.max:g}; "
                         f"шаг одной команды не больше {s.max_step:g}.")))

    # --- mode timeline and lab assay --------------------------------------------------------
    y += 16
    mode_sql = (
        "SELECT time, value_str AS \"Режим\" FROM (\n"
        "  SELECT time, value_str, lag(value_str) OVER (ORDER BY time) AS prev FROM telemetry\n"
        f"  WHERE thing_id = '{tid('mpc-controller-01')}' AND feature = 'control_mode' AND $__timeFilter(time)\n"
        ") s WHERE prev IS DISTINCT FROM value_str ORDER BY time")
    kill_sql = (
        "SELECT time, CASE WHEN v THEN 'Включён' ELSE 'Отключён' END AS \"Аварийный стоп\" FROM (\n"
        f"  SELECT time, {BOOL_SQL} AS v,\n"
        f"    lag({BOOL_SQL}) OVER (ORDER BY time) AS prev FROM telemetry\n"
        f"  WHERE thing_id = '{tid('mpc-controller-01')}' AND feature = 'kill_switch_engaged'"
        " AND $__timeFilter(time)\n) s WHERE prev IS DISTINCT FROM v ORDER BY time")
    panels.append({
        "id": 40, "type": "state-timeline", "title": "Режим управления и аварийный стоп", "gridPos": grid(0, y, 12, 6),
        "datasource": DS, "targets": [target(mode_sql, "A", "table"), target(kill_sql, "B", "table")],
        "fieldConfig": {"defaults": {
            "color": {"mode": "thresholds"}, "thresholds": thresholds((None, INK3)),
            "custom": {"fillOpacity": 80, "lineWidth": 0},
            "mappings": [value_map(("MONITOR", "MONITOR", INK3), ("ADVISORY", "ADVISORY", OCHRE),
                                   ("AUTO", "AUTO", TEAL), ("Отключён", "Отключён", "#d8d2c5"),
                                   ("Включён", "Включён", COPPER))]}, "overrides": []},
        "options": {"showValue": "auto", "mergeValues": True, "alignValue": "left", "rowHeight": 0.8,
                    "legend": {"showLegend": False}},
    })
    panels.append(timeseries(
        41, "Твёрдость руды: модель и лаборатория, кВт·ч/т" + SIM, grid(12, y, 12, 6),
        [target(series_sql("ore-blend-current", "bond_wi_kwh_t", "Модель (Bond Wi)")),
         target(series_sql("ore-blend-current", "lab_bond_wi_kwh_t", "Лаборатория"), "B")],
        UNIT_RU["kWh/t"], axis=(12.0, 18.0), color=INK,
        overrides=[override("Лаборатория", color=fixed(OCHRE), custom__drawStyle="points", custom__pointSize=7)],
        description="Лабораторные пробы приходят с задержкой; сценарий «Руда +25%» поднимает Bond Wi."))

    # --- selected twin ----------------------------------------------------------------------
    y += 6
    panels.append(timeseries(
        50, "Выбранный двойник: телеметрия" + SIM, grid(0, y, 16, 9),
        [target("SELECT $__timeGroupAlias(time, $__interval), feature AS metric, avg(value_num) AS value\n"
                "FROM telemetry\nWHERE thing_id = ${thing:sqlstring} AND value_num IS NOT NULL"
                " AND $__timeFilter(time)\nGROUP BY 1, 2 ORDER BY 1")],
        "none", color=INK,
        description="Все числовые признаки двойника, выбранного щелчком в 3D-сцене или в списке «Двойник»."))
    panels[-1]["fieldConfig"]["defaults"]["color"] = {"mode": "palette-classic"}
    panels.append({
        "id": 51, "type": "table", "title": "Выбранный двойник: последние значения", "gridPos": grid(16, y, 8, 9),
        "datasource": DS,
        "targets": [target(
            "SELECT feature AS \"Признак\",\n"
            "  COALESCE(round(value_num::numeric, 2)::text, value_str, value_bool::text) AS \"Значение\",\n"
            "  unit AS \"Ед.\", time AS \"Время\"\n"
            "FROM telemetry_latest\nWHERE thing_id = ${thing:sqlstring}\nORDER BY feature", fmt="table")],
        "fieldConfig": {"defaults": {"custom": {"align": "auto", "cellOptions": {"type": "auto"}}}, "overrides": []},
        "options": {"showHeader": True, "cellHeight": "sm", "footer": {"show": False}},
    })

    return {
        "uid": DASHBOARD_UID,
        "title": "Шатыркуль — цифровой двойник обогатительной фабрики",
        "description": ("Шатыркульская обогатительная фабрика: симулятор процесса (СИМ) на платформе OpenEgiz. "
                        "Архитектура по ISO 23247: OPC UA → Safety Gate → Eclipse Ditto → TimescaleDB. "
                        "Все числа — данные симулятора, не показатели фабрики."),
        "tags": ["OpenEgiz", "example", "kazakhmys", "shatyrkul", "3D Scene"],
        "timezone": "browser",
        "schemaVersion": 41,
        "version": 1,
        "editable": True,
        "graphTooltip": 1,
        "refresh": "5s",
        "time": {"from": "now-15m", "to": "now"},
        "links": [{"title": "Двойники OpenEgiz", "type": "link", "url": "/a/openegiz-app/twins",
                   "targetBlank": False, "icon": "apps", "tooltip": "Открыть двойники в приложении OpenEgiz"}],
        "templating": {"list": [{
            "name": "thing", "label": "Двойник", "type": "custom",
            "query": ",".join(schema.TWIN_IDS),
            "current": {"text": tid("pump-01"), "value": tid("pump-01")},
            "options": [{"text": t, "value": t, "selected": t == tid("pump-01")} for t in schema.TWIN_IDS],
            "multi": False, "includeAll": False, "hide": 0,
        }]},
        "panels": panels,
    }


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="Generate the Shatyrkul Grafana dashboard")
    ap.add_argument("--out", type=Path, default=DEFAULT_OUT)
    args = ap.parse_args(argv)
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(build(), ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"wrote {args.out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
