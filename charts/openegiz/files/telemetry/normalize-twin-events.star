# Normalizes Ditto Twin Events into Telemetry records (ADR-0006).
#
# Single source of truth for Docker Compose (mounted from this chart) and the
# Helm chart (ConfigMap via .Files.Get). Input: one metric per MQTT message
# from inputs.mqtt_consumer with data_format = "value" / data_type = "string",
# so the raw Twin Event JSON is in the "value" field. Output: one metric named
# "telemetry" per measured property, written to the `telemetry` hypertable:
#
#   tags:   thing_id, feature, parent (optional), unit (optional)
#   fields: exactly one of value_num (float), value_str (string),
#           value_bool (bool)
#   time:   the Twin Event's timestamp, or the receive time if it has none
#
# Feature naming: the feature's properties.value becomes feature "<feature>";
# any other property becomes "<feature>/<property>" (nested objects keep
# adding "/<key>"). Ditto forbids "/" in feature IDs, so these names never
# collide with a real feature. A sibling "unit" string is the record's unit;
# when the event itself carries none (a merge patch that only sets the value),
# the unit comes from the Twin's current state, which the mosquitto-target
# connection adds to every event as extra.features.<feature>.properties.unit.
# A "timestamp" sibling of "value" is source metadata, not a measurement.
#
# Events that do not touch features (attributes, policy, definition, deletes)
# and live messages/commands produce no records.

load("json.star", "json")
load("time.star", "time")

MEASURED_ACTIONS = ["created", "modified", "merged"]
MAX_DEPTH = 8
MAX_NODES = 2000


def _parent(extra):
    attributes = extra.get("attributes")
    if type(attributes) != "dict":
        return None
    parents = attributes.get("_parents")
    if type(parents) == "string":
        return parents if parents else None
    if type(parents) == "list":
        names = [p for p in parents if type(p) == "string" and p]
        return ",".join(names) if names else None
    if type(parents) == "dict":
        names = sorted([k for k in parents.keys() if k])
        return ",".join(names) if names else None
    return None


def _twin_units(extra):
    units = {}
    features = extra.get("features")
    if type(features) != "dict":
        return units
    for feature, body in features.items():
        if type(body) != "dict" or type(body.get("properties")) != "dict":
            continue
        unit = body["properties"].get("unit")
        if type(unit) == "string" and unit:
            units[feature] = unit
    return units


def _features_from_path(path, value):
    """Return a {featureId: featureJson} map for the event path, or None."""
    segments = [s for s in path.split("/") if s]
    if len(segments) == 0:
        if type(value) != "dict":
            return None
        return value.get("features")
    if segments[0] != "features":
        return None
    if len(segments) == 1:
        return value
    feature = segments[1]
    if len(segments) == 2:
        return {feature: value}
    if segments[2] != "properties":
        # desiredProperties and definition are not Telemetry.
        return None
    nested = value
    for key in reversed(segments[3:]):
        nested = {key: nested}
    return {feature: {"properties": nested}}


def _record(base, feature, unit, value, ts):
    kind = type(value)
    if kind == "NoneType":
        return None
    m = Metric("telemetry")
    m.tags["thing_id"] = base["thing_id"]
    m.tags["feature"] = feature
    if base["parent"]:
        m.tags["parent"] = base["parent"]
    if type(unit) == "string" and unit:
        m.tags["unit"] = unit
    if kind == "bool":
        m.fields["value_bool"] = value
    elif kind == "int" or kind == "float":
        m.fields["value_num"] = float(value)
    elif kind == "string":
        m.fields["value_str"] = value
    else:
        # Arrays (and anything else) keep their JSON text.
        m.fields["value_str"] = json.encode(value)
    m.time = ts
    return m


def _walk(base, feature, properties, ts):
    out = []
    # Starlark has no recursion or while: walk an explicit stack instead.
    stack = [(feature, properties, 0)]
    for _ in range(MAX_NODES):
        if not stack:
            break
        name, node, depth = stack.pop()
        if type(node) != "dict":
            rec = _record(base, name, None, node, ts)
            if rec:
                out.append(rec)
            continue
        unit = node.get("unit")
        if type(unit) != "string" and depth == 0:
            unit = base["units"].get(name)
        if "value" in node:
            inner = node["value"]
            if type(inner) == "dict":
                # An object value (e.g. a position): its keys become
                # "<name>/<key>" records.
                if depth < MAX_DEPTH:
                    stack.append((name, inner, depth + 1))
            else:
                rec = _record(base, name, unit, inner, ts)
                if rec:
                    out.append(rec)
        for key in sorted(node.keys()):
            if key == "value" or (key == "unit" and type(node.get("unit")) == "string"):
                continue
            if key == "timestamp" and "value" in node:
                continue
            if depth < MAX_DEPTH:
                stack.append((name + "/" + key, node[key], depth + 1))
    return out


def apply(metric):
    raw = metric.fields.get("value")
    if type(raw) != "string" or not raw:
        return None
    event = json.decode(raw)
    if type(event) != "dict":
        return None
    topic = event.get("topic")
    if type(topic) != "string":
        return None
    parts = topic.split("/")
    # <namespace>/<name>/things/twin/events/<action>
    if len(parts) != 6 or parts[2] != "things" or parts[3] != "twin" or parts[4] != "events":
        return None
    if parts[5] not in MEASURED_ACTIONS:
        return None

    extra = event.get("extra")
    if type(extra) != "dict":
        extra = {}
    thing_id = extra.get("thingId")
    if type(thing_id) != "string" or not thing_id:
        thing_id = parts[0] + ":" + parts[1]

    path = event.get("path")
    if type(path) != "string":
        return None
    features = _features_from_path(path, event.get("value"))
    if type(features) != "dict":
        return None

    ts = metric.time
    stamp = event.get("timestamp")
    if type(stamp) == "string" and stamp:
        ts = time.parse_time(stamp, format = "2006-01-02T15:04:05.999999999Z07:00").unix_nano

    base = {"thing_id": thing_id, "parent": _parent(extra), "units": _twin_units(extra)}
    out = []
    for feature in sorted(features.keys()):
        body = features[feature]
        if type(body) != "dict":
            continue
        properties = body.get("properties")
        if type(properties) != "dict":
            continue
        out.extend(_walk(base, feature, properties, ts))
    return out
