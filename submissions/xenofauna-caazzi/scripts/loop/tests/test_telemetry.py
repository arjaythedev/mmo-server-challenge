"""Tests for scripts/loop/telemetry.py using synthetic fixture lines only."""

from __future__ import annotations

import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

LOOP_DIR = Path(__file__).resolve().parents[1]
if str(LOOP_DIR) not in sys.path:
    sys.path.insert(0, str(LOOP_DIR))

import telemetry  # noqa: E402

TELEMETRY_PY = LOOP_DIR / "telemetry.py"


def make_body(**overrides: int) -> dict[str, int]:
    body = {name: 0 for name in telemetry.BODY_FIELDS}
    body.update(overrides)
    unknown = set(overrides) - set(telemetry.BODY_FIELDS)
    if unknown:
        raise AssertionError(f"unknown body fields: {sorted(unknown)}")
    return body


def body_list(body: dict[str, int]) -> list[int]:
    return [body[name] for name in telemetry.BODY_FIELDS]


def make_w(seq: int, **overrides: int) -> list[object]:
    return [1, "w", seq, *body_list(make_body(**overrides))]


def make_meta(
    seq: int, ts_ms: int, heartbeat_ms: int, procs: int, bounds: list[int]
) -> list[object]:
    return [1, "m", seq, ts_ms, heartbeat_ms, procs, *bounds]


def make_d(
    seq: int,
    ts_ms: int,
    tick: int,
    window_seq: int,
    hists: dict[str, list[int]] | None = None,
) -> list[object]:
    hists = hists or {}
    record: list[object] = [1, "d", seq, ts_ms, tick, window_seq]
    for name in telemetry.DETAIL_HIST_NAMES:
        record.append(hists.get(name, []))
    return record


def make_slow(seq: int, **overrides: int) -> list[object]:
    fields = {name: 0 for name in telemetry.SLOW_FIELDS}
    fields.update(overrides)
    return [1, "s", seq, *[fields[name] for name in telemetry.SLOW_FIELDS]]


def make_anchor(seq: int, **overrides: int) -> list[object]:
    fields = {name: 0 for name in telemetry.ANCHOR_FIELDS}
    fields.update(overrides)
    return [1, "a", seq, *[fields[name] for name in telemetry.ANCHOR_FIELDS]]


def make_j(
    seq: int, ts_ms: int, period: int, tick: int, hx: float, hy: float, players: int
) -> list[object]:
    return [1, "j", seq, ts_ms, period, tick, hx, hy, players]


def make_J(
    seq: int,
    ts_ms: int,
    period: int,
    tick: int,
    hx: float,
    hy: float,
    bodies: list[dict[str, int]],
) -> list[object]:
    return [
        1,
        "J",
        seq,
        ts_ms,
        period,
        tick,
        hx,
        hy,
        *[body_list(body) for body in bodies],
    ]


def write_log(path: Path, records: list[object | str]) -> None:
    lines = []
    for record in records:
        if isinstance(record, str):
            lines.append(record)
        else:
            lines.append(json.dumps(record, separators=(",", ":")))
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")


