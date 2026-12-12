---
status: accepted
---

# Visual Twin Builder and explicit Ditto exchange

## Context

[ADR-0011](0011-studio-workspace.md) defines the local process-analysis workspace, its project file and its separation from the deployed stack. Modelling before data collection requires a project without observed cases. Designing alternative routing requires a model that can generate new traces. Equipment inputs may come from a recorded snapshot, an operator or a deployed Twin.

## Decision

Keep the engineering project in the browser. Store the drawing in a versioned, serializable domain format (`openegiz.twin/1`) with three independent kinds of links. Flow routes cases. Signals carry numeric values. Composition defines an assembly tree. React Flow owns the interactive view. The numerical and routing code operates on plain data, independent of the viewport and the playback clock.

A `graph-1` run evaluates equations and branching rules using bounded numeric expressions. When the drawing describes a process, the engine generates sequential visits, then uses the existing `fifo-1` calendar to schedule shared station capacity. The graph uses separate seeded streams for routing and service variation. A numeric drawing can produce a time series without generating process events. The [modelling guide](../../studio/TWIN_BUILDER.md) specifies the assumptions and bounds.

A project containing a drawing, reusable parts or an executed graph uses `openegiz.studio/2`. Studio still accepts `openegiz.studio/1` projects and leaves their format unchanged until a drawing is stored. Design projects have no log. A graph-generated project holds both the simulated events and a snapshot of the executed drawing. On import, Studio repeats that execution and checks the event sequence, timestamps, resource slots and case identities. Further edits affect a separate draft. A future change in scheduling or expression semantics requires a separate engine identifier and a migration or rejection path.

### Optional online path

This decision extends the file-only boundary of ADR-0011. A user can opt into direct Ditto HTTP API calls for a specific operation. The Studio site and the offline files contain no deployment credentials. Opening a project, simulating it and viewing results remain local operations. The site needs no privileged backend proxy.

- A user enters the endpoint and credentials in a temporary dialog. No model or imported project can select the endpoint, send a request on load or persist authorization data from the dialog.
- Equipment bindings only read snapshots. The user reviews numeric values before applying them locally. A model Twin uses a separate, explicit ID and an existing Policy.
- Initial creation is conditional on absence. An update requires the dedicated model kind and the current entity tag for its single drawing attribute. The client reads the attribute back and checks the result. Other attributes, Policies and equipment features remain outside the update.
- The remote drawing can contain notes, Twin IDs, formula text and snapshots of parameter values. The operator must choose a suitable Policy. Event logs, saved project versions, validation records and the component library are outside the remote payload.

## Consequences

The browser requires direct access and a suitable cross-origin policy for online exchange. An offline user can share a drawing file instead. Model versions are per project, and concurrent updates can require a refresh and manual reconciliation. There is no streaming connection, distributed execution or actuation. The dedicated integration check starts Ditto in a separate Compose project with fresh credentials and storage, then removes that project.
