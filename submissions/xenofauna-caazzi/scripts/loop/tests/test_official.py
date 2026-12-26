#!/usr/bin/env python3
import contextlib
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import common
import official

SYNTHETIC_COMMENT = """## Official benchmark: **9,500 players**

Commit `e4db7ba` · server AWS `c6in.2xlarge`, load generator `c6in.8xlarge` · HOTSPOT_SEED `834771121` · [run log](https://github.com/owner/repo/actions/runs/50085104061)

**Conformance check** (200 bots, 120 s): PASS

**Ramp** (+1,000 players a minute, each step judged over its last 45 s): best step **10,500**

| players | verdict | tick p95 | tick p99 | visibility | why it failed |
|---:|---|---:|---:|---:|---|
| 1,000 | pass | 2 ms | 2 ms | 100.00% |  |
| 10,500 | pass | 31 ms | 81 ms | 100.00% |  |
| 11,000 | fail | 129 ms | 195 ms | 100.00% | tick p95 129ms; tick p99 195ms |

**5-minute holds** (fresh server each, stepping down 1,000 until one passes):

| players | result | tick p95 | tick p99 | visibility | bytes/player/s | why it failed |
|---:|---|---:|---:|---:|---:|---|
| 10,500 | fail | 1011 ms | 1021 ms | 100.00% | 34,341 | tick p95 1011ms; tick p99 1021ms; input latency p95 116ms; missed ticks 1.64% + dropped connections 0.00% |
| 9,500 | **pass** | 22 ms | 28 ms | 100.00% | 30,731 |  |

<sub>Score = the highest player count that passes the 5-minute hold (docs/CORE.md → Scoring). Benchmarks run when a maintainer adds the `benchmark` label; a new commit needs a new label.</sub>
"""


