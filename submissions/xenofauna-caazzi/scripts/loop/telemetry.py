#!/usr/bin/env python3
"""Compact decoder and summarizer for Xenofauna telemetry records.

Schema reference: TELEMETRY.md (schema version 1) and
internal/obs/telemetry.go (field order and record lengths).

CLI:
    python3 scripts/loop/telemetry.py summary <path> [<path> ...] \
        [--json OUT] [--pretty]

Each path may be a log file or a directory. Directories contribute their
regular `*.log` children in sorted path order. The summary is deterministic
JSON (sorted keys) written to stdout; `--json OUT` also writes it to OUT.

Decoded record shapes
---------------------
- `m`: metadata dict (ts_ms, heartbeat_ms, gomaxprocs, hist_bounds).
- `w`: {"kind": "w", "seq": int, "body": {103 named fields}}.
- `d`: {"kind": "d", "seq": int, "ts_ms", "tick", "window_seq",
        "hists": {name: [[bucket_index, count], ...]}}. There are 21 sparse
        histograms in the documented order.
- `s`: {"kind": "s", "seq": int, "body": {19 named fields}}.
- `a`: {"kind": "a", "seq": int, "body": {22 named fields}}.
- `j`: {"kind": "j", "seq": int, "body": {6 named fields}}.
- `J`: {"kind": "J", "seq": int, "header": {5 named fields},
        "bodies": [body0, body1, body2]}, each body identical to a `w` body.

The 103-element `w` body map is BODY_FIELDS (103 names). W_FIELDS is the full
106-element `w` record map: schema_version, kind, seq, then BODY_FIELDS. A `J`
bucket body (`J` element 8, 9 or 10) starts at the same field as `w` index 3
(`ts_ms`) and uses BODY_FIELDS unchanged. Phase fields are flat:
`phase_<phase>_p50_us`, `phase_<phase>_p95_us`, `phase_<phase>_p99_us`,
`phase_<phase>_max_us` for the eight phases in PHASE_NAMES order.

Only lines that decode as valid schema-version-1 records count as records.
Blank lines, startup log lines, malformed JSON, and a partial first line left
by the official 2 MB tail capture are counted in `malformed_lines` (with a
breakdown in `malformed_reasons`) and never crash the decoder.

Sequence gaps are tracked per input file. The first valid record in a file
establishes the expected sequence, so leading loss from tail truncation does
not look like a gap; any later mismatch is reported in `seq_gaps`.
"""

from __future__ import annotations

import argparse
import json
import math
import sys
from collections.abc import Iterable, Sequence
from pathlib import Path
from typing import Any

SCHEMA_VERSION = 1
RECORD_KINDS = ("m", "w", "d", "s", "a", "j", "J")
PHASE_NAMES = (
    "inbound",
    "movement",
    "hotspot",
    "species",
    "snapshot",
    "reliable",
    "send",
    "send_pack",
)
PHASE_METRICS = ("p50_us", "p95_us", "p99_us", "max_us")

