"""Offline EN / KZ / RU trilingual localization completeness tests for the OpenEgiz Hydro Portal."""

from __future__ import annotations

import json
import re
import unittest
from pathlib import Path

STATIC_DIR = Path(__file__).resolve().parent.parent / "portal" / "static"
I18N_DIR = STATIC_DIR / "i18n"
EN_PATH = I18N_DIR / "en.json"
KZ_PATH = I18N_DIR / "kz.json"
RU_PATH = I18N_DIR / "ru.json"

CYRILLIC_RE = re.compile(r"[\u0400-\u04FF]")
PLACEHOLDER_RE = re.compile(r"\{[a-zA-Z0-9_]+\}")
HTML_I18N_RE = re.compile(r'data-i18n(?:-[a-z]+)?="([a-zA-Z0-9_.-]+)"')
JS_T_CALL_RE = re.compile(r"""\bt\(\s*['"]([a-zA-Z0-9_.-]+)['"]""")
JS_KEY_PROP_RE = re.compile(r"""(?:titleKey|bodyKey|noteKey)\s*:\s*['"]([a-zA-Z0-9_.-]+)['"]""")

# Keys whose display string is an international unit/acronym/brand shared across EN / KZ / RU
SHARED_SYMBOL_KEYS = {
    "app.brand",
    "lang.en",
    "lang.kz",
    "lang.ru",
    "unit.mw",
    "unit.m",
    "unit.km",
    "unit.m3s",
    "unit.usd_mwh",
    "unit.usd_kw",
    "unit.percent",
    "camera.mode_2d",
    "camera.mode_3d",
    "turbine.pelton",
    "turbine.turgo",
    "turbine.francis",
    "turbine.kaplan",
    "status.missing",
    "filter.export_csv",
    "filter.export_geojson",
}


class TestHydroPortalI18n(unittest.TestCase):
    def _load_catalogs(self) -> tuple[dict[str, str], dict[str, str], dict[str, str]]:
        for label, path in (("EN", EN_PATH), ("KZ", KZ_PATH), ("RU", RU_PATH)):
            self.assertTrue(path.is_file(), f"Missing {label} catalog: {path}")
        en = json.loads(EN_PATH.read_text(encoding="utf-8"))
        kz = json.loads(KZ_PATH.read_text(encoding="utf-8"))
        ru = json.loads(RU_PATH.read_text(encoding="utf-8"))
        self.assertIsInstance(en, dict)
        self.assertIsInstance(kz, dict)
        self.assertIsInstance(ru, dict)
        return en, kz, ru

    def test_exact_en_kz_ru_key_parity_and_placeholders(self) -> None:
        en, kz, ru = self._load_catalogs()
        self.assertGreaterEqual(len(en), 60, "Expected comprehensive UI translation catalog")
        self.assertEqual(
            set(en.keys()),
            set(kz.keys()),
            f"Key mismatch EN-KZ={set(en) - set(kz)}, KZ-EN={set(kz) - set(en)}",
        )
        self.assertEqual(
            set(en.keys()),
            set(ru.keys()),
            f"Key mismatch EN-RU={set(en) - set(ru)}, RU-EN={set(ru) - set(en)}",
        )

        for key, en_val in en.items():
            kz_val = kz[key]
            ru_val = ru[key]
            for lang, val in (("EN", en_val), ("KZ", kz_val), ("RU", ru_val)):
                self.assertIsInstance(val, str, f"Non-string {lang} value for '{key}'")
                self.assertTrue(val.strip(), f"Empty {lang} value for key '{key}'")
                self.assertNotEqual(val.strip(), key, f"Raw key leaked in {lang}: '{key}'")

            en_ph = set(PLACEHOLDER_RE.findall(en_val))
            self.assertEqual(
                en_ph,
                set(PLACEHOLDER_RE.findall(kz_val)),
                f"Placeholder mismatch for key '{key}': EN={en_val!r} KZ={kz_val!r}",
            )
            self.assertEqual(
                en_ph,
                set(PLACEHOLDER_RE.findall(ru_val)),
                f"Placeholder mismatch for key '{key}': EN={en_val!r} RU={ru_val!r}",
            )

            if key not in SHARED_SYMBOL_KEYS:
                self.assertTrue(
                    CYRILLIC_RE.search(kz_val),
                    f"Expected natural Kazakh Cyrillic text for '{key}', got {kz_val!r}",
                )
                self.assertTrue(
                    CYRILLIC_RE.search(ru_val),
                    f"Expected natural Russian Cyrillic text for '{key}', got {ru_val!r}",
                )

    def test_every_ui_key_in_html_and_js_exists_in_en_kz_ru(self) -> None:
        en, kz, ru = self._load_catalogs()
        index_html = STATIC_DIR / "index.html"
        self.assertTrue(index_html.is_file(), f"Missing frontend entrypoint: {index_html}")

        referenced_keys: set[str] = set()
        referenced_keys.update(HTML_I18N_RE.findall(index_html.read_text(encoding="utf-8")))

        js_dir = STATIC_DIR / "js"
        if js_dir.is_dir():
            for js_file in sorted(js_dir.glob("*.js")):
                src = js_file.read_text(encoding="utf-8")
                referenced_keys.update(JS_T_CALL_RE.findall(src))
                referenced_keys.update(JS_KEY_PROP_RE.findall(src))

        self.assertGreater(len(referenced_keys), 20, "Expected UI to reference i18n keys")
        for lang, catalog in (("en.json", en), ("kz.json", kz), ("ru.json", ru)):
            missing = sorted(referenced_keys - set(catalog.keys()))
            self.assertEqual(missing, [], f"UI keys missing in {lang}: {missing}")


if __name__ == "__main__":
    unittest.main()
