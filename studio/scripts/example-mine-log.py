#!/usr/bin/env python3
"""Emit a synthetic eight-hour truck state history without starting MQTT."""

import csv
from datetime import datetime, timedelta, timezone
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "examples" / "mine"))
from simulator import Mine, NAMESPACE  # noqa: E402


def main():
    origin = datetime(2026, 5, 18, 6, tzinfo=timezone.utc)
    writer = csv.writer(sys.stdout)
    writer.writerow(("time", "thing_id", "feature", "value_str"))
    mine = Mine(seed=42)
    previous = {}
    # Integrate at a fixed one-second step. Emit state changes and a heartbeat
    # so a five-second export cadence cannot hide short queue transitions.
    for seconds in range(8 * 3600 + 1):
        if seconds:
            mine.step(1)
        for truck in mine.trucks:
            if seconds % 5 == 0 or previous.get(truck.name) != truck.state:
                at = (origin + timedelta(seconds=seconds)).isoformat()
                writer.writerow((at, f"{NAMESPACE}:{truck.name}", "state", truck.state))
                previous[truck.name] = truck.state


if __name__ == "__main__":
    main()
