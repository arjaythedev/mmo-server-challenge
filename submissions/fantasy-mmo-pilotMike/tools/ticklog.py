#!/usr/bin/env python3
"""Summarize FantasyPilotMike `tick stats` lines.

The server writes one long line per second from `TickTelemetry`. Read it here.
Do not match the line with a single regular expression, and do not match a
sliced prefix of it.

Field shapes that a hand-written expression gets wrong:

- `egress_mb_ms p50=<n> p99=<n> (n=<count>)`. A search for `egress_mb_ms p99=`
  does not match, because `p50` is in between.
- `near_cpu_ms`, `near_cell_cpu_ms`, and `near_held_cpu_ms` are three fields.
  `near_cpu_ms` is the whole near walk. The cell and held numbers are subsets.
- `send_ms p99=<n> (n=<count>)` has the same `(n=)` tail as the mailbox.
- `interest_ms`, `pack_ms`, `step_ms`, and the `*_cpu_ms` values are
  percentiles over the last 512 ticks (~26 s), not the last second. `pairs`
  and `state` are that second's means. `state/pairs` is the ratio.
- `late_ms` p99 of 0 is settled. A 1 on that field is the 512-tick window
  still remembering a slip. Filter with `--late-max`, and do not require the
  printed value to be the integer 0.
- The second where `slot_replace` leaves 0 and `state/pairs` goes to 1 is the
  failed step falling over. Exclude it with `--slot-max 0` when the question
  is the steady pipe. `near_cpu_ms` and `far_cpu_ms` are sums of per-session
  CPU time. They are not wall time.

From `submissions/fantasy-mmo-pilotMike`:

    python3 tools/ticklog.py median tmp/perf/laptop-ci/fantasy-pilotmike-stripe-server.txt \\
        --pairs-min 1.22e7 --pairs-max 1.32e7 --late-max 1 --slot-max 0

    python3 tools/ticklog.py climb tmp/perf/laptop-ci/fantasy-pilotmike-stripe-server.txt \\
        --pairs-min 1.2e7 --late-min 20
"""

from __future__ import annotations

import argparse
import re
import sys
from collections.abc import Iterable, Sequence

# A name, then either percentile slots or one bare value.
# `(?<![A-Za-z0-9_])` keeps `vis_max` from consuming `vis_max_tick`.
TOKEN = re.compile(
    r"(?<![A-Za-z0-9_])"
    r"(?P<key>[A-Za-z][A-Za-z0-9_]*)"
    r"(?: p50=(?P<p50>\d+(?:\.\d+)?))?"
    r"(?: p95=(?P<p95>\d+(?:\.\d+)?))?"
    r"(?: p99=(?P<p99>\d+(?:\.\d+)?))?"
    r"(?:=(?P<val>\d+(?:\.\d+)?))?"
)

# Names the performance notes compare. A tick line that lacks one of these
# is a parse miss, not a zero.
REQUIRED = (
    "step_ms_p50",
    "step_ms_p99",
    "late_ms_p99",
    "interest_ms_p99",
    "pack_ms_p99",
    "near_cell_cpu_ms_p50",
    "near_held_cpu_ms_p50",
    "near_held_cpu_ms_p99",
    "far_cpu_ms_p50",
    "far_cpu_ms_p99",
    "egress_mb_ms_p99",
    "send_ms_p99",
    "pairs",
    "state",
    "slot_replace",
)

MEDIAN_FIELDS = (
    ("step_p50", "step_ms_p50"),
    ("step_p99", "step_ms_p99"),
    ("late_p99", "late_ms_p99"),
    ("interest_p99", "interest_ms_p99"),
    ("pack_p99", "pack_ms_p99"),
    ("cell_p50", "near_cell_cpu_ms_p50"),
    ("held_p50", "near_held_cpu_ms_p50"),
    ("held_p99", "near_held_cpu_ms_p99"),
    ("far_p50", "far_cpu_ms_p50"),
    ("far_p99", "far_cpu_ms_p99"),
    ("mailbox_p99", "egress_mb_ms_p99"),
    ("send_p99", "send_ms_p99"),
    ("pairs", "pairs"),
    ("state", "state"),
    ("slot_replace", "slot_replace"),
    ("gc_pause_ms", "gc_pause_ms"),
)


def parse_line(line: str) -> dict[str, float] | None:
    if not line.startswith("tick stats"):
        return None
    fields: dict[str, float] = {}
    for match in TOKEN.finditer(line):
        key = match.group("key")
        wrote = False
        for slot in ("p50", "p95", "p99"):
            raw = match.group(slot)
            if raw is None:
                continue
            fields[f"{key}_{slot}"] = float(raw)
            wrote = True
        raw_val = match.group("val")
        if raw_val is not None:
            fields[key] = float(raw_val)
            wrote = True
        if not wrote:
            continue
    missing = [name for name in REQUIRED if name not in fields]
    if missing:
        raise ValueError(f"tick line missing {', '.join(missing)}")
    return fields


