"""Unit and HTTP API tests for decoupled OSM siting context, full export, and grid-aware What-If."""

from __future__ import annotations

import csv
import io
import json
import sqlite3
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from pathlib import Path

from examples.hydro.pipeline.build import DEFAULT_FIXTURE_PATH, build_catalog_from_fixture
from examples.hydro.pipeline.context_osm import (
    DEFAULT_CONTEXT_FIXTURE_PATH,
    OSM_ATTRIBUTION,
    OSM_LICENSE,
    assemble_multipolygon_rings,
    build_context_from_fixture,
    classify_protected_status,
    corridor_to_multipolygon_distance_km,
    is_hv_power_line,
    is_mapped_substation,
    is_protected_area,
    multipolygon_rings_to_wkt,
    parse_max_voltage_kv,
    parse_wkt_multipolygon,
)
from examples.hydro.pipeline.economics import GRID_COST_USD_PER_KM
from examples.hydro.pipeline.hydrograph import compute_whatif_prefeasibility
from examples.hydro.portal.loader import POSTGIS_SCHEMA_SQL
from examples.hydro.portal.repository import SqliteHydroRepository
from examples.hydro.portal.server import create_stdlib_server


class TestOsmContextParsingAndGeometry(unittest.TestCase):
    def test_voltage_parsing_and_hv_line_filtering(self) -> None:
        self.assertEqual(parse_max_voltage_kv("220000;110000"), 220)
        self.assertEqual(parse_max_voltage_kv("110000; 500000"), 500)
        self.assertEqual(parse_max_voltage_kv("1150000"), 1150)
        self.assertEqual(parse_max_voltage_kv("110 kV"), 110)
        self.assertEqual(parse_max_voltage_kv("35000"), 35)
        self.assertIsNone(parse_max_voltage_kv("400"))
        self.assertIsNone(parse_max_voltage_kv(None))

        # Strictly power=line with >=110 kV; minor_line excluded even if tagged 110 kV
        self.assertEqual(is_hv_power_line({"power": "line", "voltage": "220000;110000"}), (True, 220))
        self.assertEqual(is_hv_power_line({"power": "line", "voltage": "110000"}), (True, 110))
        self.assertEqual(is_hv_power_line({"power": "line", "voltage": "35000"}), (False, 35))
        self.assertEqual(is_hv_power_line({"power": "minor_line", "voltage": "110000"}), (False, None))
        self.assertEqual(is_hv_power_line({"power": "line"}), (False, None))

        # Substations: >=110 kV included, <110 kV excluded, untagged named major included, minor_distribution excluded
        self.assertEqual(is_mapped_substation({"power": "substation", "voltage": "220000"}), (True, 220))
        self.assertEqual(is_mapped_substation({"power": "substation", "voltage": "35000"}), (False, 35))
        self.assertEqual(
            is_mapped_substation({"power": "substation", "name": "ПС Алма", "operator": "KEGOC"}),
            (True, None),
        )
        self.assertEqual(
            is_mapped_substation(
                {"power": "substation", "substation": "minor_distribution", "name": "ТП-14"}
            ),
            (False, None),
        )

        # Protected area tags
        self.assertTrue(is_protected_area({"boundary": "national_park"}))
        self.assertTrue(is_protected_area({"boundary": "protected_area"}))
        self.assertTrue(is_protected_area({"leisure": "nature_reserve"}))
        self.assertTrue(is_protected_area({"protect_class": "2"}))
        self.assertFalse(is_protected_area({"landuse": "forest"}))

    def test_multipolygon_inner_hole_preservation_and_three_state_status(self) -> None:
        # Outer square [77.0..78.0, 43.0..44.0] split into 2 open ways (must stitch cleanly)
        outer_seg_1 = [(77.0, 43.0), (78.0, 43.0), (78.0, 44.0)]
        outer_seg_2 = [(78.0, 44.0), (77.0, 44.0), (77.0, 43.0)]
        # Inner hole [77.2..77.8, 43.2..43.8] (roughly 48 km x 66 km hole)
        inner_seg = [
            (77.2, 43.2),
            (77.8, 43.2),
            (77.8, 43.8),
            (77.2, 43.8),
            (77.2, 43.2),
        ]
        polys = assemble_multipolygon_rings([outer_seg_1, outer_seg_2], [inner_seg])
        self.assertEqual(len(polys), 1)
        self.assertEqual(len(polys[0][1]), 1, "Inner ring hole must be preserved inside outer ring")

        wkt = multipolygon_rings_to_wkt(polys)
        self.assertIsNotNone(wkt)
        assert wkt is not None
        parsed = parse_wkt_multipolygon(wkt)
        self.assertEqual(len(parsed), 1)
        self.assertEqual(len(parsed[0][1]), 1)

        # 1. Corridor strictly inside the inner hole center (far from edges): MUST NOT be overlap!
        hole_center_corridor = [[(77.49, 43.49), (77.51, 43.51)]]
        ov_hole, dist_hole = corridor_to_multipolygon_distance_km(hole_center_corridor, parsed)
        self.assertFalse(ov_hole, "Corridor strictly inside polygon hole must NOT be marked overlap")
        self.assertGreater(dist_hole, 5.0)
        self.assertEqual(classify_protected_status(ov_hole, dist_hole), "no_mapped_area")

        # 2. Corridor inside the inner hole, 2 km from inner edge: within_5km, NOT overlap!
        hole_near_edge_corridor = [[(77.22, 43.50), (77.24, 43.50)]]
        ov_near_hole, dist_near_hole = corridor_to_multipolygon_distance_km(
            hole_near_edge_corridor, parsed
        )
        self.assertFalse(ov_near_hole)
        self.assertLessEqual(dist_near_hole, 5.0)
        self.assertEqual(classify_protected_status(ov_near_hole, dist_near_hole), "within_5km")

        # 3. Corridor inside the solid ring between outer and inner boundary: overlap!
        ring_band_corridor = [[(77.05, 43.50), (77.12, 43.50)]]
        ov_band, dist_band = corridor_to_multipolygon_distance_km(ring_band_corridor, parsed)
        self.assertTrue(ov_band)
        self.assertEqual(dist_band, 0.0)
        self.assertEqual(classify_protected_status(ov_band, dist_band), "overlap")

        # 4. Corridor outside outer boundary within 5 km -> within_5km
        outside_near_corridor = [[(76.98, 43.50), (76.97, 43.50)]]
        ov_out_near, dist_out_near = corridor_to_multipolygon_distance_km(
            outside_near_corridor, parsed
        )
        self.assertFalse(ov_out_near)
        self.assertLessEqual(dist_out_near, 5.0)
        self.assertEqual(classify_protected_status(ov_out_near, dist_out_near), "within_5km")

        # 5. Corridor outside > 5 km -> no_mapped_area
        far_corridor = [[(76.50, 43.50), (76.55, 43.50)]]
        ov_far, dist_far = corridor_to_multipolygon_distance_km(far_corridor, parsed)
        self.assertFalse(ov_far)
        self.assertGreater(dist_far, 5.0)
        self.assertEqual(classify_protected_status(ov_far, dist_far), "no_mapped_area")

    def test_postgis_schema_includes_decoupled_context_tables_and_mvt_functions(self) -> None:
        ddl = POSTGIS_SCHEMA_SQL.lower()
        for table in (
            "ctx_metadata",
            "ctx_grid_hv_lines",
            "ctx_grid_substations",
            "ctx_protected_areas",
            "site_siting_context",
        ):
            self.assertIn(f"create table if not exists {table}", ddl)
        for fn in (
            "mvt_ctx_grid_hv_lines",
            "mvt_ctx_grid_substations",
            "mvt_ctx_protected_areas",
        ):
            self.assertIn(f"create or replace function public.{fn}", ddl)


