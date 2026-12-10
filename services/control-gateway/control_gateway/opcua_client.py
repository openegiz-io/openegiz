"""OPC UA client abstraction built on `asyncua`."""

from __future__ import annotations

import asyncio
import logging
from datetime import datetime, timezone
from typing import Any, Protocol

from .models import OpcUaReading, utc_iso

log = logging.getLogger("control-gateway.opcua")


class OpcUaBackend(Protocol):
    @property
    def connected(self) -> bool: ...

    async def connect(self) -> None: ...

    async def disconnect(self) -> None: ...

    async def read_node(self, node_id: str) -> OpcUaReading: ...

    async def write_node(self, node_id: str, value: float, data_type: str = "Double") -> None: ...


def _coerce_variant(value: float, data_type: str) -> Any:
    from asyncua import ua

    dtype_map = {
        "Double": (ua.VariantType.Double, float),
        "Float": (ua.VariantType.Float, float),
        "Int32": (ua.VariantType.Int32, int),
        "Int64": (ua.VariantType.Int64, int),
        "UInt32": (ua.VariantType.UInt32, int),
        "Boolean": (ua.VariantType.Boolean, bool),
    }
    variant_type, caster = dtype_map.get(data_type, (ua.VariantType.Double, float))
    return ua.DataValue(ua.Variant(caster(value), variant_type))


def _format_ts(ts: Any) -> str | None:
    if ts is None:
        return None
    if isinstance(ts, datetime):
        if ts.tzinfo is None:
            ts = ts.replace(tzinfo=timezone.utc)
        return utc_iso(ts)
    return str(ts)


class AsyncuaOpcUaClient:
    """Managed asyncua OPC UA client with lazy reconnect on read/write."""

    def __init__(self, endpoint: str, timeout: float = 5.0) -> None:
        self._endpoint = endpoint
        self._timeout = timeout
        self._client: Any = None
        self._connected = False
        self._lock = asyncio.Lock()

    @property
    def connected(self) -> bool:
        return self._connected

    async def connect(self) -> None:
        from asyncua import Client

        async with self._lock:
            if self._connected and self._client is not None:
                return
            client = Client(url=self._endpoint, timeout=self._timeout)
            await client.connect()
            self._client = client
            self._connected = True
            log.info("Connected to OPC UA endpoint %s", self._endpoint)

    async def disconnect(self) -> None:
        async with self._lock:
            if self._client is not None:
                try:
                    await self._client.disconnect()
                except Exception as exc:
                    log.debug("Ignoring OPC UA disconnect error: %s", exc)
                finally:
                    self._client = None
                    self._connected = False

    async def _ensure_connected(self) -> Any:
        if not self._connected or self._client is None:
            await self.connect()
        return self._client

    async def read_node(self, node_id: str) -> OpcUaReading:
        try:
            client = await self._ensure_connected()
            node = client.get_node(node_id)
            dv = await node.read_data_value()
            status_code = dv.StatusCode
            status_name = getattr(status_code, "name", str(status_code))
            is_good = bool(status_code.is_good()) if hasattr(status_code, "is_good") else "Good" in status_name
            quality = "GOOD" if is_good else "BAD"
            return OpcUaReading(
                node_id=node_id,
                value=dv.Value.Value if dv.Value is not None else None,
                source_timestamp=_format_ts(dv.SourceTimestamp),
                server_timestamp=_format_ts(dv.ServerTimestamp),
                quality=quality,
                status_code=status_name,
            )
        except Exception:
            await self.disconnect()
            raise

    async def write_node(self, node_id: str, value: float, data_type: str = "Double") -> None:
        try:
            client = await self._ensure_connected()
            node = client.get_node(node_id)
            dv = _coerce_variant(value, data_type)
            await node.write_value(dv)
        except Exception:
            await self.disconnect()
            raise
