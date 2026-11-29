# syntax=docker/dockerfile:1

# OpenEgiz Plugin Bundle init container (issue #72, ADR-0005).
#
# Delivers the two Grafana plugins (`ertis-opentwins-app` built from first-party
# monorepo TypeScript/React source in plugins/grafana-app/, and
# `ertis-unity-panel` from vendor/grafana-plugins/ertis-unity-panel.zip) into
# the Grafana plugins volume: the entrypoint installs both into PLUGINS_DIR and
# exits 0. Compose and Helm run it as a one-shot init container; no plugin bytes
# are downloaded at deploy time.
#
# Multi-arch: the frontend webpack build produces platform-independent static
# assets on $BUILDPLATFORM (fast, no QEMU emulation needed for Node/webpack),
# and the final busybox runtime stage builds natively for linux/amd64 and
# linux/arm64 (`docker buildx build --platform linux/amd64,linux/arm64`).

FROM --platform=$BUILDPLATFORM docker.io/library/node:22-alpine AS builder
WORKDIR /src
COPY plugins/grafana-app/package.json plugins/grafana-app/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY plugins/grafana-app/ ./
RUN npm run typecheck && npm run build

FROM docker.io/library/busybox:1.38
LABEL org.opencontainers.image.title="openegiz-grafana-plugins" \
      org.opencontainers.image.description="OpenEgiz Grafana Plugin Bundle init container" \
      org.opencontainers.image.source="https://github.com/openegiz-io/openegiz"
COPY --from=builder /src/dist /bundle/ertis-opentwins-app
COPY vendor/grafana-plugins/ertis-unity-panel.zip /bundle/ertis-unity-panel.zip
COPY packaging/grafana-plugins/install-plugins.sh /usr/local/bin/install-plugins
ENV PLUGINS_DIR=/plugins
ENTRYPOINT ["/bin/sh", "/usr/local/bin/install-plugins"]