# The 71 scalar fields of a `w` / `J` bucket body, in wire order after the
# three-element header and before the 8 * 4 phase values.
BASE_BODY_FIELDS = (
    "ts_ms",
    "tick",
    "window_ms",
    "players",
    "sessions",
    "ticks",
    "slow",
    "late",
    "missed",
    "resyncs",
    "catchup",
    "tick_p50_us",
    "tick_p95_us",
    "tick_p99_us",
    "tick_max_us",
    "interval_p99_us",
    "start_lag_p99_us",
    "lateness_p99_us",
    "send_lock_wait_p99_us",
    "send_pack_p99_us",
    "schedule_p99_us",
    "schedule_wait_p99_us",
    "queue_age_p99_us",
    "send_syscall_p99_us",
    "send_batch_p99_us",
    "read_syscall_p99_us",
    "read_process_p99_us",
    "queue_high_water",
    "input_high_water",
    "backlog_bytes",
    "oldest_ms",
    "cpu_cores_x100",
    "alloc_bytes",
    "gc_cycles",
    "gc_pause_us",
    "reliable_resends",
    "reliable_acks",
    "reliable_timeouts",
    "input_drops",
    "queue_evictions",
    "state_drops",
    "send_drops",
    "would_block",
    "read_errors",
    "write_errors",
    "malformed_frames",
    "datagrams_in",
    "bytes_in",
    "datagrams_out",
    "bytes_out",
    "hotspot_frames",
    "hotspot_bytes",
    "info_bytes",
    "leave_bytes",
    "reliable_payload_bytes",
    "scheduler_passes",
    "scheduler_due",
    "reliable_arena_compactions",
    "reliable_arena_compacted_bytes",
    "sched_p50_us",
    "sched_p95_us",
    "sched_p99_us",
    "gc_cpu_cores_x100",
    "user_cpu_cores_x100",
    "udp_in_datagrams",
    "udp_out_datagrams",
    "udp_no_ports",
    "udp_in_errors",
    "udp_rcvbuf_errors",
    "udp_sndbuf_errors",
    "udp_in_csum_errors",
)

PHASE_FIELDS = tuple(f"phase_{phase}_{metric}" for phase in PHASE_NAMES for metric in PHASE_METRICS)

# 103 names, element i maps to record element 3 + i for `w` and element i of a
# `J` bucket body list.
BODY_FIELDS = (*BASE_BODY_FIELDS, *PHASE_FIELDS)
BODY_INDEX = {name: i for i, name in enumerate(BODY_FIELDS)}

# Full 106-element `w` record map.
W_FIELDS = ("schema_version", "kind", "seq", *BODY_FIELDS)
W_FIELD_INDEX = {name: i for i, name in enumerate(W_FIELDS)}

# `J` bucket body starts at the same field list as `w` index 3 (ts_ms).
J_BUCKET_BODY_OFFSET = W_FIELD_INDEX["ts_ms"]

# `m`: [1,"m",seq,ts_ms,heartbeat_ms,gomaxprocs,bound...]
META_FIXED_FIELDS = ("ts_ms", "heartbeat_ms", "gomaxprocs")

# `s`: 19 fields after the header; 22 elements total.
SLOW_FIELDS = (
    "ts_ms",
    "tick",
    "period_tick",
    "interval_us",
    "total_us",
    "missed",
    "players",
    "backlog_bytes",
    "oldest_ms",
    "queue_high_water",
    "input_high_water",
    "p0",
    "p1",
    "p2",
    "p3",
    "p4",
    "p5",
    "p6",
    "p7",
)

# `a`: 22 fields after the header; 25 elements total.
ANCHOR_FIELDS = (
    "ts_ms",
    "tick",
    "ticks",
    "late",
    "missed",
    "slow",
    "resyncs",
    "catchup",
    "datagrams_in",
    "datagrams_out",
    "bytes_in",
    "bytes_out",
    "reliable_frames",
    "reliable_resends",
    "reliable_timeouts",
    "send_drops",
    "queue_evictions",
    "state_drops",
    "input_drops",
    "would_block",
    "write_errors",
    "read_errors",
)

# `j`: [1,"j",seq,ts_ms,period,tick,hx,hy,players] -> 9 elements.
JUMP_FIELDS = ("ts_ms", "period", "tick", "hx", "hy", "players")

# `J`: [1,"J",seq,ts_ms,period,tick,hx,hy,[body],[body],[body]] -> 11 elements.
JUMP_REPORT_FIELDS = ("ts_ms", "period", "tick", "hx", "hy")
JUMP_REPORT_ELEMENTS = 11
JUMP_BUCKET_LABELS = ("1s", "2s", "3s")

