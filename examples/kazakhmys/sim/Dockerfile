# syntax=docker/dockerfile:1
# OpenEgiz x Shatyrkul concentrator simulator (live mode): physics + MPC + OPC UA + MQTT.
#
# Build from the repository root (the context needs examples/kazakhmys and sdk/python;
# BuildKit applies sim/Dockerfile.dockerignore instead of the root .dockerignore):
#   docker buildx build --platform linux/amd64,linux/arm64 \
#     -f examples/kazakhmys/sim/Dockerfile -t openegiz-km/shatyrkul-sim:dev .
#
# Ports (internal network only): 4840 OPC UA, 18093 control HTTP (/health, /snapshot, /scenario).
# One-shot twin setup with the same image:
#   docker run --rm -e DITTO_URL=... -e DITTO_PASSWORD=... <image> python -m kazakhmys.twin.setup_twins

FROM python:3.12.10-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PYTHONPATH=/app \
    OPCUA_PORT=4840 \
    KM_SIM_HTTP_PORT=18093 \
    KM_SIM_WORKERS=mpc,diagnostics

WORKDIR /app

COPY examples/kazakhmys/sim/requirements.txt /tmp/requirements.txt
RUN pip install --no-cache-dir -r /tmp/requirements.txt && rm /tmp/requirements.txt

COPY sdk/python /opt/openegiz-sdk
RUN pip install --no-cache-dir --no-deps /opt/openegiz-sdk

COPY examples/kazakhmys/__init__.py /app/kazakhmys/__init__.py
COPY examples/kazakhmys/policy.shatyrkul.json /app/kazakhmys/policy.shatyrkul.json
COPY examples/kazakhmys/common /app/kazakhmys/common
COPY examples/kazakhmys/sim /app/kazakhmys/sim
COPY examples/kazakhmys/twin /app/kazakhmys/twin
# Contract §3.7 Digital Thread write rules (ThreadWriter), shared with the portal.
COPY examples/kazakhmys/portal/ledger.py /app/kazakhmys/portal/ledger.py

# Import once at build time: fails the build on a broken module, warms the bytecode-free import.
RUN python -c "import kazakhmys.sim.engine, kazakhmys.sim.opcua_sim, kazakhmys.sim.mpc_worker, kazakhmys.sim.diagnostics_worker, kazakhmys.twin.setup_twins"

USER nobody
EXPOSE 4840 18093
HEALTHCHECK --interval=15s --timeout=4s --start-period=20s --retries=3 \
  CMD ["python", "-c", "import urllib.request; urllib.request.urlopen('http://127.0.0.1:18093/health', timeout=3)"]
CMD ["python", "-m", "kazakhmys.sim.opcua_sim"]
