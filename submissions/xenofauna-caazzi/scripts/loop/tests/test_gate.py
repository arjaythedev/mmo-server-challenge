#!/usr/bin/env python3
"""Pure unit tests for scripts/loop/gate.py (no full gate runs)."""

import json
import socket
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import gate

TICK_PCT_SAMPLE = """=== RUN   TestTickPercentiles
    tick_pct_test.go:200: tick_pct size=8000 workers=2 p50_us=100 p95_us=200 p99_us=300 p999_us=400 max_us=500 ns_per_tick=1234 allocs_per_tick=0.0
    tick_pct_test.go:200: tick_pct size=10500 workers=2 p50_us=110 p95_us=210 p99_us=310 p999_us=410 max_us=510 ns_per_tick=1300 allocs_per_tick=0.0
    tick_pct_test.go:200: tick_pct size=11000 workers=2 p50_us=120 p95_us=220 p99_us=320 p999_us=420 max_us=520 ns_per_tick=1400 allocs_per_tick=0.0
    tick_pct_test.go:200: tick_pct size=12000 workers=2 p50_us=130 p95_us=230 p99_us=330 p999_us=430 max_us=530 ns_per_tick=1500 allocs_per_tick=0.0
--- PASS: TestTickPercentiles (12.34s)
"""

TICK_PCT_SKIPPED = """
    tick_pct_test.go:210: tick_pct size=8000 workers=2 p50_us=100 p95_us=200 p99_us=300 p999_us=400 max_us=500 ns_per_tick=1234 allocs_per_tick=skipped
"""

BENCH_AB_SAMPLE = """compiling game test binaries
running 5 pairs: benchtime=3s GOMAXPROCS=2 regex=^BenchmarkTick/8k$
pair 1 (base/cand): base 0.70 ms  cand 0.68 ms  ratio 0.9714
pair 2 (cand/base): base 0.71 ms  cand 0.69 ms  ratio 0.9718
pair 3 (base/cand): base 0.72 ms  cand 0.70 ms  ratio 0.9722
pair 4 (cand/base): base 0.73 ms  cand 0.75 ms  ratio 1.0274
pair 5 (base/cand): base 0.74 ms  cand 0.70 ms  ratio 0.9459

summary (5 paired runs, benchtime=3s, GOMAXPROCS=2)
median base: 0.72 ms/tick, 1234.5 B/op, 3.0 allocs/op
median cand: 0.70 ms/tick, 1230.0 B/op, 2.0 allocs/op
median paired ratio cand/base: 0.9718 (2.8% change)
"""

BOT_HOLD_PASS = """tide-bot: 2 shards -> 127.0.0.1:7620..7635 | mode check | seed 42
   1000 players | PASS | tick jitter p50 2 p95 5 p99 9 ms | input p95 12 ms | vis 100.000% (1000 checks) | moves 100 uses 10 | chasers at the hotspot 40% |
odds over the whole run: PASS

CONFORMANCE CHECK: 1000 players for 120 s
  PASS     terrain map valid          no map: open world (1 layer, 0.0% blocked, connected)
  PASS     players connected          1000 of 1000 (need 99%)
  PASS     tick timing                jitter p95 5 ms, p99 9 ms (limits 50 / 100)
  PASS     missed ticks + drops       0.00% + 0.00%
  PASS     input latency              p95 12 ms, p99 20 ms (100 samples)
  PASS     visibility                 near 0/500 missed, far 0/500 missed
  PASS     nobody beyond 155 units    0 of 1000 records too far
  PASS     USE odds within 5 sigma    matches data/core.json
CONFORMANT: every core check passed. Next step: a ramp on the official box.
"""

BOT_HOLD_FAIL = """   1000 players | FAIL | tick jitter p50 16 p95 39 p99 126 ms | input p95 78 ms | vis 100.000% (1178507 checks) | moves 1203117 uses 8632 | chasers at the hotspot 43% | tick p99 126ms; missed ticks 1.40% + dropped connections 0.00%; USE answered late 34/8394
odds over the whole run: PASS

CONFORMANCE CHECK: 1000 players for 60 s
  PASS     missed ticks + drops       1.40% + 0.00%
  FAIL     tick timing                jitter p95 39 ms, p99 126 ms (limits 50 / 100)
  PASS     visibility                 near 0/294952 missed, far 0/883555 missed
"""

