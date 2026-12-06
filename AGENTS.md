# Repository Agent Guidelines

## Navigation

- **Grafana plugins (first-party TS/Go):** `plugins/grafana-app/` (`openegiz-app`, identity proxy, EN/RU/KK localization) and `plugins/gltf-panel/` (3D Scene panel).
- **Backend & SDK:** `services/extended-api/` (Node/TS API + OIDC middleware) and `sdk/` (Python SDK).
- **Deployment & infrastructure:** `deploy/compose/` (Docker Compose + OIDC/prod overlays), `charts/openegiz/` (Helm chart), `examples/` (reference twins/simulators), `scripts/` (smoke, lint, hygiene), `docs/` (`docs/adr/`, `docs/kubernetes.md`).
- **Verification (single source of truth in `Makefile` and `.github/workflows/ci.yml`):**
  - Static checks & plugin build/i18n/tests: `make lint` (fast subset enforced by `.git/hooks/pre-commit`).
  - Live stack smoke & API/UI E2E: `make up && make smoke`, `make test-extended-api`, `make e2e-ui`.

## Agent skills

### Issue tracker

Issues and specs are tracked as GitHub issues in `openegiz-io/openegiz` via `gh`. See `docs/agents/issue-tracker.md`.

### Triage labels

Uses the five default triage labels (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context repo (`GLOSSARY.md` and `docs/adr/` at the repo root). See `docs/agents/domain.md`.