class TestSitingContextApiExportAndWhatIf(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls._tmpdir = tempfile.TemporaryDirectory()
        tmp = Path(cls._tmpdir.name)
        cls.catalog_path = tmp / "catalog.sqlite"
        cls.context_path = tmp / "context_osm.sqlite"
        build_catalog_from_fixture(DEFAULT_FIXTURE_PATH, cls.catalog_path)
        build_context_from_fixture(DEFAULT_CONTEXT_FIXTURE_PATH, cls.context_path)

        cls.repo = SqliteHydroRepository(cls.catalog_path, context_sqlite_path=cls.context_path)
        cls.server = create_stdlib_server(host="127.0.0.1", port=0, repo=cls.repo)
        cls.base_url = f"http://127.0.0.1:{cls.server.server_port}"
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls) -> None:
        cls.server.shutdown()
        cls.server.server_close()
        cls._tmpdir.cleanup()

    def _get(self, path: str) -> tuple[int, dict[str, str], bytes]:
        try:
            with urllib.request.urlopen(f"{self.base_url}{path}", timeout=10) as resp:
                return resp.status, dict(resp.headers.items()), resp.read()
        except urllib.error.HTTPError as exc:
            return exc.code, dict(exc.headers.items()), exc.read()

    def _get_json(self, path: str) -> tuple[int, dict]:
        status, _, raw = self._get(path)
        return status, json.loads(raw.decode("utf-8"))

    def test_summary_filters_sort_passport_and_context_geojson(self) -> None:
        st, summary = self._get_json("/api/summary")
        self.assertEqual(st, 200)
        self.assertTrue(summary["siting_context"]["available"])
        self.assertEqual(summary["siting_context"]["license"], OSM_LICENSE)
        self.assertEqual(summary["siting_context"]["attribution"], OSM_ATTRIBUTION)
        self.assertEqual(summary["siting_context"]["counts"]["hv_lines"], 2)
        self.assertEqual(summary["siting_context"]["counts"]["protected_areas"], 2)

        # List sites with sorting & siting context fields
        st, all_sites = self._get_json("/api/sites?profile=max_sustainable_energy&sort_by=grid_asc")
        self.assertEqual(st, 200)
        self.assertTrue(all_sites["siting_context_available"])
        self.assertEqual(all_sites["sort_by"], "grid_asc")
        dists = [s["dist_hv_line_km"] for s in all_sites["sites"]]
        self.assertTrue(all(d is not None for d in dists))
        self.assertEqual(dists, sorted(dists))

        # Protected filter: fixture has Ili site inside inner hole (not overlap) & Irtysh inside solid polygon (overlap)
        st, no_ov = self._get_json(
            "/api/sites?profile=max_sustainable_energy&protected_filter=exclude_overlap"
        )
        self.assertEqual(st, 200)
        self.assertTrue(all(s["protected_status"] != "overlap" for s in no_ov["sites"]))
        self.assertLess(no_ov["total_matching"], all_sites["total_matching"])

        # Grid distance filter
        st, near_grid = self._get_json(
            "/api/sites?profile=max_sustainable_energy&max_grid_km=5"
        )
        self.assertEqual(st, 200)
        for s in near_grid["sites"]:
            self.assertLessEqual(s["dist_hv_line_km"], 5.0)

        # Invalid filter values -> 400
        st_bad_pa, _ = self._get_json("/api/sites?protected_filter=bogus")
        self.assertEqual(st_bad_pa, 400)
        st_bad_sort, _ = self._get_json("/api/sites?sort_by=bogus")
        self.assertEqual(st_bad_sort, 400)

        # Passport siting_context & Open in OSM link
        site_id = all_sites["sites"][0]["site_id"]
        st_p, passport = self._get_json(f"/api/sites/{site_id}")
        self.assertEqual(st_p, 200)
        sc = passport["siting_context"]
        self.assertTrue(sc["available"])
        self.assertIsNotNone(sc["dist_hv_line_km"])
        self.assertIsNotNone(sc["nearest_hv_voltage_kv"])
        self.assertIsNotNone(sc["dist_substation_km"])
        self.assertIn(sc["protected_status"], ("overlap", "within_5km", "no_mapped_area"))
        self.assertEqual(sc["attribution"], OSM_ATTRIBUTION)
        self.assertTrue(sc["osm_url"].startswith("https://www.openstreetmap.org/"))

        # OSM GeoJSON layers (protected areas preserve inner ring in GeoJSON coordinates)
        st_hv, hv_fc = self._get_json("/api/geojson/ctx_grid_hv_lines")
        self.assertEqual(st_hv, 200)
        self.assertEqual(len(hv_fc["features"]), 2)
        st_sub, sub_fc = self._get_json("/api/geojson/ctx_grid_substations")
        self.assertEqual(st_sub, 200)
        self.assertEqual(len(sub_fc["features"]), 2)
        st_pa, pa_fc = self._get_json("/api/geojson/ctx_protected_areas")
        self.assertEqual(st_pa, 200)
        self.assertEqual(len(pa_fc["features"]), 2)
        hole_feat = next(f for f in pa_fc["features"] if f["properties"]["osm_id"] == "relation/300001")
        self.assertEqual(hole_feat["geometry"]["type"], "MultiPolygon")
        self.assertEqual(len(hole_feat["geometry"]["coordinates"][0]), 2, "GeoJSON must retain inner ring")

    def test_opt_in_mapped_grid_distance_whatif(self) -> None:
        st, sites = self._get_json("/api/sites?profile=max_sustainable_energy")
        self.assertEqual(st, 200)
        site_id = sites["sites"][0]["site_id"]

        st_base, wf_base = self._get_json(f"/api/engineering/whatif?site_id={site_id}")
        self.assertEqual(st_base, 200)
        self.assertFalse(wf_base["inputs"]["use_mapped_grid_distance"])
        self.assertEqual(wf_base["economics"]["grid_distance_source"], "boku_settlement_proxy")
        self.assertEqual(wf_base["economics"]["grid_capex_delta_usd"], 0.0)

        st_map, wf_mapped = self._get_json(
            f"/api/engineering/whatif?site_id={site_id}&use_mapped_grid_distance=true"
        )
        self.assertEqual(st_map, 200)
        self.assertTrue(wf_mapped["inputs"]["use_mapped_grid_distance"])
        self.assertEqual(wf_mapped["economics"]["grid_distance_source"], "osm_hv_line_110kv")

        # Direct unit check of exact delta math: +20 km grid distance => +$1.7M CAPEX => higher LCOE
        base_calc = compute_whatif_prefeasibility(
            power_mw=10.0,
            net_head_m=100.0,
            q_avg_m3s=10.0,
            q_min_m3s=3.0,
            q_max_m3s=25.0,
            svi=1.8,
            q_design_m3s=14.0,
            eco_flow_m3s=2.0,
            dist2population_km=5.0,
            dist_hv_line_km=25.0,
            use_mapped_grid_distance=False,
        )
        mapped_calc = compute_whatif_prefeasibility(
            power_mw=10.0,
            net_head_m=100.0,
            q_avg_m3s=10.0,
            q_min_m3s=3.0,
            q_max_m3s=25.0,
            svi=1.8,
            q_design_m3s=14.0,
            eco_flow_m3s=2.0,
            dist2population_km=5.0,
            dist_hv_line_km=25.0,
            use_mapped_grid_distance=True,
        )
        expected_delta = 20.0 * GRID_COST_USD_PER_KM
        self.assertAlmostEqual(mapped_calc["economics"]["grid_capex_delta_usd"], expected_delta, places=2)
        self.assertAlmostEqual(
            mapped_calc["economics"]["capex_usd"] - base_calc["economics"]["capex_usd"],
            expected_delta,
            places=2,
        )
        self.assertGreater(mapped_calc["economics"]["lcoe_usd_mwh"], base_calc["economics"]["lcoe_usd_mwh"])

    def test_csv_and_geojson_export_provenance_and_over_2000_rows(self) -> None:
        # 1. Filtered export on fixture server
        st_csv, hdrs_csv, raw_csv = self._get(
            "/api/export.csv?profile=max_sustainable_energy&protected_filter=exclude_overlap"
        )
        self.assertEqual(st_csv, 200)
        self.assertIn("text/csv", hdrs_csv.get("Content-Type", ""))
        self.assertIn("openegiz-hydro-sites.csv", hdrs_csv.get("Content-Disposition", ""))
        text_csv = raw_csv.decode("utf-8")
        self.assertIn("CC-BY-4.0", text_csv)
        self.assertIn("ODbL 1.0", text_csv)
        self.assertIn(OSM_ATTRIBUTION, text_csv)
        data_lines = [ln for ln in text_csv.splitlines() if not ln.startswith("#")]
        rows = list(csv.DictReader(io.StringIO("\n".join(data_lines))))
        self.assertGreater(len(rows), 0)
        self.assertTrue(all(r["protected_status"] != "overlap" for r in rows))
        self.assertTrue(all(r["osm_url"].startswith("https://www.openstreetmap.org/") for r in rows))

        st_gj, hdrs_gj, raw_gj = self._get(
            "/api/export.geojson?profile=max_sustainable_energy&protected_filter=exclude_overlap"
        )
        self.assertEqual(st_gj, 200)
        self.assertIn("geo+json", hdrs_gj.get("Content-Type", ""))
        gj = json.loads(raw_gj.decode("utf-8"))
        self.assertEqual(gj["type"], "FeatureCollection")
        self.assertEqual(gj["metadata"]["total_exported"], len(rows))
        self.assertEqual(len(gj["features"]), len(rows))
        self.assertIn("CC-BY-4.0", gj["metadata"]["licenses"]["hydro_catalog"])
        self.assertIn("ODbL 1.0", gj["metadata"]["licenses"]["siting_context"])
        self.assertEqual(gj["metadata"]["osm_extract_date"], "2026-12-02")

        # 2. Verify NO 2,000-row truncation on a 2,300-site catalog
        with tempfile.TemporaryDirectory() as big_tmp:
            big_cat = Path(big_tmp) / "big_catalog.sqlite"
            build_catalog_from_fixture(DEFAULT_FIXTURE_PATH, big_cat)
            conn = sqlite3.connect(big_cat)
            try:
                tpl = conn.execute(
                    "SELECT * FROM candidate_sites WHERE profile='max_sustainable_energy' LIMIT 1"
                ).fetchone()
                assert tpl is not None
                cols = [d[0] for d in conn.execute("SELECT * FROM candidate_sites LIMIT 1").description]
                placeholders = ",".join("?" for _ in cols)
                existing_n = conn.execute(
                    "SELECT COUNT(*) FROM candidate_sites WHERE profile='max_sustainable_energy'"
                ).fetchone()[0]
                needed = 2300 - existing_n
                extra_rows = []
                for i in range(needed):
                    r = list(tpl)
                    r[0] = f"max_sustainable_energy:bulk_{i:05d}"
                    extra_rows.append(tuple(r))
                conn.executemany(
                    f"INSERT INTO candidate_sites ({','.join(cols)}) VALUES ({placeholders})",
                    extra_rows,
                )
                conn.commit()
            finally:
                conn.close()

            big_repo = SqliteHydroRepository(big_cat)
            big_srv = create_stdlib_server("127.0.0.1", 0, repo=big_repo)
            big_thread = threading.Thread(target=big_srv.serve_forever, daemon=True)
            big_thread.start()
            try:
                base = f"http://127.0.0.1:{big_srv.server_port}"
                with urllib.request.urlopen(
                    f"{base}/api/export.csv?profile=max_sustainable_energy", timeout=15
                ) as resp:
                    csv_text = resp.read().decode("utf-8")
                csv_rows = list(
                    csv.DictReader(
                        io.StringIO(
                            "\n".join(ln for ln in csv_text.splitlines() if not ln.startswith("#"))
                        )
                    )
                )
                self.assertEqual(len(csv_rows), 2300, "CSV export must not truncate at 2,000 rows")

                with urllib.request.urlopen(
                    f"{base}/api/export.geojson?profile=max_sustainable_energy", timeout=15
                ) as resp:
                    big_gj = json.loads(resp.read().decode("utf-8"))
                self.assertEqual(big_gj["metadata"]["total_exported"], 2300)
                self.assertEqual(len(big_gj["features"]), 2300, "GeoJSON export must not truncate at 2,000 rows")
            finally:
                big_srv.shutdown()
                big_srv.server_close()


if __name__ == "__main__":
    unittest.main()