BOT_HOLD_VOID = """   500 players | VOID | tick jitter p50 45 p95 1782 p99 2001 ms | input p95 113 ms | vis 100.000% (100 checks) | moves 10 uses 1 | chasers at the hotspot 45% | VOID: load generator overloaded
"""


class PreregValidationTests(unittest.TestCase):
    def base_prereg(self):
        return {
            "id": "exp-1",
            "hypothesis": "faster",
            "base_sha": "a" * 40,
            "candidate_sha": "b" * 40,
            "benchmarks": [
                {
                    "label": "tick8k_off",
                    "regex": "^BenchmarkTick/8k$",
                    "env": {"XF_OBS": "0"},
                }
            ],
            "accept": [{"metric": "ab.tick8k_off.ratio", "op": "<=", "value": 0.97}],
            "guards": [{"metric": "pct.off.8000.p99_us", "op": "<=", "value": 100000}],
            "official_prediction": {"official_score": 10500},
        }

    def test_valid_prereg(self):
        errors = gate.validate_prereg(self.base_prereg(), "exp-1", "a" * 40, "b" * 40, "full")
        self.assertEqual(errors, [])

    def test_id_mismatch(self):
        errors = gate.validate_prereg(self.base_prereg(), "other", "a" * 40, "b" * 40, "full")
        self.assertTrue(any("does not match --id" in e for e in errors))

    def test_sha_mismatch(self):
        errors = gate.validate_prereg(self.base_prereg(), "exp-1", "c" * 40, "b" * 40, "full")
        self.assertTrue(any("base_sha" in e for e in errors))
        errors = gate.validate_prereg(self.base_prereg(), "exp-1", "a" * 40, "d" * 40, "full")
        self.assertTrue(any("candidate_sha" in e for e in errors))

    def test_full_requires_non_empty_accept(self):
        prereg = self.base_prereg()
        prereg["accept"] = []
        errors = gate.validate_prereg(prereg, "exp-1", "a" * 40, "b" * 40, "full")
        self.assertTrue(any("accept" in e for e in errors))

    def test_non_dict_rejected(self):
        errors = gate.validate_prereg([], "exp-1", None, None, "full")
        self.assertTrue(errors)

    def test_benchmark_validation(self):
        prereg = self.base_prereg()
        prereg["benchmarks"] = [
            {"label": "a", "regex": "x"},
            {"label": "a", "regex": "y"},
            {"label": "../bad", "regex": "z"},
            {"label": "ok", "regex": "", "env": []},
        ]
        errors = gate.validate_prereg(prereg, "exp-1", "a" * 40, "b" * 40, "full")
        joined = "\n".join(errors)
        self.assertIn("duplicate label", joined)
        self.assertIn("unsafe", joined)
        self.assertIn("regex", joined)
        self.assertIn("env", joined)

    def test_condition_validation(self):
        prereg = self.base_prereg()
        prereg["accept"] = [
            {"metric": "x", "op": "<=", "value": "bad"},
            {"metric": "", "op": "??", "value": 1},
            {"metric": "y", "op": "=="},
        ]
        errors = gate.validate_prereg(prereg, "exp-1", "a" * 40, "b" * 40, "full")
        joined = "\n".join(errors)
        self.assertIn("numeric", joined)
        self.assertIn("unsupported op", joined)
        self.assertIn("missing value", joined)

    def test_example_prereg_is_valid_schema(self):
        path = Path(__file__).resolve().parents[1] / "prereg.example.json"
        prereg = json.loads(path.read_text(encoding="utf-8"))
        errors = gate.validate_prereg(
            prereg,
            "cand-a-telemetry-lock-free",
            prereg["base_sha"],
            prereg["candidate_sha"],
            "full",
        )
        self.assertEqual(errors, [])
        self.assertIn("official_prediction", prereg)

    def test_resolve_benchmarks_default(self):
        self.assertEqual(
            gate.resolve_benchmarks(None),
            [{"label": "tick8k", "regex": "^BenchmarkTick/8k$", "env": {}}],
        )
        self.assertEqual(gate.resolve_benchmarks({"benchmarks": []})[0]["label"], "tick8k")
        custom = [{"label": "x", "regex": "y", "env": {}}]
        self.assertEqual(gate.resolve_benchmarks({"benchmarks": custom}), custom)


