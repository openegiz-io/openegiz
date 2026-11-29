#!/bin/sh
# Plugin Bundle init-container entrypoint: install the source-built OpenEgiz
# Grafana app plugin (`openegiz-app`) and the Unity 3D Scene panel
# (`ertis-unity-panel`) into the plugins volume shared with Grafana, then exit 0.
#
# Nothing is downloaded at runtime. The target directory is configurable for
# Helm/Compose volume layouts via PLUGINS_DIR.
set -eu

: "${PLUGINS_DIR:=/plugins}"
mkdir -p "$PLUGINS_DIR"

# 0. v2.0 -> v2.1 upgrade: the app plugin was renamed from `ertis-opentwins-app`
#    to `openegiz-app` (ADR-0006). Remove the stale copy from a reused plugins
#    volume so Grafana does not report it as an unsigned, unknown plugin.
rm -rf "${PLUGINS_DIR:?}/ertis-opentwins-app"

# 1. Source-built OpenEgiz Grafana app plugin (ADR-0005, ADR-0006)
rm -rf "${PLUGINS_DIR:?}/openegiz-app"
cp -r /bundle/openegiz-app "$PLUGINS_DIR/openegiz-app"
test -f "$PLUGINS_DIR/openegiz-app/plugin.json"
echo "installed openegiz-app -> $PLUGINS_DIR/openegiz-app"

# 2. Unity 3D Scene panel plugin (preserved until native glTF panel milestone)
rm -rf "${PLUGINS_DIR:?}/ertis-unity-panel"
unzip -q -o /bundle/ertis-unity-panel.zip -d "$PLUGINS_DIR"
test -f "$PLUGINS_DIR/ertis-unity-panel/plugin.json"
echo "installed ertis-unity-panel -> $PLUGINS_DIR/ertis-unity-panel"

echo "OpenEgiz plugin bundle installed into $PLUGINS_DIR"
