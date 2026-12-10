# OpenEgiz Bidirectional Control Gateway (ISO 23247 Safety Gate overlay).
#
# Multi-arch reproducible build targeting linux/amd64 and linux/arm64 (ADR-0004):
#   docker buildx build --platform linux/amd64,linux/arm64 -t ghcr.io/openegiz-io/control-gateway:dev services/control-gateway

FROM python:3.12.10-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    HTTP_HOST=0.0.0.0 \
    HTTP_PORT=8091 \
    SAFETY_POLICY_PATH=/config/policy.json

WORKDIR /app

COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

COPY control_gateway ./control_gateway
COPY policy.example.json /config/policy.json

USER nobody
EXPOSE 8091
CMD ["python", "-m", "control_gateway.main"]