class ConditionEvalTests(unittest.TestCase):
    def test_all_numeric_ops(self):
        metrics = {"a": 10.0, "b": 10, "c": "PASS"}
        cases = [
            ("<=", 10, True),
            ("<=", 9.99, False),
            ("<", 11, True),
            ("<", 10, False),
            (">=", 10, True),
            (">=", 10.01, False),
            (">", 9, True),
            (">", 10, False),
            ("==", 10, True),
            ("==", 11, False),
            ("!=", 11, True),
            ("!=", 10, False),
        ]
        for op, value, expected in cases:
            result = gate.evaluate_condition({"metric": "a", "op": op, "value": value}, metrics)
            self.assertEqual(result["ok"], expected, (op, value, result))

    def test_string_and_bool_equality(self):
        metrics = {"verdict": "PASS", "ok": True, "flag": 1}
        self.assertTrue(
            gate.evaluate_condition({"metric": "verdict", "op": "==", "value": "PASS"}, metrics)[
                "ok"
            ]
        )
        self.assertFalse(
            gate.evaluate_condition({"metric": "verdict", "op": "!=", "value": "PASS"}, metrics)[
                "ok"
            ]
        )
        self.assertTrue(
            gate.evaluate_condition({"metric": "ok", "op": "==", "value": True}, metrics)["ok"]
        )
        # bool is not treated as numeric for ordering
        self.assertFalse(
            gate.evaluate_condition({"metric": "ok", "op": ">=", "value": 1}, metrics)["ok"]
        )

    def test_missing_metric_fails(self):
        result = gate.evaluate_condition({"metric": "nope", "op": "<=", "value": 1}, {"a": 1})
        self.assertFalse(result["ok"])
        self.assertIn("missing", result["detail"])

    def test_non_numeric_ordering_fails(self):
        result = gate.evaluate_condition({"metric": "s", "op": "<=", "value": 1}, {"s": "PASS"})
        self.assertFalse(result["ok"])
        self.assertIn("not numeric", result["detail"])

    def test_flatten_numeric(self):
        out = gate.flatten_numeric(
            {"windows": {"count": 3, "meta": "x"}, "ok": True, "list": [1]},
            "telemetry",
        )
        self.assertEqual(out, {"telemetry.windows.count": 3, "telemetry.ok": True})


class PercentileParserTests(unittest.TestCase):
    def test_parse_sample(self):
        parsed = gate.parse_tick_pct_log(TICK_PCT_SAMPLE)
        self.assertEqual(sorted(parsed), [8000, 10500, 11000, 12000])
        entry = parsed[12000]
        self.assertEqual(entry["workers"], 2)
        self.assertEqual(entry["p50_us"], 130.0)
        self.assertEqual(entry["p99_us"], 330.0)
        self.assertEqual(entry["p999_us"], 430.0)
        self.assertEqual(entry["max_us"], 530.0)
        self.assertEqual(entry["ns_per_tick"], 1500.0)
        self.assertEqual(entry["allocs_per_tick"], 0.0)
        self.assertFalse(entry["allocs_skipped"])

    def test_skipped_allocs(self):
        parsed = gate.parse_tick_pct_log(TICK_PCT_SKIPPED)
        self.assertIsNone(parsed[8000]["allocs_per_tick"])
        self.assertTrue(parsed[8000]["allocs_skipped"])

    def test_empty_log(self):
        self.assertEqual(gate.parse_tick_pct_log("no lines here"), {})


