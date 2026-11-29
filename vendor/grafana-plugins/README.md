# Vendored Grafana Unity 3D Scene panel plugin

As of ADR-0005 (`v2.1`), the OpenEgiz Grafana app plugin (`ertis-opentwins-app`) is owned and built directly from TypeScript/React source in [`plugins/grafana-app/`](../../plugins/grafana-app/). Its legacy vendored zip archive and byte-patching/SRI-rewriting script (`patch-branding.py`) have been retired.

This directory retains only the Unity **3D Scene** panel plugin (`ertis-unity-panel.zip`) until a native glTF/Three.js 3D Scene panel replaces it:

| Path | Contents |
| --- | --- |
| `ertis-unity-panel.zip` | Unity WebGL panel plugin (v1.0.0, derived from `ertis-research/grafana-panel-unity`, Apache-2.0) — packaged into the Plugin Bundle init container by `packaging/grafana-plugins/Dockerfile` |

## Upstream provenance

- Repository: `https://github.com/ertis-research/grafana-panel-unity` (plugin version `1.0.0`, published 2025-01-09)
- SHA-256 (`ertis-unity-panel.zip`): `a9ed72a03557b389a1f364d3fcac4cd3c6ba079e2df6812d79516f1ff1c50c13`
- Attribution: `info.author` (`ERTIS`), `LICENSE`, and upstream links remain intact.