# `d`: 21 sparse histograms after ts_ms, tick, window_seq -> 27 elements.
DETAIL_HIST_NAMES = (
    "tick",
    "interval",
    "lateness",
    "start_lag",
    "send_lock_wait",
    "send_pack",
    "schedule",
    "schedule_wait",
    "queue_age",
    "send_syscall",
    "send_batch",
    "read_syscall",
    "read_process",
    *PHASE_NAMES,
)
DETAIL_ELEMENTS = 3 + 3 + len(DETAIL_HIST_NAMES)

# Counters whose `w` / `J` values are deltas and can be summed across samples.
ADDITIVE_FIELDS = (
    "ticks",
    "slow",
    "late",
    "missed",
    "resyncs",
    "catchup",
    "alloc_bytes",
    "gc_cycles",
    "gc_pause_us",
    "reliable_resends",
    "reliable_acks",
    "reliable_timeouts",
    "input_drops",
    "queue_evictions",
    "state_drops",
    "send_drops",
    "would_block",
    "read_errors",
    "write_errors",
    "malformed_frames",
    "datagrams_in",
    "bytes_in",
    "datagrams_out",
    "bytes_out",
    "hotspot_frames",
    "hotspot_bytes",
    "info_bytes",
    "leave_bytes",
    "reliable_payload_bytes",
    "scheduler_passes",
    "scheduler_due",
    "reliable_arena_compactions",
    "reliable_arena_compacted_bytes",
    "udp_in_datagrams",
    "udp_out_datagrams",
    "udp_no_ports",
    "udp_in_errors",
    "udp_rcvbuf_errors",
    "udp_sndbuf_errors",
    "udp_in_csum_errors",
)

# Every body field except the wall-clock timestamp: useful as max over samples.
MAXIMA_FIELDS = tuple(f for f in BODY_FIELDS if f != "ts_ms")

ANOMALY_TOTAL_FIELDS = (
    "slow",
    "late",
    "missed",
    "resyncs",
    "catchup",
    "reliable_resends",
    "reliable_timeouts",
    "input_drops",
    "queue_evictions",
    "state_drops",
    "send_drops",
    "would_block",
    "read_errors",
    "write_errors",
    "malformed_frames",
    "udp_no_ports",
    "udp_in_errors",
    "udp_rcvbuf_errors",
    "udp_sndbuf_errors",
    "udp_in_csum_errors",
)

ANOMALY_EXTREME_FIELDS = (
    "backlog_bytes",
    "oldest_ms",
    "cpu_cores_x100",
    "queue_high_water",
    "input_high_water",
    "tick_max_us",
    "tick_p95_us",
    "tick_p99_us",
    "start_lag_p99_us",
    "send_pack_p99_us",
    "send_syscall_p99_us",
)

TOP_SLOW_LIMIT = 20
MAX_GAP_DETAILS = 50

_REQUIRED_LENGTHS = {
    "w": 3 + len(BODY_FIELDS),
    "d": DETAIL_ELEMENTS,
    "s": 3 + len(SLOW_FIELDS),
    "a": 3 + len(ANCHOR_FIELDS),
    "j": 3 + len(JUMP_FIELDS),
    "J": JUMP_REPORT_ELEMENTS,
}


class MalformedRecord(ValueError):
    """Raised when a decoded JSON value is not a valid telemetry record."""