def load(path: str) -> list[dict[str, float]]:
    rows: list[dict[str, float]] = []
    with open(path, encoding="utf-8", errors="replace") as handle:
        for number, line in enumerate(handle, 1):
            if not line.startswith("tick stats"):
                continue
            try:
                parsed = parse_line(line)
            except ValueError as error:
                raise SystemExit(f"{path}:{number}: {error}") from error
            if parsed is None:
                continue
            parsed["line"] = float(number)
            rows.append(parsed)
    if not rows:
        raise SystemExit(f"{path}: no tick stats lines")
    return rows


def keep(
    rows: Iterable[dict[str, float]],
    pairs_min: float | None,
    pairs_max: float | None,
    late_max: float | None,
    late_min: float | None,
    slot_max: float | None,
) -> list[dict[str, float]]:
    chosen: list[dict[str, float]] = []
    for row in rows:
        pairs = row["pairs"]
        late = row["late_ms_p99"]
        slot = row["slot_replace"]
        if pairs_min is not None and pairs < pairs_min:
            continue
        if pairs_max is not None and pairs > pairs_max:
            continue
        if late_max is not None and late > late_max:
            continue
        if late_min is not None and late < late_min and slot <= 0:
            continue
        if slot_max is not None and slot > slot_max:
            continue
        chosen.append(row)
    return chosen


def middle(values: Sequence[float]) -> float:
    ordered = sorted(values)
    return ordered[len(ordered) // 2]


def ratio(row: dict[str, float]) -> float:
    pairs = row["pairs"]
    if pairs == 0:
        return 0.0
    return row["state"] / pairs


def command_median(rows: list[dict[str, float]]) -> int:
    if not rows:
        print("n=0")
        return 1
    print(f"n={len(rows)}")
    for label, key in MEDIAN_FIELDS:
        if key not in rows[0]:
            continue
        print(f"{label}={middle([row[key] for row in rows]):.2f}")
    print(f"state_per_pairs={middle([ratio(row) for row in rows]):.2f}")
    return 0


def command_climb(rows: list[dict[str, float]]) -> int:
    if not rows:
        print("n=0")
        return 1
    # One line when late or slot_replace changes, plus the first row. A stuck
    # late value would otherwise print once per second for the whole window.
    previous_late = None
    previous_slot = None
    shown = 0
    for row in rows:
        late = row["late_ms_p99"]
        slot = row["slot_replace"]
        if previous_late == late and previous_slot == slot:
            continue
        previous_late = late
        previous_slot = slot
        print(
            f"line={int(row['line'])} pairs={row['pairs']:.3e} "
            f"step={row['step_ms_p50']:.0f}/{row['step_ms_p99']:.0f} "
            f"late={late:.0f} interest={row['interest_ms_p99']:.0f} "
            f"pack={row['pack_ms_p99']:.0f} "
            f"cell={row['near_cell_cpu_ms_p50']:.0f} "
            f"held={row['near_held_cpu_ms_p50']:.0f}/{row['near_held_cpu_ms_p99']:.0f} "
            f"far={row['far_cpu_ms_p50']:.0f}/{row['far_cpu_ms_p99']:.0f} "
            f"mailbox={row['egress_mb_ms_p99']:.0f} send={row['send_ms_p99']:.0f} "
            f"slot={slot:.0f} state_per_pairs={ratio(row):.2f}"
        )
        shown += 1
    print(f"n={len(rows)} shown={shown}")
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="command", required=True)

    def add_filters(command: argparse.ArgumentParser, late_min: bool) -> None:
        command.add_argument("log")
        command.add_argument("--pairs-min", type=float)
        command.add_argument("--pairs-max", type=float)
        command.add_argument("--late-max", type=float)
        command.add_argument("--slot-max", type=float)
        if late_min:
            command.add_argument("--late-min", type=float)

    median = sub.add_parser("median", help="median of one-second lines that pass the filter")
    add_filters(median, late_min=False)
    climb = sub.add_parser("climb", help="lines where late p99 or slot_replace changes")
    add_filters(climb, late_min=True)
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    rows = load(args.log)
    late_min = getattr(args, "late_min", None)
    chosen = keep(rows, args.pairs_min, args.pairs_max, args.late_max, late_min, args.slot_max)
    if args.command == "median":
        return command_median(chosen)
    return command_climb(chosen)


if __name__ == "__main__":
    sys.exit(main())