class BenchAbParserTests(unittest.TestCase):
    def test_parse_sample(self):
        parsed = gate.parse_bench_ab(BENCH_AB_SAMPLE)
        self.assertEqual(parsed["base_ms"], 0.72)
        self.assertEqual(parsed["cand_ms"], 0.70)
        self.assertEqual(parsed["base_bytes"], 1234.5)
        self.assertEqual(parsed["cand_bytes"], 1230.0)
        self.assertEqual(parsed["base_allocs"], 3.0)
        self.assertEqual(parsed["cand_allocs"], 2.0)
        self.assertEqual(parsed["ratio"], 0.9718)
        self.assertEqual(parsed["pairs_count"], 5)
        self.assertEqual(parsed["favoring_pairs"], 4)
        self.assertFalse(parsed["pairs"][3]["favoring"])
        self.assertTrue(parsed["pairs"][0]["favoring"])

    def test_missing_summary(self):
        parsed = gate.parse_bench_ab("benchmark failed\n")
        self.assertIsNone(parsed["ratio"])
        self.assertEqual(parsed["pairs_count"], 0)


class BotHoldParserTests(unittest.TestCase):
    def test_parse_pass(self):
        parsed = gate.parse_bot_hold(BOT_HOLD_PASS)
        self.assertEqual(parsed["players"], 1000)
        self.assertEqual(parsed["verdict"], "PASS")
        self.assertEqual(parsed["tick_p50_ms"], 2.0)
        self.assertEqual(parsed["tick_p95_ms"], 5.0)
        self.assertEqual(parsed["tick_p99_ms"], 9.0)
        self.assertEqual(parsed["input_p95_ms"], 12.0)
        self.assertEqual(parsed["visibility_pct"], 100.0)
        self.assertEqual(parsed["moves"], 100)
        self.assertEqual(parsed["uses"], 10)
        self.assertEqual(parsed["missed_pct"], 0.0)
        self.assertEqual(parsed["drops_pct"], 0.0)
        self.assertEqual(parsed["odds_line"], "PASS")
        self.assertEqual(parsed["odds_check_status"], "PASS")
        self.assertEqual(parsed["fail_checks"], [])
        self.assertEqual(parsed["not_run_checks"], [])
        ok, reasons = gate.evaluate_hold_result(parsed)
        self.assertTrue(ok, reasons)

    def test_parse_fail(self):
        parsed = gate.parse_bot_hold(BOT_HOLD_FAIL)
        self.assertEqual(parsed["players"], 1000)
        self.assertEqual(parsed["verdict"], "FAIL")
        self.assertEqual(parsed["tick_p99_ms"], 126.0)
        self.assertEqual(parsed["missed_pct"], 1.4)
        self.assertEqual(parsed["drops_pct"], 0.0)
        self.assertEqual(parsed["fail_checks"], ["tick timing"])
        ok, reasons = gate.evaluate_hold_result(parsed)
        self.assertFalse(ok)
        self.assertTrue(any("verdict" in r for r in reasons))
        self.assertTrue(any("missed" in r for r in reasons))

    def test_parse_void(self):
        parsed = gate.parse_bot_hold(BOT_HOLD_VOID)
        self.assertEqual(parsed["verdict"], "VOID")
        self.assertEqual(parsed["players"], 500)
        ok, reasons = gate.evaluate_hold_result(parsed)
        self.assertFalse(ok)
        self.assertTrue(any("VOID" in r for r in reasons))

    def test_missing_odds_allowed_if_absent(self):
        text = BOT_HOLD_PASS.replace("odds over the whole run: PASS", "")
        text = text.replace("  PASS     USE odds within 5 sigma    matches data/core.json\n", "")
        parsed = gate.parse_bot_hold(text)
        self.assertIsNone(parsed["odds_line"])
        self.assertIsNone(parsed["odds_check_status"])
        ok, reasons = gate.evaluate_hold_result(parsed)
        self.assertTrue(ok, reasons)

    def test_odds_fail_rejected(self):
        text = BOT_HOLD_PASS.replace(
            "odds over the whole run: PASS", "odds over the whole run: FAIL"
        )
        parsed = gate.parse_bot_hold(text)
        ok, reasons = gate.evaluate_hold_result(parsed)
        self.assertFalse(ok)
        self.assertTrue(any("odds" in r.lower() for r in reasons))

    def test_visibility_and_not_run_rejected(self):
        parsed = gate.parse_bot_hold(BOT_HOLD_PASS)
        parsed["visibility_pct"] = 99.0
        parsed["not_run_checks"] = ["some row"]
        ok, reasons = gate.evaluate_hold_result(parsed)
        self.assertFalse(ok)
        self.assertTrue(any("visibility" in r for r in reasons))
        self.assertTrue(any("NOT RUN" in r for r in reasons))