class ParseCommentTests(unittest.TestCase):
    def test_parse_synthetic_report(self):
        parsed = official.parse_comment(SYNTHETIC_COMMENT)
        self.assertEqual(parsed["status"], "scored")
        self.assertTrue(parsed["scored"])
        self.assertIsNone(parsed["head_sha"])
        self.assertEqual(parsed["short_sha"], "e4db7ba")
        self.assertEqual(parsed["commit_sha"], "e4db7ba")
        self.assertEqual(parsed["run_id"], 50085104061)
        self.assertTrue(parsed["run_url"].endswith("/actions/runs/50085104061"))
        self.assertEqual(parsed["seed"], "834771121")
        self.assertIs(parsed["conformance_pass"], True)
        self.assertEqual(parsed["official_score"], 9500)
        self.assertEqual(parsed["ramp_best"], 10500)
        self.assertIs(parsed["ramp_valid"], True)
        self.assertIsNone(parsed["bytes_per_player_s"])

        self.assertEqual(len(parsed["ramp_steps"]), 3)
        first = parsed["ramp_steps"][0]
        self.assertEqual(first["players"], 1000)
        self.assertTrue(first["passed"])
        self.assertEqual(first["tick_p95_ms"], 2.0)
        self.assertEqual(first["visibility"], 1.0)
        self.assertEqual(first["visibility_pct"], 100.0)
        self.assertEqual(first["failures"], [])
        failed = parsed["ramp_steps"][2]
        self.assertFalse(failed["passed"])
        self.assertEqual(failed["verdict"], "fail")
        self.assertEqual(failed["tick_p99_ms"], 195.0)
        self.assertEqual(failed["failures"], ["tick p95 129ms", "tick p99 195ms"])

        self.assertEqual(len(parsed["holds"]), 2)
        hold_fail, hold_pass = parsed["holds"]
        self.assertEqual(hold_fail["players"], 10500)
        self.assertFalse(hold_fail["passed"])
        self.assertEqual(hold_fail["tick_p95_ms"], 1011.0)
        self.assertEqual(hold_fail["tick_p99_ms"], 1021.0)
        self.assertEqual(hold_fail["bytes_per_player_s"], 34341)
        self.assertEqual(hold_fail["input_p95_ms"], 116.0)
        self.assertEqual(hold_fail["missed_pct"], 1.64)
        self.assertEqual(hold_fail["drops_pct"], 0.0)
        self.assertEqual(len(hold_fail["failures"]), 4)
        self.assertEqual(hold_pass["players"], 9500)
        self.assertTrue(hold_pass["passed"])
        self.assertEqual(hold_pass["bytes_per_player_s"], 30731)
        self.assertEqual(hold_pass["failures"], [])

    def test_full_sha_and_top_level_bytes(self):
        text = (
            "## Official benchmark: **10,000 players**\n\n"
            "Commit `0123456789abcdef0123456789abcdef01234567` · "
            "HOTSPOT_SEED `42` · [run log](https://example.com/actions/runs/99)\n\n"
            "- Bytes/player/s: 29,225\n"
        )
        parsed = official.parse_comment(text)
        self.assertEqual(parsed["head_sha"], "0123456789abcdef0123456789abcdef01234567")
        self.assertEqual(parsed["short_sha"], "0123456")
        self.assertEqual(parsed["bytes_per_player_s"], 29225)
        self.assertEqual(parsed["official_score"], 10000)
        self.assertEqual(parsed["run_id"], 99)
        self.assertIsNone(parsed["conformance_pass"])

    def test_no_score_header(self):
        text = "## Official benchmark: no score\nStopped because the conformance check failed.\n"
        parsed = official.parse_comment(text)
        self.assertEqual(parsed["status"], "no_score")
        self.assertFalse(parsed["scored"])
        self.assertEqual(parsed["official_score"], 0)
        self.assertEqual(parsed["stopped_reason"], "the conformance check failed")
        self.assertTrue(any("conformance check failed" in note for note in parsed["notes"]))

    def test_not_run_comment(self):
        text = "Official benchmark not run: PR must change exactly one folder.\n"
        parsed = official.parse_comment(text)
        self.assertEqual(parsed["status"], "not_run")
        self.assertFalse(parsed["scored"])
        self.assertEqual(parsed["official_score"], 0)
        self.assertEqual(parsed["stopped_reason"], "PR must change exactly one folder")
        self.assertEqual(parsed["ramp_steps"], [])
        self.assertEqual(parsed["holds"], [])

    def test_ramp_invalid_and_notes(self):
        text = (
            "## Official benchmark: **5,000 players**\n\n"
            "**Ramp** (+1,000 players): best step **6,000**\n\n"
            "| players | verdict | tick p95 | tick p99 | visibility | why it failed |\n"
            "|---:|---|---:|---:|---:|---|\n"
            "| 5,000 | pass | 10 ms | 12 ms | 100.00% |  |\n\n"
            "Ramp invalid: odds outside 5 sigma\n\n"
            "Note: the server's network card hit AWS bandwidth limits during the run.\n"
        )
        parsed = official.parse_comment(text)
        self.assertIs(parsed["ramp_valid"], False)
        self.assertEqual(parsed["official_score"], 5000)
        self.assertIn("Ramp invalid: odds outside 5 sigma", parsed["notes"])
        self.assertTrue(any("bandwidth limits" in note for note in parsed["notes"]))

    def test_parse_failure_on_garbage(self):
        with self.assertRaises(official.OfficialParseError):
            official.parse_comment("")
        with self.assertRaises(official.OfficialParseError):
            official.parse_comment("just a normal PR comment, nothing official")

    def test_values_equivalent(self):
        self.assertTrue(official.values_equivalent("pass", "PASS"))
        self.assertTrue(official.values_equivalent("pass", True))
        self.assertTrue(official.values_equivalent("fail", False))
        self.assertTrue(official.values_equivalent("failed", "FAIL"))
        self.assertFalse(official.values_equivalent("pass", False))
        self.assertTrue(official.values_equivalent(9500, 9500.0))
        self.assertFalse(official.values_equivalent(True, 1))
        self.assertFalse(official.values_equivalent("abc", "ABC"))
        self.assertTrue(official.values_equivalent("abc", "abc"))


class RecordCommandTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.ledger = self.root / "LOOP_LEDGER.jsonl"
        self.comment = self.root / "comment.md"
        self.comment.write_text(SYNTHETIC_COMMENT, encoding="utf-8")

    def tearDown(self):
        self.tmp.cleanup()

    def run_cli(self, argv):
        stdout = io.StringIO()
        stderr = io.StringIO()
        with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
            code = official.main(argv)
        return code, stdout.getvalue(), stderr.getvalue()

    def test_record_finds_latest_experiment_and_compares(self):
        common.append_ledger(
            self.ledger,
            {
                "type": "experiment",
                "id": "exp-1",
                "prereg": {"official_prediction": {"official_score": 11000}},
            },
        )
        common.append_ledger(
            self.ledger,
            {
                "type": "experiment",
                "id": "exp-1",
                "prereg": {
                    "official_prediction": {
                        "official_score": 9500,
                        "conformance_pass": "pass",
                        "ramp_best": 11000,
                        "not_in_actual": 7,
                        "holds": ["ignored-non-scalar"],
                    }
                },
            },
        )
        common.append_ledger(
            self.ledger,
            {"type": "experiment", "id": "exp-other", "prereg": {}},
        )
        code, stdout, stderr = self.run_cli(
            [
                "record",
                "--experiment",
                "exp-1",
                "--comment-file",
                str(self.comment),
                "--ledger",
                str(self.ledger),
                "--json",
            ]
        )
        self.assertEqual(code, 0, stderr)
        record = json.loads(stdout)
        self.assertEqual(record["type"], "official_result")
        self.assertEqual(record["experiment_id"], "exp-1")
        self.assertEqual(record["parsed"]["official_score"], 9500)
        self.assertEqual(record["prediction"]["official_score"], 9500)
        compare = record["compare"]
        self.assertEqual(
            sorted(m["key"] for m in compare["matched"]),
            ["conformance_pass", "official_score"],
        )
        self.assertEqual([m["key"] for m in compare["mismatches"]], ["ramp_best"])
        self.assertEqual(compare["mismatches"][0]["prediction"], 11000)
        self.assertEqual(compare["mismatches"][0]["actual"], 10500)
        self.assertEqual(
            sorted(item["key"] for item in compare["skipped_keys"]),
            ["holds", "not_in_actual"],
        )
        self.assertFalse(compare["all_matched"])

        ledger_records = common.read_ledger(self.ledger)
        self.assertEqual(ledger_records[-1], record)

    def test_record_no_overlapping_keys_and_missing_prediction(self):
        common.append_ledger(
            self.ledger,
            {
                "type": "experiment",
                "id": "exp-nomatch",
                "prereg": {"official_prediction": {"only_here": "x"}},
            },
        )
        common.append_ledger(
            self.ledger,
            {"type": "experiment", "id": "exp-nopred", "prereg": {}},
        )
        code, stdout, _ = self.run_cli(
            [
                "record",
                "--experiment",
                "exp-nomatch",
                "--comment-file",
                str(self.comment),
                "--ledger",
                str(self.ledger),
                "--json",
            ]
        )
        self.assertEqual(code, 0)
        record = json.loads(stdout)
        self.assertEqual(record["compare"]["matched"], [])
        self.assertEqual(record["compare"]["mismatches"], [])
        self.assertIn("no overlapping prediction keys", record["compare"]["note"])

        code, stdout, _ = self.run_cli(
            [
                "record",
                "--experiment",
                "exp-nopred",
                "--comment-file",
                str(self.comment),
                "--ledger",
                str(self.ledger),
            ]
        )
        self.assertEqual(code, 0)
        self.assertIn("status=scored", stdout)
        self.assertIn("no official_prediction", stdout)
        # Human output is summary lines followed by a JSON record.
        json_start = stdout.index("{")
        record = json.loads(stdout[json_start:])
        self.assertIsNone(record["prediction"])
        self.assertIn("no official_prediction", record["compare"]["note"])

    def test_record_missing_experiment_exits_1_without_appending(self):
        before = self.ledger.read_text(encoding="utf-8") if self.ledger.exists() else None
        code, stdout, stderr = self.run_cli(
            [
                "record",
                "--experiment",
                "does-not-exist",
                "--comment-file",
                str(self.comment),
                "--ledger",
                str(self.ledger),
            ]
        )
        self.assertEqual(code, 1)
        self.assertEqual(stdout, "")
        self.assertIn("not found", stderr)
        after = self.ledger.read_text(encoding="utf-8") if self.ledger.exists() else None
        self.assertEqual(before, after)

    def test_record_parse_failure_exits_1(self):
        common.append_ledger(self.ledger, {"type": "experiment", "id": "exp-1", "prereg": {}})
        bad = self.root / "bad.md"
        bad.write_text("not an official comment\n", encoding="utf-8")
        code, _stdout, stderr = self.run_cli(
            [
                "record",
                "--experiment",
                "exp-1",
                "--comment-file",
                str(bad),
                "--ledger",
                str(self.ledger),
            ]
        )
        self.assertEqual(code, 1)
        self.assertIn("parse failed", stderr)
        self.assertEqual(len(common.read_ledger(self.ledger)), 1)

    def test_parse_cli(self):
        code, stdout, stderr = self.run_cli(["parse", "--comment-file", str(self.comment)])
        self.assertEqual(code, 0, stderr)
        parsed = json.loads(stdout)
        self.assertEqual(parsed["official_score"], 9500)
        self.assertEqual(parsed["short_sha"], "e4db7ba")

    def test_parse_cli_failure(self):
        bad = self.root / "bad.md"
        bad.write_text("nope\n", encoding="utf-8")
        code, stdout, stderr = self.run_cli(["parse", "--comment-file", str(bad)])
        self.assertEqual(code, 1)
        self.assertEqual(stdout, "")
        self.assertIn("parse failed", stderr)


if __name__ == "__main__":
    unittest.main()