class FieldMapTests(unittest.TestCase):
    def test_lengths_and_key_indices(self) -> None:
        self.assertEqual(len(telemetry.BODY_FIELDS), 103)
        self.assertEqual(len(telemetry.W_FIELDS), 106)
        self.assertEqual(telemetry.W_FIELDS[:3], ("schema_version", "kind", "seq"))
        self.assertEqual(telemetry.BODY_FIELDS[0], "ts_ms")
        self.assertEqual(telemetry.BODY_INDEX["alloc_bytes"], 32)
        self.assertEqual(telemetry.BODY_INDEX["backlog_bytes"], 29)
        self.assertEqual(telemetry.BODY_INDEX["oldest_ms"], 30)
        self.assertEqual(telemetry.BODY_INDEX["cpu_cores_x100"], 31)
        self.assertEqual(telemetry.BODY_INDEX["reliable_resends"], 35)
        self.assertEqual(telemetry.BODY_INDEX["reliable_arena_compactions"], 57)
        self.assertEqual(telemetry.BODY_INDEX["tick_p95_us"], 12)
        self.assertEqual(telemetry.BODY_INDEX["tick_p99_us"], 13)
        self.assertEqual(telemetry.BODY_INDEX["send_pack_p99_us"], 19)
        self.assertEqual(telemetry.BODY_INDEX["send_syscall_p99_us"], 23)
        self.assertEqual(telemetry.BODY_INDEX["phase_inbound_p50_us"], 71)
        self.assertEqual(telemetry.BODY_INDEX["phase_send_pack_max_us"], 102)
        self.assertEqual(len(telemetry.PHASE_FIELDS), 32)
        self.assertEqual(telemetry.J_BUCKET_BODY_OFFSET, 3)
        self.assertEqual(len(telemetry.DETAIL_HIST_NAMES), 21)
        self.assertEqual(len(telemetry.SLOW_FIELDS), 19)
        self.assertEqual(len(telemetry.ANCHOR_FIELDS), 22)

    def test_parse_record_rejects_wrong_lengths(self) -> None:
        bad_w = make_w(1)
        bad_w.pop()
        with self.assertRaises(telemetry.MalformedRecord):
            telemetry.parse_record(bad_w)
        bad_s = make_slow(1)
        bad_s.append(0)
        with self.assertRaises(telemetry.MalformedRecord):
            telemetry.parse_record(bad_s)
        bad_a = make_anchor(1)[:-1]
        with self.assertRaises(telemetry.MalformedRecord):
            telemetry.parse_record(bad_a)
        bad_j = make_j(1, 10, 1, 1200, 1.0, 2.0, 3)
        bad_j.append(4)
        with self.assertRaises(telemetry.MalformedRecord):
            telemetry.parse_record(bad_j)
        bad_J = make_J(1, 10, 1, 1200, 1.0, 2.0, [make_body(), make_body(), make_body()])
        bucket = bad_J[8]
        assert isinstance(bucket, list)
        bad_J[8] = bucket[:-1]
        with self.assertRaises(telemetry.MalformedRecord):
            telemetry.parse_record(bad_J)
        bad_d = make_d(1, 10, 5, 1)
        bad_d[6] = [1]  # odd-length sparse histogram
        with self.assertRaises(telemetry.MalformedRecord):
            telemetry.parse_record(bad_d)
        bad_type = make_w(1)
        bad_type[3] = "not-an-int"
        with self.assertRaises(telemetry.MalformedRecord):
            telemetry.parse_record(bad_type)