class PortAllocatorTests(unittest.TestCase):
    def test_allocates_consecutive_ports_and_tcp(self):
        rng = __import__("random").Random(1234)
        udp, tcp = gate.allocate_ports(low=30000, high=32000, rng=rng)
        self.assertGreaterEqual(udp, 30000)
        self.assertLessEqual(udp + 15, 32000)
        self.assertIsInstance(tcp, int)
        self.assertGreater(tcp, 0)
        # Confirm the UDP block was released before returning.
        socks = []
        try:
            for port in range(udp, udp + 16):
                sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
                sock.bind(("0.0.0.0", port))
                socks.append(sock)
        finally:
            for sock in socks:
                sock.close()

    def test_skips_occupied_base(self):
        rng = __import__("random").Random(99)
        decide_udp, _ = gate.allocate_ports(low=41000, high=43000, rng=rng)
        held = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        try:
            held.bind(("0.0.0.0", decide_udp))
            # Search a range starting at the held port; it must pick a later base.
            udp, _tcp = gate.allocate_ports(low=decide_udp, high=decide_udp + 40, rng=rng)
            self.assertNotEqual(udp, decide_udp)
            self.assertGreater(udp, decide_udp)
        finally:
            held.close()


class RunnerHelpersTests(unittest.TestCase):
    def test_acquire_lock_nonblocking(self):
        with tempfile.TemporaryDirectory() as td:
            lock_path = Path(td) / "nested" / "measure.lock"
            fd1 = gate.acquire_lock(lock_path)
            self.assertIsNotNone(fd1)
            assert fd1 is not None
            try:
                fd2 = gate.acquire_lock(lock_path)
                self.assertIsNone(fd2)
            finally:
                gate.release_lock(fd1)
            fd3 = gate.acquire_lock(lock_path)
            self.assertIsNotNone(fd3)
            assert fd3 is not None
            gate.release_lock(fd3)

    def test_frozen_hashes_detects_changes(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            (root / "internal" / "proto").mkdir(parents=True)
            (root / "internal" / "sim").mkdir(parents=True)
            (root / "data").mkdir(parents=True)
            (root / "web").mkdir(parents=True)
            (root / "internal" / "game").mkdir(parents=True)
            for rel in gate.FROZEN_FILES:
                path = root / rel
                if not path.parent.exists():
                    path.parent.mkdir(parents=True)
                path.write_text(rel)
            (root / "internal" / "proto" / "frame.go").write_text("frame")
            (root / "internal" / "sim" / "core.go").write_text("core")
            args = gate.build_arg_parser().parse_args(
                [
                    "--base",
                    str(root),
                    "--candidate",
                    str(root),
                    "--id",
                    "x",
                    "--profile",
                    "baseline",
                ]
            )
            runner = gate.GateRunner(args, root, root, root / "run", root / "ledger.jsonl")
            hashes, missing = runner._frozen_hashes(root)
            self.assertEqual(missing, [])
            self.assertIn("internal/proto/frame.go", hashes)
            self.assertIn("CONTRACT.md", hashes)
            self.assertIn("internal/game/state_wire_test.go", hashes)


if __name__ == "__main__":
    unittest.main()
