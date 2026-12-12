# Roadmap

## v2.0.0

- Support a localhost Dev Profile, a TLS-enabled Production Profile, and a self-contained Kubernetes deployment from the same repository.
- Publish multi-architecture first-party images and an OCI Helm chart. Verify Compose on amd64 and arm64 and Helm in kind.
- Provide an [Offline Bundle](https://github.com/openegiz-io/openegiz/issues/44) to archive and restore released deployments without the original registries or Git hosting.

## After v2.0.0

Maintain dependency pins and release checks, address operator feedback from self-hosted deployments, and improve the Reference Examples where they expose gaps in the Telemetry and Twin workflows. Follow [open issues](https://github.com/openegiz-io/openegiz/issues) for scope and status.

## Studio

The [first local workspace](studio/README.md) links process mining, trace replay, line modelling, what-if experiments and follow-up validation. Its reference workflow is a shift at a bakery. The Example Mine also exercises reconstruction of process cases from Twin state history.

[Twin Builder](studio/TWIN_BUILDER.md) adds editable models for routing, queues, sampled equations and equipment assemblies. It can start from a drawing, an event log or numeric properties of a Ditto Twin. Experiments can use a shared drawing and keep observations and results local.

[Continuous simulation](studio/PHYSICS.md) connects a physical model to process analysis. A simulated controller can react to a state, a case can read signals at release, and a threshold can generate an event log. A fit on one part of a measurement series can be checked on the remainder.

The next question for a pilot is how well the predicted trajectories, reconstructed cases and cycle times agree with independent measurements and labelled shifts. Keep the source, model assumptions, intervention and subsequent measurements distinguishable when evaluating that evidence.