def _is_int(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def _is_num(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def _decode_int_body(values: Sequence[Any], names: Sequence[str]) -> dict[str, Any]:
    if len(values) != len(names):
        raise MalformedRecord(f"expected {len(names)} fields, got {len(values)}")
    out: dict[str, Any] = {}
    for name, value in zip(names, values, strict=True):
        if not _is_int(value):
            raise MalformedRecord(f"field {name} is not an integer")
        out[name] = value
    return out


def _decode_detail_hist(value: Any, name: str) -> list[list[int]]:
    if not isinstance(value, list) or len(value) % 2 != 0:
        raise MalformedRecord(f"detail histogram {name} is not an even list")
    pairs: list[list[int]] = []
    for i in range(0, len(value), 2):
        bucket = value[i]
        count = value[i + 1]
        if not _is_int(bucket) or bucket < 0:
            raise MalformedRecord(f"detail histogram {name} has bad bucket")
        if not _is_int(count) or count < 0:
            raise MalformedRecord(f"detail histogram {name} has bad count")
        pairs.append([bucket, count])
    return pairs


def parse_record(obj: Any) -> dict[str, Any]:
    """Validate one decoded JSON value and return a normalized record dict.

    Raises MalformedRecord on any schema violation.
    """
    if not isinstance(obj, list) or len(obj) < 3:
        raise MalformedRecord("record is not an array with a header")
    version, kind, seq = obj[0], obj[1], obj[2]
    if not _is_int(version) or version != SCHEMA_VERSION:
        raise MalformedRecord("unsupported schema version")
    if not isinstance(kind, str) or kind not in RECORD_KINDS:
        raise MalformedRecord("unknown record kind")
    if not _is_int(seq) or seq < 1:
        raise MalformedRecord("bad sequence number")

    expected_len = _REQUIRED_LENGTHS.get(kind)
    if expected_len is not None and len(obj) != expected_len:
        raise MalformedRecord(f"{kind} record has {len(obj)} elements, expected {expected_len}")

    if kind == "m":
        if len(obj) < 3 + len(META_FIXED_FIELDS):
            raise MalformedRecord("m record too short")
        ts_ms, heartbeat_ms, gomaxprocs = obj[3], obj[4], obj[5]
        if not all(_is_int(v) for v in (ts_ms, heartbeat_ms, gomaxprocs)):
            raise MalformedRecord("m header fields must be integers")
        bounds = obj[6:]
        if not all(_is_int(v) for v in bounds):
            raise MalformedRecord("m histogram bounds must be integers")
        return {
            "kind": "m",
            "seq": seq,
            "ts_ms": ts_ms,
            "heartbeat_ms": heartbeat_ms,
            "gomaxprocs": gomaxprocs,
            "hist_bounds": list(bounds),
        }

    if kind == "w":
        body = _decode_int_body(obj[3:], BODY_FIELDS)
        return {"kind": "w", "seq": seq, "body": body}

    if kind == "d":
        ts_ms, tick, window_seq = obj[3], obj[4], obj[5]
        if not all(_is_int(v) for v in (ts_ms, tick, window_seq)):
            raise MalformedRecord("d header fields must be integers")
        hists: dict[str, list[list[int]]] = {}
        for offset, name in enumerate(DETAIL_HIST_NAMES):
            hists[name] = _decode_detail_hist(obj[6 + offset], name)
        return {
            "kind": "d",
            "seq": seq,
            "ts_ms": ts_ms,
            "tick": tick,
            "window_seq": window_seq,
            "hists": hists,
        }

    if kind == "s":
        body = _decode_int_body(obj[3:], SLOW_FIELDS)
        return {"kind": "s", "seq": seq, "body": body}

    if kind == "a":
        body = _decode_int_body(obj[3:], ANCHOR_FIELDS)
        return {"kind": "a", "seq": seq, "body": body}

    if kind == "j":
        values = list(obj[3:])
        body: dict[str, Any] = {}
        for name, value in zip(JUMP_FIELDS, values, strict=True):
            if name in ("hx", "hy"):
                if not _is_num(value):
                    raise MalformedRecord(f"j field {name} is not numeric")
            elif not _is_int(value):
                raise MalformedRecord(f"j field {name} is not an integer")
            body[name] = value
        return {"kind": "j", "seq": seq, "body": body}

    if kind == "J":
        header: dict[str, Any] = {}
        for offset, name in enumerate(JUMP_REPORT_FIELDS):
            value = obj[3 + offset]
            if name in ("hx", "hy"):
                if not _is_num(value):
                    raise MalformedRecord(f"J field {name} is not numeric")
            elif not _is_int(value):
                raise MalformedRecord(f"J field {name} is not an integer")
            header[name] = value
        bodies: list[dict[str, Any]] = []
        for bucket_index in range(3):
            raw_body = obj[8 + bucket_index]
            if not isinstance(raw_body, list):
                raise MalformedRecord("J bucket body is not an array")
            bodies.append(_decode_int_body(raw_body, BODY_FIELDS))
        return {
            "kind": "J",
            "seq": seq,
            "header": header,
            "bodies": bodies,
        }

    # Unreachable because kind is validated above.
    raise MalformedRecord("unknown record kind")


def _reject_json_constant(token: str) -> Any:
    raise ValueError(f"invalid JSON constant: {token}")


def collect_files(paths: Iterable[str | Path]) -> list[Path]:
    """Expand file and directory inputs into an ordered list of files."""
    files: list[Path] = []
    for raw in paths:
        path = Path(raw)
        if path.is_dir():
            children = [
                child for child in path.iterdir() if child.name.endswith(".log") and child.is_file()
            ]
            children.sort(key=lambda child: str(child))
            files.extend(children)
        elif path.is_file():
            files.append(path)
        else:
            raise FileNotFoundError(f"no such file or directory: {raw}")
    return files


def _new_aggregate(count: int, bodies: Sequence[dict[str, Any]] | None = None) -> dict[str, Any]:
    totals = {name: 0 for name in ADDITIVE_FIELDS}
    maxima: dict[str, Any] = {name: None for name in MAXIMA_FIELDS}
    if bodies:
        for body in bodies:
            for name in ADDITIVE_FIELDS:
                totals[name] += body[name]
            for name in MAXIMA_FIELDS:
                value = body[name]
                current = maxima[name]
                if current is None or value > current:
                    maxima[name] = value
    return {"count": count, "totals": totals, "maxima": maxima}


def aggregate_bodies(bodies: Sequence[dict[str, Any]]) -> dict[str, Any]:
    """Sum additive counters and take maxima over a list of body dicts."""
    return _new_aggregate(len(bodies), bodies)


def _phase_percentiles(bodies: Sequence[dict[str, Any]]) -> dict[str, Any]:
    out: dict[str, Any] = {}
    count = len(bodies)
    for phase in PHASE_NAMES:
        phase_out: dict[str, Any] = {}
        for metric in PHASE_METRICS:
            key = f"phase_{phase}_{metric}"
            if count:
                values = [body[key] for body in bodies]
                phase_out[metric] = {
                    "max": max(values),
                    "mean": round(sum(values) / count, 2),
                }
            else:
                phase_out[metric] = {"max": None, "mean": None}
        out[phase] = phase_out
    return out


def _is_abnormal(body: dict[str, Any]) -> bool:
    """Mirror windowInfo.abnormal() from internal/obs/telemetry.go."""
    triggers = (
        "slow",
        "missed",
        "resyncs",
        "catchup",
        "reliable_resends",
        "reliable_timeouts",
        "input_drops",
        "queue_evictions",
        "state_drops",
        "send_drops",
        "would_block",
        "read_errors",
        "write_errors",
        "malformed_frames",
    )
    return (
        any(body[name] > 0 for name in triggers)
        or body["backlog_bytes"] >= 262144
        or body["oldest_ms"] >= 250
    )


def _empty_reason_counts() -> dict[str, int]:
    return {
        "blank": 0,
        "non_json": 0,
        "not_record": 0,
        "invalid_record": 0,
    }


def summarize_paths(paths: Iterable[str | Path]) -> dict[str, Any]:
    """Read files expanded from paths and return the summary dictionary."""
    files = collect_files(paths)
    return summarize_files(files)


def summarize_files(files: Sequence[Path]) -> dict[str, Any]:
    record_counts = {kind: 0 for kind in RECORD_KINDS}
    malformed_lines = 0
    malformed_reasons = _empty_reason_counts()

    metadata_raw: dict[str, Any] | None = None
    w_bodies: list[dict[str, Any]] = []
    slow_records: list[dict[str, Any]] = []
    anchors_last: dict[str, Any] | None = None
    detail_hist_totals = {name: 0 for name in DETAIL_HIST_NAMES}
    detail_count = 0

    # Jump entries are built in stream order: `j` creates an unresolved entry,
    # and a later `J` resolves the earliest pending entry with the same
    # (period, tick). An unmatched `J` becomes an entry with marker=None.
    jump_entries: list[dict[str, Any]] = []

    seq_gap_details: list[dict[str, Any]] = []
    gap_count = 0
    missing_total = 0
    file_seq_stats: list[dict[str, Any]] = []

    for path in files:
        file_records = 0
        file_gap_count = 0
        file_missing_total = 0
        first_seq: int | None = None
        last_seq: int | None = None
        expected_seq: int | None = None
        previous_seq: int | None = None
        text_path = str(path)

        with open(path, encoding="utf-8", errors="replace") as handle:
            for lineno, raw_line in enumerate(handle, start=1):
                stripped = raw_line.strip()
                if not stripped:
                    malformed_lines += 1
                    malformed_reasons["blank"] += 1
                    continue

                try:
                    obj = json.loads(stripped, parse_constant=_reject_json_constant)
                except (json.JSONDecodeError, ValueError):
                    malformed_lines += 1
                    malformed_reasons["non_json"] += 1
                    continue

                if not isinstance(obj, list) or len(obj) < 3:
                    malformed_lines += 1
                    malformed_reasons["not_record"] += 1
                    continue

                try:
                    record = parse_record(obj)
                except MalformedRecord as exc:
                    # The header shapes are validated separately so an
                    # unknown kind or wrong schema is reported as not_record.
                    message = str(exc)
                    if message in (
                        "record is not an array with a header",
                        "unsupported schema version",
                        "unknown record kind",
                        "bad sequence number",
                    ):
                        malformed_reasons["not_record"] += 1
                    else:
                        malformed_reasons["invalid_record"] += 1
                    malformed_lines += 1
                    del exc
                    continue

                kind = record["kind"]
                seq = record["seq"]
                record_counts[kind] += 1
                file_records += 1

                if expected_seq is None:
                    first_seq = seq
                    expected_seq = seq + 1
                else:
                    if seq != expected_seq:
                        missing = seq - expected_seq if seq > expected_seq else 0
                        gap_count += 1
                        file_gap_count += 1
                        missing_total += missing
                        file_missing_total += missing
                        if len(seq_gap_details) < MAX_GAP_DETAILS:
                            seq_gap_details.append(
                                {
                                    "file": text_path,
                                    "line": lineno,
                                    "kind": kind,
                                    "prev_seq": previous_seq,
                                    "expected": expected_seq,
                                    "actual": seq,
                                    "missing": missing,
                                }
                            )
                        if seq >= expected_seq:
                            expected_seq = seq + 1
                    else:
                        expected_seq = seq + 1
                previous_seq = seq
                last_seq = seq

                if kind == "m" and metadata_raw is None:
                    metadata_raw = record
                elif kind == "w":
                    w_bodies.append(record["body"])
                elif kind == "d":
                    detail_count += 1
                    for name in DETAIL_HIST_NAMES:
                        detail_hist_totals[name] += sum(count for _, count in record["hists"][name])
                elif kind == "s":
                    slow_records.append(record)
                elif kind == "a":
                    anchors_last = record
                elif kind == "j":
                    marker = {"seq": seq, **record["body"]}
                    jump_entries.append(
                        {
                            "period": record["body"]["period"],
                            "tick": record["body"]["tick"],
                            "marker": marker,
                            "report": None,
                            "resolved": False,
                            "buckets": [],
                        }
                    )
                elif kind == "J":
                    header = record["header"]
                    report = {"seq": seq, **header}
                    buckets = [
                        {
                            "label": JUMP_BUCKET_LABELS[i],
                            "ts_ms": body["ts_ms"],
                            "tick": body["tick"],
                            "body": body,
                        }
                        for i, body in enumerate(record["bodies"])
                    ]
                    matched_index: int | None = None
                    for index, entry in enumerate(jump_entries):
                        if (
                            not entry["resolved"]
                            and entry["marker"] is not None
                            and entry["period"] == header["period"]
                            and entry["tick"] == header["tick"]
                        ):
                            matched_index = index
                            break
                    if matched_index is not None:
                        entry = jump_entries[matched_index]
                        entry["report"] = report
                        entry["resolved"] = True
                        entry["buckets"] = buckets
                    else:
                        jump_entries.append(
                            {
                                "period": header["period"],
                                "tick": header["tick"],
                                "marker": None,
                                "report": report,
                                "resolved": True,
                                "buckets": buckets,
                            }
                        )

        file_seq_stats.append(
            {
                "file": text_path,
                "records": file_records,
                "first_seq": first_seq,
                "last_seq": last_seq,
                "gap_count": file_gap_count,
                "missing_total": file_missing_total,
            }
        )

    if metadata_raw is not None:
        metadata = {
            "present": True,
            "count": record_counts["m"],
            "ts_ms": metadata_raw["ts_ms"],
            "heartbeat_ms": metadata_raw["heartbeat_ms"],
            "gomaxprocs": metadata_raw["gomaxprocs"],
            "hist_bounds": metadata_raw["hist_bounds"],
            "hist_bound_count": len(metadata_raw["hist_bounds"]),
        }
    else:
        metadata = {
            "present": False,
            "count": 0,
            "ts_ms": None,
            "heartbeat_ms": None,
            "gomaxprocs": None,
            "hist_bounds": [],
            "hist_bound_count": 0,
        }

    steady = aggregate_bodies(w_bodies)
    windows: dict[str, Any] = {
        "count": steady["count"],
        "first_ts_ms": w_bodies[0]["ts_ms"] if w_bodies else None,
        "last_ts_ms": w_bodies[-1]["ts_ms"] if w_bodies else None,
        "first_tick": w_bodies[0]["tick"] if w_bodies else None,
        "last_tick": w_bodies[-1]["tick"] if w_bodies else None,
        "totals": steady["totals"],
        "maxima": steady["maxima"],
        "phase_percentiles": _phase_percentiles(w_bodies),
    }

    anomalies_totals = {name: steady["totals"].get(name, 0) for name in ANOMALY_TOTAL_FIELDS}
    anomalies_totals["drops_total"] = (
        steady["totals"].get("input_drops", 0)
        + steady["totals"].get("queue_evictions", 0)
        + steady["totals"].get("state_drops", 0)
        + steady["totals"].get("send_drops", 0)
    )
    anomalies_totals["errors_total"] = (
        steady["totals"].get("read_errors", 0)
        + steady["totals"].get("write_errors", 0)
        + steady["totals"].get("malformed_frames", 0)
        + steady["totals"].get("udp_in_errors", 0)
        + steady["totals"].get("udp_rcvbuf_errors", 0)
        + steady["totals"].get("udp_sndbuf_errors", 0)
        + steady["totals"].get("udp_in_csum_errors", 0)
    )
    anomalies_extremes = {name: steady["maxima"].get(name) for name in ANOMALY_EXTREME_FIELDS}
    anomalies = {
        "totals": anomalies_totals,
        "extremes": anomalies_extremes,
        "abnormal_windows": sum(1 for body in w_bodies if _is_abnormal(body)),
    }

    slow_entries: list[dict[str, Any]] = []
    for record in slow_records:
        body = record["body"]
        entry = {
            "seq": record["seq"],
            **body,
            "phase_us": {phase: body[f"p{i}"] for i, phase in enumerate(PHASE_NAMES)},
        }
        slow_entries.append(entry)
    slow_entries.sort(key=lambda entry: (-entry["total_us"], -entry["tick"], -entry["seq"]))
    slow_ticks = {
        "count": len(slow_records),
        "top_limit": TOP_SLOW_LIMIT,
        "entries": slow_entries[:TOP_SLOW_LIMIT],
    }

    all_bucket_bodies: list[dict[str, Any]] = []
    bucket_bodies: dict[str, list[dict[str, Any]]] = {label: [] for label in JUMP_BUCKET_LABELS}
    for entry in jump_entries:
        for bucket in entry["buckets"]:
            all_bucket_bodies.append(bucket["body"])
            bucket_bodies[bucket["label"]].append(bucket["body"])

    jump_aggregate = aggregate_bodies(all_bucket_bodies)
    jump_aggregate["by_bucket"] = {
        label: aggregate_bodies(bucket_bodies[label]) for label in JUMP_BUCKET_LABELS
    }
    jump_aggregate["jumps_total"] = len(jump_entries)
    jump_aggregate["jumps_resolved"] = sum(1 for entry in jump_entries if entry["resolved"])
    jump_aggregate["jumps_unresolved"] = sum(1 for entry in jump_entries if not entry["resolved"])
    jump_aggregate["orphan_reports"] = sum(1 for entry in jump_entries if entry["marker"] is None)

    anchor_summary: dict[str, Any] = {"count": record_counts["a"], "last": None}
    if anchors_last is not None:
        anchor_summary["last"] = {
            "seq": anchors_last["seq"],
            **anchors_last["body"],
        }

    summary = {
        "schema_version": SCHEMA_VERSION,
        "files": [str(path) for path in files],
        "records_total": sum(record_counts.values()),
        "record_counts": record_counts,
        "malformed_lines": malformed_lines,
        "malformed_reasons": malformed_reasons,
        "seq_gaps": {
            "count": gap_count,
            "missing_total": missing_total,
            "details_truncated": gap_count > len(seq_gap_details),
            "gaps": seq_gap_details,
            "files": file_seq_stats,
        },
        "metadata": metadata,
        "windows": windows,
        "slow_ticks": slow_ticks,
        "anomalies": anomalies,
        "details": {
            "count": detail_count,
            "histogram_totals": detail_hist_totals,
        },
        "anchors": anchor_summary,
        "jumps": jump_entries,
        "jump_aggregate": jump_aggregate,
        "steady_aggregate": steady,
    }
    return summary


def format_json(summary: dict[str, Any], pretty: bool = False) -> str:
    if pretty:
        return json.dumps(summary, sort_keys=True, indent=2, allow_nan=False)
    return json.dumps(
        summary,
        sort_keys=True,
        separators=(",", ":"),
        allow_nan=False,
    )


def build_arg_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="telemetry.py",
        description="Decode Xenofauna compact telemetry logs into JSON summaries.",
    )
    subparsers = parser.add_subparsers(dest="command", required=True)
    summary_parser = subparsers.add_parser(
        "summary",
        help="summarize one or more telemetry logs or directories of *.log files",
    )
    summary_parser.add_argument(
        "paths",
        nargs="+",
        metavar="path",
        help="log file or directory containing *.log files",
    )
    summary_parser.add_argument(
        "--json",
        dest="json_out",
        metavar="OUT",
        help="also write the summary JSON to OUT (parent directories created)",
    )
    summary_parser.add_argument(
        "--pretty",
        action="store_true",
        help="indent JSON with two spaces instead of compact JSON",
    )
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    parser = build_arg_parser()
    args = parser.parse_args(argv)
    if args.command != "summary":
        parser.error(f"unknown command: {args.command}")

    try:
        summary = summarize_paths(args.paths)
    except OSError as exc:
        print(f"telemetry.py: {exc}", file=sys.stderr)
        return 2

    text = format_json(summary, pretty=args.pretty)
    if args.json_out:
        out_path = Path(args.json_out)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(text + "\n", encoding="utf-8")
    sys.stdout.write(text + "\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
