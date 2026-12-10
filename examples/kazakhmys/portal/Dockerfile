# OpenEgiz x Kazakhmys: Shatyrkul showcase portal (kazakhmys.egiz.net).
#
# Build from the repository root (multi-arch, ADR-0004):
#   docker buildx build --platform linux/amd64,linux/arm64 \
#     -f examples/kazakhmys/portal/Dockerfile -t ghcr.io/openegiz-io/kazakhmys-portal:dev .
# examples/kazakhmys/portal/Dockerfile.dockerignore narrows the build context to what is copied.
#
# Layout: examples/kazakhmys -> /app/kazakhmys, services/control-gateway/control_gateway ->
# /app/control_gateway (standalone mode imports the Stage 2a Safety Gate directly).
# All frontend assets (IBM Plex, three.js r149, MapLibre) are vendored in static/: no CDN at runtime.

FROM python:3.12.10-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PYTHONPATH=/app \
    KM_BACKEND=standalone \
    KM_HOST=0.0.0.0 \
    KM_PORT=8088 \
    KM_POLICY_PATH=/app/kazakhmys/policy.shatyrkul.json

WORKDIR /app

COPY examples/kazakhmys/portal/requirements.txt /tmp/portal-requirements.txt
RUN pip install --no-cache-dir -r /tmp/portal-requirements.txt && rm /tmp/portal-requirements.txt

COPY services/control-gateway/control_gateway /app/control_gateway
COPY examples/kazakhmys/__init__.py examples/kazakhmys/policy.shatyrkul.json /app/kazakhmys/
COPY examples/kazakhmys/common /app/kazakhmys/common
COPY examples/kazakhmys/sim /app/kazakhmys/sim
COPY examples/kazakhmys/portal /app/kazakhmys/portal

USER nobody
EXPOSE 8088

HEALTHCHECK --interval=10s --timeout=5s --start-period=15s --retries=6 \
  CMD ["python", "-c", "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8088/health', timeout=3)"]

CMD ["python", "-m", "kazakhmys.portal.server"]