class SummaryTests(unittest.TestCase):
    def test_metadata_windows_aggregates_and_anomalies(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "server.log"
            records: list[object | str] = [
                make_meta(1, 1000, 10000, 8, [50, 100, 250]),
                make_w(
                    2,
                    ts_ms=11000,
                    tick=200,
                    window_ms=10000,
                    players=1000,
                    sessions=1000,
                    ticks=200,
                    slow=1,
                    late=2,
                    missed=3,
                    tick_p50_us=5000,
                    tick_p95_us=6000,
                    tick_p99_us=7000,
                    tick_max_us=9000,
                    interval_p99_us=1100,
                    start_lag_p99_us=2000,
                    send_pack_p99_us=300,
                    send_syscall_p99_us=250,
                    queue_high_water=10,
                    input_high_water=20,
                    backlog_bytes=4096,
                    oldest_ms=30,
                    cpu_cores_x100=320,
                    alloc_bytes=1000,
                    gc_cycles=2,
                    gc_pause_us=50,
                    reliable_resends=4,
                    reliable_acks=10,
                    reliable_timeouts=1,
                    input_drops=1,
                    queue_evictions=2,
                    send_drops=3,
                    would_block=4,
                    write_errors=1,
                    reliable_arena_compactions=2,
                    phase_inbound_p50_us=1,
                    phase_inbound_p95_us=2,
                    phase_inbound_p99_us=3,
                    phase_inbound_max_us=4,
                    phase_snapshot_p99_us=100,
                ),
                make_w(
                    3,
                    ts_ms=21000,
                    tick=400,
                    window_ms=10000,
                    players=1000,
                    sessions=1000,
                    ticks=200,
                    tick_p50_us=5500,
                    tick_p95_us=8000,
                    tick_p99_us=9000,
                    tick_max_us=12000,
                    start_lag_p99_us=1500,
                    send_pack_p99_us=200,
                    send_syscall_p99_us=150,
                    backlog_bytes=8192,
                    oldest_ms=40,
                    cpu_cores_x100=350,
                    alloc_bytes=2000,
                    gc_cycles=3,
                    gc_pause_us=60,
                    reliable_resends=2,
                    reliable_acks=5,
                    reliable_arena_compactions=1,
                    phase_inbound_p50_us=2,
                    phase_inbound_p95_us=3,
                    phase_inbound_p99_us=4,
                    phase_inbound_max_us=5,
                    phase_snapshot_p99_us=400,
                ),
            ]
            write_log(path, records)
            summary = telemetry.summarize_paths([path])

        self.assertEqual(summary["schema_version"], 1)
        self.assertEqual(summary["files"], [str(path)])
        self.assertEqual(summary["record_counts"]["m"], 1)
        self.assertEqual(summary["record_counts"]["w"], 2)
        self.assertEqual(summary["malformed_lines"], 0)
        self.assertEqual(summary["seq_gaps"]["count"], 0)

        metadata = summary["metadata"]
        self.assertTrue(metadata["present"])
        self.assertEqual(metadata["heartbeat_ms"], 10000)
        self.assertEqual(metadata["gomaxprocs"], 8)
        self.assertEqual(metadata["hist_bounds"], [50, 100, 250])
        self.assertEqual(metadata["hist_bound_count"], 3)

        windows = summary["windows"]
        self.assertEqual(windows["count"], 2)
        self.assertEqual(windows["first_ts_ms"], 11000)
        self.assertEqual(windows["last_ts_ms"], 21000)
        self.assertEqual(windows["first_tick"], 200)
        self.assertEqual(windows["last_tick"], 400)
        self.assertEqual(windows["totals"]["ticks"], 400)
        self.assertEqual(windows["totals"]["slow"], 1)
        self.assertEqual(windows["totals"]["missed"], 3)
        self.assertEqual(windows["totals"]["alloc_bytes"], 3000)
        self.assertEqual(windows["totals"]["reliable_resends"], 6)
        self.assertEqual(windows["totals"]["reliable_timeouts"], 1)
        self.assertEqual(windows["totals"]["reliable_arena_compactions"], 3)
        self.assertEqual(windows["totals"]["datagrams_in"], 0)
        self.assertEqual(windows["maxima"]["tick_p95_us"], 8000)
        self.assertEqual(windows["maxima"]["tick_p99_us"], 9000)
        self.assertEqual(windows["maxima"]["tick_max_us"], 12000)
        self.assertEqual(windows["maxima"]["backlog_bytes"], 8192)
        self.assertEqual(windows["maxima"]["oldest_ms"], 40)
        self.assertEqual(windows["maxima"]["cpu_cores_x100"], 350)
        self.assertEqual(windows["maxima"]["send_pack_p99_us"], 300)
        self.assertEqual(windows["maxima"]["send_syscall_p99_us"], 250)
        self.assertEqual(windows["maxima"]["phase_snapshot_p99_us"], 400)
        self.assertEqual(windows["phase_percentiles"]["inbound"]["p50_us"]["max"], 2)
        self.assertEqual(windows["phase_percentiles"]["inbound"]["p50_us"]["mean"], 1.5)
        self.assertEqual(windows["phase_percentiles"]["snapshot"]["p99_us"]["max"], 400)
        self.assertEqual(windows["phase_percentiles"]["snapshot"]["p99_us"]["mean"], 250.0)

        anomalies = summary["anomalies"]
        self.assertEqual(anomalies["totals"]["slow"], 1)
        self.assertEqual(anomalies["totals"]["missed"], 3)
        self.assertEqual(anomalies["totals"]["late"], 2)
        self.assertEqual(anomalies["totals"]["reliable_resends"], 6)
        self.assertEqual(anomalies["totals"]["reliable_timeouts"], 1)
        self.assertEqual(anomalies["totals"]["drops_total"], 6)
        self.assertEqual(anomalies["totals"]["errors_total"], 1)
        self.assertEqual(anomalies["extremes"]["backlog_bytes"], 8192)
        self.assertEqual(anomalies["extremes"]["oldest_ms"], 40)
        self.assertEqual(anomalies["extremes"]["cpu_cores_x100"], 350)
        self.assertEqual(anomalies["extremes"]["tick_p99_us"], 9000)
        self.assertEqual(anomalies["abnormal_windows"], 2)

        steady = summary["steady_aggregate"]
        self.assertEqual(steady["count"], 2)
        self.assertEqual(steady["totals"]["alloc_bytes"], 3000)
        self.assertEqual(steady["maxima"]["tick_p99_us"], 9000)
        self.assertEqual(summary["jump_aggregate"]["count"], 0)
        self.assertEqual(summary["jump_aggregate"]["by_bucket"]["1s"]["count"], 0)

    def test_detail_slow_and_anchor_records(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "server.log"
            records: list[object | str] = [
                make_meta(1, 1000, 10000, 4, [50, 100]),
                make_w(2, ts_ms=11000, tick=200),
                make_d(
                    3,
                    11000,
                    200,
                    2,
                    hists={
                        "tick": [0, 2, 1, 3],
                        "interval": [2, 4],
                        "inbound": [0, 7],
                        "snapshot": [1, 5, 2, 6],
                    },
                ),
                make_slow(
                    4,
                    ts_ms=11000,
                    tick=500,
                    period_tick=500,
                    interval_us=60000,
                    total_us=60000,
                    missed=1,
                    players=900,
                    backlog_bytes=1000,
                    oldest_ms=20,
                    queue_high_water=5,
                    input_high_water=6,
                    p0=10,
                    p1=20,
                    p2=30,
                    p3=40,
                    p4=50,
                    p5=60,
                    p6=70,
                    p7=80,
                ),
                make_slow(
                    5,
                    ts_ms=11000,
                    tick=600,
                    period_tick=600,
                    interval_us=90000,
                    total_us=90000,
                    missed=2,
                    players=950,
                    backlog_bytes=2000,
                    oldest_ms=25,
                    p0=11,
                    p1=22,
                    p2=33,
                    p3=44,
                    p4=55,
                    p5=66,
                    p6=77,
                    p7=88,
                ),
                make_anchor(
                    6,
                    ts_ms=60000,
                    tick=1000,
                    ticks=1000,
                    late=7,
                    missed=8,
                    slow=9,
                    resyncs=1,
                    catchup=2,
                    datagrams_in=100,
                    datagrams_out=200,
                    bytes_in=300,
                    bytes_out=400,
                    reliable_frames=50,
                    reliable_resends=4,
                    reliable_timeouts=1,
                    send_drops=0,
                    queue_evictions=0,
                    state_drops=0,
                    input_drops=0,
                    would_block=0,
                    write_errors=0,
                    read_errors=0,
                ),
            ]
            write_log(path, records)
            summary = telemetry.summarize_paths([path])

        self.assertEqual(summary["record_counts"]["d"], 1)
        self.assertEqual(summary["record_counts"]["s"], 2)
        self.assertEqual(summary["record_counts"]["a"], 1)
        self.assertEqual(summary["details"]["count"], 1)
        hist_totals = summary["details"]["histogram_totals"]
        self.assertEqual(hist_totals["tick"], 5)
        self.assertEqual(hist_totals["interval"], 4)
        self.assertEqual(hist_totals["inbound"], 7)
        self.assertEqual(hist_totals["snapshot"], 11)
        self.assertEqual(hist_totals["send_pack"], 0)

        slow = summary["slow_ticks"]
        self.assertEqual(slow["count"], 2)
        self.assertEqual(len(slow["entries"]), 2)
        top = slow["entries"][0]
        self.assertEqual(top["seq"], 5)
        self.assertEqual(top["tick"], 600)
        self.assertEqual(top["period_tick"], 600)
        self.assertEqual(top["interval_us"], 90000)
        self.assertEqual(top["total_us"], 90000)
        self.assertEqual(top["missed"], 2)
        self.assertEqual(top["players"], 950)
        self.assertEqual(top["backlog_bytes"], 2000)
        self.assertEqual(top["oldest_ms"], 25)
        self.assertEqual(top["p0"], 11)
        self.assertEqual(top["p7"], 88)
        self.assertEqual(top["phase_us"]["species"], 44)
        self.assertEqual(top["phase_us"]["send_pack"], 88)
        second = slow["entries"][1]
        self.assertEqual(second["tick"], 500)
        self.assertEqual(second["queue_high_water"], 5)
        self.assertEqual(second["input_high_water"], 6)

        anchors = summary["anchors"]
        self.assertEqual(anchors["count"], 1)
        self.assertIsNotNone(anchors["last"])
        self.assertEqual(anchors["last"]["seq"], 6)
        self.assertEqual(anchors["last"]["tick"], 1000)
        self.assertEqual(anchors["last"]["missed"], 8)
        self.assertEqual(anchors["last"]["slow"], 9)
        self.assertEqual(anchors["last"]["reliable_frames"], 50)
        self.assertEqual(anchors["last"]["reliable_resends"], 4)
        self.assertEqual(anchors["last"]["read_errors"], 0)

    def test_jump_pairing_buckets_and_aggregates(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "server.log"
            bucket1 = make_body(
                ts_ms=1200,
                tick=1220,
                window_ms=1000,
                alloc_bytes=100,
                slow=1,
                tick_p95_us=10000,
                tick_p99_us=20000,
                cpu_cores_x100=200,
                start_lag_p99_us=5000,
                send_pack_p99_us=900,
                backlog_bytes=4096,
                oldest_ms=10,
                reliable_arena_compactions=1,
                reliable_resends=2,
                phase_inbound_p50_us=11,
            )
            bucket2 = make_body(
                ts_ms=2200,
                tick=1240,
                window_ms=1000,
                alloc_bytes=200,
                tick_p95_us=11000,
                tick_p99_us=21000,
                cpu_cores_x100=210,
                phase_inbound_p50_us=12,
            )
            bucket3 = make_body(
                ts_ms=3200,
                tick=1260,
                window_ms=1000,
                alloc_bytes=300,
                tick_p95_us=12000,
                tick_p99_us=22000,
                cpu_cores_x100=220,
                phase_inbound_p50_us=13,
            )
            orphan1 = make_body(ts_ms=5200, tick=1300, window_ms=1000, alloc_bytes=1000)
            orphan2 = make_body(ts_ms=6200, tick=1320, window_ms=1000, alloc_bytes=1000)
            orphan3 = make_body(ts_ms=7200, tick=1340, window_ms=1000, alloc_bytes=1000)
            steady_body = make_w(9, ts_ms=1000, tick=1210, alloc_bytes=50, tick_p99_us=15000)
            records: list[object | str] = [
                make_meta(1, 1000, 10000, 8, [50, 100]),
                make_j(2, 1050, 1, 1200, 100.5, 200.0, 900),
                make_j(3, 2050, 2, 2400, 300.5, 400.5, 950),
                make_J(
                    4,
                    3250,
                    1,
                    1200,
                    100.5,
                    200.0,
                    [bucket1, bucket2, bucket3],
                ),
                make_j(5, 3050, 3, 3600, 500.0, 600.0, 975),
                steady_body,
                make_J(
                    6,
                    7250,
                    4,
                    4800,
                    700.0,
                    800.0,
                    [orphan1, orphan2, orphan3],
                ),
            ]
            # Fix the steady record's sequence so it follows the jump stream.
            records[5] = make_w(6, ts_ms=1000, tick=1210, alloc_bytes=50, tick_p99_us=15000)
            # Re-sequence the orphan J after the steady w.
            records[6] = make_J(
                7,
                7250,
                4,
                4800,
                700.0,
                800.0,
                [orphan1, orphan2, orphan3],
            )
            write_log(path, records)
            summary = telemetry.summarize_paths([path])

        self.assertEqual(summary["record_counts"]["j"], 3)
        self.assertEqual(summary["record_counts"]["J"], 2)
        self.assertEqual(summary["seq_gaps"]["count"], 0)
        jumps = summary["jumps"]
        self.assertEqual(len(jumps), 4)

        first = jumps[0]
        self.assertTrue(first["resolved"])
        self.assertEqual(first["period"], 1)
        self.assertEqual(first["tick"], 1200)
        self.assertEqual(first["marker"]["players"], 900)
        self.assertEqual(first["marker"]["hx"], 100.5)
        self.assertEqual(first["report"]["seq"], 4)
        self.assertEqual([b["label"] for b in first["buckets"]], ["1s", "2s", "3s"])
        self.assertEqual(first["buckets"][0]["body"]["alloc_bytes"], 100)
        self.assertEqual(first["buckets"][0]["body"]["slow"], 1)
        self.assertEqual(first["buckets"][0]["body"]["tick_p95_us"], 10000)
        self.assertEqual(first["buckets"][0]["body"]["start_lag_p99_us"], 5000)
        self.assertEqual(first["buckets"][0]["body"]["reliable_arena_compactions"], 1)
        self.assertEqual(first["buckets"][0]["body"]["phase_inbound_p50_us"], 11)
        self.assertEqual(first["buckets"][2]["body"]["alloc_bytes"], 300)
        self.assertEqual(first["buckets"][2]["body"]["phase_inbound_p50_us"], 13)

        second = jumps[1]
        self.assertFalse(second["resolved"])
        self.assertEqual(second["period"], 2)
        self.assertIsNone(second["report"])
        self.assertEqual(second["buckets"], [])

        third = jumps[2]
        self.assertFalse(third["resolved"])
        self.assertEqual(third["period"], 3)

        fourth = jumps[3]
        self.assertIsNone(fourth["marker"])
        self.assertTrue(fourth["resolved"])
        self.assertEqual(fourth["period"], 4)
        self.assertEqual(fourth["report"]["seq"], 7)
        self.assertEqual(len(fourth["buckets"]), 3)

        jump_agg = summary["jump_aggregate"]
        self.assertEqual(jump_agg["count"], 6)
        self.assertEqual(jump_agg["totals"]["alloc_bytes"], 100 + 200 + 300 + 3000)
        self.assertEqual(jump_agg["totals"]["slow"], 1)
        self.assertEqual(jump_agg["maxima"]["tick_p99_us"], 22000)
        self.assertEqual(jump_agg["maxima"]["cpu_cores_x100"], 220)
        self.assertEqual(jump_agg["maxima"]["backlog_bytes"], 4096)
        self.assertEqual(jump_agg["maxima"]["oldest_ms"], 10)
        self.assertEqual(jump_agg["maxima"]["reliable_resends"], 2)
        self.assertEqual(jump_agg["maxima"]["reliable_arena_compactions"], 1)
        self.assertEqual(jump_agg["jumps_total"], 4)
        self.assertEqual(jump_agg["jumps_resolved"], 2)
        self.assertEqual(jump_agg["jumps_unresolved"], 2)
        self.assertEqual(jump_agg["orphan_reports"], 1)
        by_bucket = jump_agg["by_bucket"]
        self.assertEqual(by_bucket["1s"]["count"], 2)
        self.assertEqual(by_bucket["2s"]["count"], 2)
        self.assertEqual(by_bucket["3s"]["count"], 2)
        self.assertEqual(by_bucket["1s"]["totals"]["alloc_bytes"], 1100)
        self.assertEqual(by_bucket["1s"]["maxima"]["tick_p99_us"], 20000)
        self.assertEqual(by_bucket["3s"]["maxima"]["tick_p99_us"], 22000)

        steady = summary["steady_aggregate"]
        self.assertEqual(steady["count"], 1)
        self.assertEqual(steady["totals"]["alloc_bytes"], 50)
        self.assertEqual(steady["maxima"]["tick_p99_us"], 15000)


class RobustnessTests(unittest.TestCase):
    def test_ignore_non_telemetry_malformed_and_truncated_first_line(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "server.log"
            lines = [
                '[1,"w",5,1797',  # partial first line after tail truncation
                "xenofauna: heartbeat every 10s",  # startup log line
                "",  # blank line
                "{not json",  # malformed JSON
                json.dumps(make_w(3)[:-1]),  # wrong-length w
                json.dumps({"not": "a record"}),
                json.dumps([1, "z", 4]),
                json.dumps(make_meta(10, 1000, 10000, 8, [50, 100])),
                json.dumps(make_w(11, ts_ms=11000, tick=200, alloc_bytes=7)),
            ]
            path.write_text("\n".join(lines) + "\n", encoding="utf-8")
            summary = telemetry.summarize_paths([path])

        self.assertEqual(summary["malformed_lines"], 7)
        self.assertEqual(
            summary["malformed_reasons"],
            {"blank": 1, "non_json": 3, "not_record": 2, "invalid_record": 1},
        )
        self.assertEqual(summary["record_counts"]["m"], 1)
        self.assertEqual(summary["record_counts"]["w"], 1)
        self.assertEqual(summary["records_total"], 2)
        # Leading sequence loss from tail truncation is not a gap: the first
        # valid record establishes the expected sequence (10, then 11).
        self.assertEqual(summary["seq_gaps"]["count"], 0)
        self.assertEqual(summary["seq_gaps"]["files"][0]["first_seq"], 10)
        self.assertEqual(summary["seq_gaps"]["files"][0]["last_seq"], 11)
        self.assertEqual(summary["windows"]["totals"]["alloc_bytes"], 7)

    def test_sequence_gaps_reported(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "server.log"
            write_log(
                path,
                [
                    make_meta(1, 1000, 10000, 8, [50]),
                    make_w(2, ts_ms=11000),
                    make_w(5, ts_ms=12000),
                    make_w(6, ts_ms=13000),
                    make_w(6, ts_ms=14000),  # duplicate seq
                ],
            )
            summary = telemetry.summarize_paths([path])

        gaps = summary["seq_gaps"]
        self.assertEqual(gaps["count"], 2)
        self.assertEqual(gaps["missing_total"], 2)
        self.assertEqual(gaps["details_truncated"], False)
        self.assertEqual(len(gaps["gaps"]), 2)
        self.assertEqual(gaps["gaps"][0]["expected"], 3)
        self.assertEqual(gaps["gaps"][0]["actual"], 5)
        self.assertEqual(gaps["gaps"][0]["missing"], 2)
        self.assertEqual(gaps["gaps"][0]["kind"], "w")
        self.assertEqual(gaps["gaps"][0]["prev_seq"], 2)
        self.assertEqual(gaps["gaps"][1]["expected"], 7)
        self.assertEqual(gaps["gaps"][1]["actual"], 6)
        self.assertEqual(gaps["gaps"][1]["missing"], 0)
        file_stats = gaps["files"][0]
        self.assertEqual(file_stats["records"], 5)
        self.assertEqual(file_stats["first_seq"], 1)
        self.assertEqual(file_stats["last_seq"], 6)
        self.assertEqual(file_stats["gap_count"], 2)
        self.assertEqual(file_stats["missing_total"], 2)

    def test_empty_noise_only_file_does_not_crash(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "empty.log"
            path.write_text("just a startup log\n", encoding="utf-8")
            summary = telemetry.summarize_paths([path])

        self.assertEqual(summary["records_total"], 0)
        self.assertEqual(summary["malformed_lines"], 1)
        self.assertFalse(summary["metadata"]["present"])
        self.assertIsNone(summary["metadata"]["heartbeat_ms"])
        self.assertEqual(summary["metadata"]["hist_bounds"], [])
        self.assertEqual(summary["windows"]["count"], 0)
        self.assertIsNone(summary["windows"]["maxima"]["tick_p99_us"])
        self.assertEqual(summary["slow_ticks"]["count"], 0)
        self.assertEqual(summary["jumps"], [])
        self.assertEqual(summary["jump_aggregate"]["count"], 0)
        self.assertIsNone(summary["anchors"]["last"])


class CliTests(unittest.TestCase):
    def test_directory_input_sorted_and_json_output(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            logs = root / "logs"
            write_log(
                logs / "b.log",
                [
                    make_meta(1, 2000, 10000, 4, [50, 100]),
                    make_w(2, ts_ms=12000, tick=200, alloc_bytes=20),
                ],
            )
            write_log(
                logs / "a.log",
                [
                    make_meta(1, 1000, 10000, 8, [50, 100, 250]),
                    make_w(2, ts_ms=11000, tick=100, alloc_bytes=10, slow=1),
                ],
            )
            (logs / "ignored.txt").write_text("not a log\n", encoding="utf-8")
            nested = logs / "nested"
            nested.mkdir()
            write_log(nested / "nested.log", [make_w(9, alloc_bytes=9999)])
            out_path = root / "out" / "deep" / "summary.json"

            proc = subprocess.run(
                [
                    sys.executable,
                    str(TELEMETRY_PY),
                    "summary",
                    str(logs),
                    "--json",
                    str(out_path),
                    "--pretty",
                ],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(proc.returncode, 0, msg=proc.stderr)
            summary = json.loads(proc.stdout)
            self.assertEqual(
                summary["files"],
                [str(logs / "a.log"), str(logs / "b.log")],
            )
            self.assertEqual(summary["record_counts"]["m"], 2)
            self.assertEqual(summary["record_counts"]["w"], 2)
            self.assertEqual(summary["windows"]["totals"]["alloc_bytes"], 30)
            self.assertEqual(summary["metadata"]["gomaxprocs"], 8)
            self.assertEqual(summary["metadata"]["heartbeat_ms"], 10000)
            self.assertEqual(summary["seq_gaps"]["count"], 0)
            self.assertEqual(summary["seq_gaps"]["files"][0]["first_seq"], 1)
            self.assertEqual(summary["seq_gaps"]["files"][1]["first_seq"], 1)
            self.assertTrue(out_path.exists())
            self.assertEqual(out_path.read_text(encoding="utf-8"), proc.stdout)
            self.assertTrue(proc.stdout.startswith("{\n  "))

            compact = subprocess.run(
                [
                    sys.executable,
                    str(TELEMETRY_PY),
                    "summary",
                    str(logs),
                ],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(compact.returncode, 0, msg=compact.stderr)
            self.assertEqual(compact.stdout.count("\n"), 1)
            self.assertEqual(json.loads(compact.stdout), summary)

    def test_missing_path_exits_nonzero(self) -> None:
        proc = subprocess.run(
            [
                sys.executable,
                str(TELEMETRY_PY),
                "summary",
                "/nonexistent/path/for/telemetry-test.log",
            ],
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertNotEqual(proc.returncode, 0)
        self.assertIn("no such file or directory", proc.stderr)


if __name__ == "__main__":
    unittest.main()
