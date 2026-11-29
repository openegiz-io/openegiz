# Changelog

This file records notable changes to OpenEgiz. It follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Per-User OIDC Auth Mode for the Production Profile in Compose and Helm ([ADR-0009](docs/adr/0009-per-user-oidc-and-ditto-policy-enforcement.md)): Grafana signs users in through an OIDC provider, the new Identity Proxy (a Go backend datasource in the app plugin package) forwards each user's token to Ditto and the Extended API, and Ditto enforces group-based Policies per user. Includes the optional Keycloak Reference IdP, group-based Policy templates, OIDC smoke checks and a two-user browser E2E.
- Extended API OIDC mode (`OIDC_ENABLED`): verifies access tokens against the issuer's keys and calls Ditto with the caller's token.

### Changed

- Ditto Connections (the Connections page and the `dittodevops` proxy route) now require the Grafana Admin role in both Auth Modes; Editors no longer see them.

### Security

- Ditto nginx no longer forwards a client-supplied `x-ditto-pre-authenticated` header from its unauthenticated locations. A crafted path (`..%2F` into `/api/2/connections`) could otherwise reach Ditto as the `ditto` service subject without credentials through the Production Profile's `/ditto/*` route. nginx also rejects that name in query strings and only skips Basic auth for a real `Bearer` scheme. Existing Compose stacks must recreate `ditto-nginx` after upgrading (`up -d --force-recreate ditto-nginx`), because Compose does not restart a container for a changed mounted file.
- Ditto's built-in `google` token issuer is disabled in every profile, so Google-signed tokens no longer authenticate at Ditto.

## [2.0.0] - 2026-11-25

### Added

- Production Profile for Compose with Caddy HTTPS, authenticated MQTT, and an optional MQTTS listener.
- Self-contained Helm v3 chart with TLS Ingress support, externally managed credentials, and persistent storage for 3D Scenes.
- Tag-driven releases with multi-architecture Extended API and Plugin Bundle images and an OCI Helm chart.
- Checksum-verified Offline Bundle export and restore for Docker, containerd, and k3s.
- Example Mine and Example Oven Reference Examples, plus English deployment, security, and migration guides.

### Changed

- Adopted the Extended API into the repository and packaged the Grafana plugins in a reproducible Plugin Bundle.
- Pinned the upgraded stack, including Eclipse Ditto 3.8, MongoDB 8.0, and Grafana 12.
- Changed the Twin Event topic prefix and InfluxDB organization to `openegiz` and the Grafana datasource UID to `openegiz-influxdb`. See the [migration guide](MIGRATION.md) for the v2 breaking changes.

### Removed

- Legacy Helm subcharts, host-specific defaults, and educational material. The [v1 archive](https://github.com/openegiz-io/openegiz-v1-archive/tree/v1.0.4) preserves the historical snapshot.

[Unreleased]: https://github.com/openegiz-io/openegiz/compare/v2.0.0...main
[2.0.0]: https://github.com/openegiz-io/openegiz/releases/tag/v2.0.0
