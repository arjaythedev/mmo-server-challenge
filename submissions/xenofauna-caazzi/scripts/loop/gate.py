#!/usr/bin/env python3
"""Deterministic local loop evaluator for Xenofauna slices.

Python 3 standard library only.  The gate holds an exclusive measurement lock
for the whole pipeline, refuses to run on a loaded host, verifies the worktree
scope and frozen contract paths, runs the hard local gates, optionally runs
paired A/B benchmarks and evaluates a frozen preregistration, and records the
outcome in the append-only ledger.
"""

from __future__ import annotations

import argparse
import copy
import fcntl
import glob
import json
import math
import os
import random
import re
import shutil
import socket
import subprocess
import sys
import time
from pathlib import Path
from typing import Any, NoReturn, TypeGuard

_HERE = Path(__file__).resolve().parent
if str(_HERE) not in sys.path:
    sys.path.insert(0, str(_HERE))

import common  # noqa: E402
import telemetry  # noqa: E402

SCHEMA_VERSION = 1
DEFAULT_LOCK_PATH = Path("/tmp/opencode/xf-loop/measure.lock")

SUBMISSION_PREFIX = "submissions/xenofauna-caazzi/"
CONFORMANCE_TIMEOUT_S = 900
MAKE_CHECK_TIMEOUT_S = 1800
BUILD_TIMEOUT_S = 900
HOLD_TIMEOUT_S = 900
PCT_TIMEOUT_S = 1200
AB_TIMEOUT_S = 1800

# Held-out conformance constants used by the promotion profile.
HELDOUT_SEED = 1337
HELDOUT_BOT_SEED = 20261217

BASE_SEED = 42
BASE_BOT_SEED = 42
CONFORMANCE_COUNT = 200
CONFORMANCE_SECS = 120
HOLD_COUNT = 1000
HOLD_SECS = 120
HOLD_HEARTBEAT = "2s"

PCT_SHAPES = "8000:2,10500:2,11000:2,12000:2"
PCT_SIZES = (8000, 10500, 11000, 12000)
PCT_FIELDS = (
    "p50_us",
    "p95_us",
    "p99_us",
    "p999_us",
    "max_us",
    "ns_per_tick",
    "allocs_per_tick",
)

FROZEN_FILES = (
    "CONTRACT.md",
    "data/core.json",
    "web/proto.js",
    "web/proto.test.js",
    "internal/game/visibility_exact_test.go",
    "internal/game/state_wire_test.go",
)
FROZEN_DIRS = ("internal/proto", "internal/sim")

TELEMETRY_FAIL_TOTALS = (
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

SUPPORTED_OPS = ("<=", "<", ">=", ">", "==", "!=")
_ORDER_OPS = ("<=", "<", ">=", ">")

_SAFE_LABEL_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]*$")
_PCT_LINE_RE = re.compile(
    r"tick_pct size=(\d+) workers=(\d+)"
    r" p50_us=(\d+) p95_us=(\d+) p99_us=(\d+) p999_us=(\d+) max_us=(\d+)"
    r" ns_per_tick=(-?\d+) allocs_per_tick=(\S+)"
)
_AB_MEDIAN_RE = re.compile(
    r"^median (base|cand):\s+([\d.]+)\s+ms/tick,\s+([\d.]+)\s+B/op,"
    r"\s+([\d.]+)\s+allocs/op",
    re.MULTILINE,
)
_AB_RATIO_RE = re.compile(r"^median paired ratio cand/base:\s+([\d.]+)", re.MULTILINE)
_AB_PAIR_RE = re.compile(
    r"^pair (\d+) \([^)]*\):\s+base\s+([\d.]+)\s+ms\s+cand\s+([\d.]+)\s+ms"
    r"\s+ratio\s+([-\d.]+)",
    re.MULTILINE,
)
_STEP_LINE_RE = re.compile(
    r"^[ \t]*(\d+)[ \t]+players[ \t]*\|[ \t]*(PASS|FAIL|VOID)[ \t]*\|(.*)$",
    re.MULTILINE,
)
_CHECK_ROW_RE = re.compile(
    r"^[ \t]*(PASS|FAIL|NOT RUN)[ \t]+([A-Za-z0-9 +()./_-]+?)"
    r"[ \t]{2,}(.*?)[ \t]*$",
    re.MULTILINE,
)
_NUMBER_RE = re.compile(r"[-+]?\d[\d,]*(?:\.\d+)?")


class GateStop(Exception):
    """Internal control flow: stop the pipeline with a terminal status."""

    def __init__(self, status: str):
        super().__init__(status)
        self.status = status


# ---------------------------------------------------------------------------
# Pure parsers and validators
# ---------------------------------------------------------------------------


def _is_number(value: Any) -> TypeGuard[int | float]:
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def parse_tick_pct_log(text: str) -> dict[int, dict[str, Any]]:
    """Parse TestTickPercentiles log lines keyed by player size."""
    parsed: dict[int, dict[str, Any]] = {}
    for match in _PCT_LINE_RE.finditer(text):
        size = int(match.group(1))
        alloc_token = match.group(9)
        if alloc_token == "skipped":
            allocs: float | None = None
            allocs_skipped = True
        else:
            try:
                allocs = float(alloc_token)
                allocs_skipped = False
            except ValueError:
                allocs = None
                allocs_skipped = True
        parsed[size] = {
            "workers": int(match.group(2)),
            "p50_us": float(match.group(3)),
            "p95_us": float(match.group(4)),
            "p99_us": float(match.group(5)),
            "p999_us": float(match.group(6)),
            "max_us": float(match.group(7)),
            "ns_per_tick": float(match.group(8)),
            "allocs_per_tick": allocs,
            "allocs_skipped": allocs_skipped,
        }
    return parsed


def parse_bench_ab(text: str) -> dict[str, Any]:
    """Parse scripts/bench-ab.sh output."""
    result: dict[str, Any] = {
        "base_ms": None,
        "cand_ms": None,
        "base_bytes": None,
        "cand_bytes": None,
        "base_allocs": None,
        "cand_allocs": None,
        "ratio": None,
        "pairs": [],
        "pairs_count": 0,
        "favoring_pairs": 0,
    }
    for match in _AB_MEDIAN_RE.finditer(text):
        side = match.group(1)
        ms = float(match.group(2))
        bop = float(match.group(3))
        allocs = float(match.group(4))
        if side == "base":
            result["base_ms"] = ms
            result["base_bytes"] = bop
            result["base_allocs"] = allocs
        else:
            result["cand_ms"] = ms
            result["cand_bytes"] = bop
            result["cand_allocs"] = allocs
    ratio_match = _AB_RATIO_RE.search(text)
    if ratio_match:
        result["ratio"] = float(ratio_match.group(1))
    for match in _AB_PAIR_RE.finditer(text):
        pair = int(match.group(1))
        base_ms = float(match.group(2))
        cand_ms = float(match.group(3))
        ratio = float(match.group(4))
        favoring = ratio < 1.0
        result["pairs"].append(
            {
                "pair": pair,
                "base_ms": base_ms,
                "cand_ms": cand_ms,
                "ratio": ratio,
                "favoring": favoring,
            }
        )
        if favoring:
            result["favoring_pairs"] += 1
    result["pairs_count"] = len(result["pairs"])
    return result


def _parse_number(pattern: str, text: str) -> float | None:
    match = re.search(pattern, text)
    if not match:
        return None
    try:
        return float(match.group(1).replace(",", ""))
    except (ValueError, IndexError):
        return None


def parse_bot_hold(text: str) -> dict[str, Any]:
    """Parse tide-bot check-mode output into hold metrics and check rows."""
    result: dict[str, Any] = {
        "players": None,
        "verdict": None,
        "tick_p50_ms": None,
        "tick_p95_ms": None,
        "tick_p99_ms": None,
        "input_p95_ms": None,
        "input_p99_ms": None,
        "visibility_pct": None,
        "visibility_checks": None,
        "moves": None,
        "uses": None,
        "missed_pct": None,
        "drops_pct": None,
        "odds_line": None,
        "odds_check_status": None,
        "checks": {},
        "fail_checks": [],
        "not_run_checks": [],
    }
    steps = list(_STEP_LINE_RE.finditer(text))
    main_text = ""
    if steps:
        last = steps[-1]
        result["players"] = int(last.group(1))
        result["verdict"] = last.group(2)
        main_text = last.group(3)
        result["tick_p50_ms"] = _parse_number(r"tick jitter p50 ([\d.]+)", main_text)
        result["tick_p95_ms"] = _parse_number(r"tick jitter p50 [\d.]+ p95 ([\d.]+)", main_text)
        result["tick_p99_ms"] = _parse_number(
            r"tick jitter p50 [\d.]+ p95 [\d.]+ p99 ([\d.]+)", main_text
        )
        result["input_p95_ms"] = _parse_number(r"input p95 ([\d.]+) ms", main_text)
        result["input_p99_ms"] = _parse_number(r"input latency p99 ([\d.]+)ms", main_text)
        result["visibility_pct"] = _parse_number(r"vis ([\d.]+)%", main_text)
        checks_match = re.search(r"\((\d+) checks\)", main_text)
        if checks_match:
            result["visibility_checks"] = int(checks_match.group(1))
        moves_match = re.search(r"\bmoves (\d+)", main_text)
        if moves_match:
            result["moves"] = int(moves_match.group(1))
        uses_match = re.search(r"\buses (\d+)", main_text)
        if uses_match:
            result["uses"] = int(uses_match.group(1))
        missed_match = re.search(
            r"missed ticks ([\d.]+)% \+ dropped connections ([\d.]+)%",
            main_text,
        )
        if missed_match:
            result["missed_pct"] = float(missed_match.group(1))
            result["drops_pct"] = float(missed_match.group(2))

    odds_line = re.search(r"^odds over the whole run:\s*(PASS|FAIL)\b", text, re.MULTILINE)
    if odds_line:
        result["odds_line"] = odds_line.group(1)

    for row in _CHECK_ROW_RE.finditer(text):
        status = row.group(1)
        name = " ".join(row.group(2).split())
        detail = row.group(3).strip()
        # The regex only matches aligned check rows; ignore "PASS so far" etc.
        if name.lower().startswith("so far"):
            continue
        result["checks"][name] = {"status": status, "detail": detail}
        if status == "FAIL":
            result["fail_checks"].append(name)
        elif status == "NOT RUN":
            result["not_run_checks"].append(name)

    missed_row = result["checks"].get("missed ticks + drops")
    if missed_row:
        match = re.search(r"([\d.]+)%\s*\+\s*([\d.]+)%", missed_row["detail"])
        if match:
            result["missed_pct"] = float(match.group(1))
            result["drops_pct"] = float(match.group(2))

    vis_row = result["checks"].get("visibility")
    if vis_row and result["visibility_pct"] is None:
        match = re.search(
            r"near\s+(\d+)/(\d+)\s+missed,\s+far\s+(\d+)/(\d+)\s+missed",
            vis_row["detail"],
        )
        if match:
            missed = int(match.group(1)) + int(match.group(3))
            total = int(match.group(2)) + int(match.group(4))
            result["visibility_checks"] = total
            if total > 0:
                result["visibility_pct"] = 100.0 * (1.0 - missed / total)

    odds_row = result["checks"].get("USE odds within 5 sigma")
    if odds_row:
        result["odds_check_status"] = odds_row["status"]

    return result


def evaluate_hold_result(
    parsed: dict[str, Any], expected_players: int = HOLD_COUNT
) -> tuple[bool, list[str]]:
    """Return (ok, reasons) for the 1k hold gate rules."""
    reasons: list[str] = []
    if parsed.get("verdict") != "PASS":
        reasons.append(f"bot verdict is {parsed.get('verdict')!r}, expected PASS")
    if parsed.get("players") != expected_players:
        reasons.append(f"bot players is {parsed.get('players')!r}, expected {expected_players}")
    missed = parsed.get("missed_pct")
    if missed is None:
        reasons.append("missed ticks percentage missing from bot output")
    elif missed != 0.0:
        reasons.append(f"missed ticks {missed}% != 0")
    drops = parsed.get("drops_pct")
    if drops is None:
        reasons.append("dropped connections percentage missing from bot output")
    elif drops != 0.0:
        reasons.append(f"dropped connections {drops}% != 0")
    visibility = parsed.get("visibility_pct")
    if visibility is None:
        reasons.append("visibility percentage missing from bot output")
    elif visibility < 99.9:
        reasons.append(f"visibility {visibility}% < 99.9%")
    if parsed.get("fail_checks"):
        reasons.append("bot FAIL checks: " + ", ".join(parsed["fail_checks"]))
    if parsed.get("not_run_checks"):
        reasons.append("bot NOT RUN checks: " + ", ".join(parsed["not_run_checks"]))
    if parsed.get("odds_line") not in (None, "PASS"):
        reasons.append(f"USE odds line is {parsed.get('odds_line')!r}")
    if parsed.get("odds_check_status") not in (None, "PASS"):
        reasons.append(f"USE odds check is {parsed.get('odds_check_status')!r}")
    return (not reasons, reasons)


def is_loadgen_void(text: str) -> bool:
    """Return true when bot output reports a load-generator overload VOID."""
    parsed = parse_bot_hold(text)
    if parsed.get("verdict") is not None:
        return parsed.get("verdict") == "VOID"
    return (
        "VOID: load generator overloaded" in text or "the load generator itself fell behind" in text
    )


def validate_condition(cond: Any, where: str) -> list[str]:
    errors: list[str] = []
    if not isinstance(cond, dict):
        return [f"{where}: condition must be an object"]
    metric = cond.get("metric")
    if not isinstance(metric, str) or not metric.strip():
        errors.append(f"{where}: metric must be a non-empty string")
    op = cond.get("op")
    if op not in SUPPORTED_OPS:
        errors.append(f"{where}: unsupported op {op!r}")
    if "value" not in cond:
        errors.append(f"{where}: missing value")
    elif op in _ORDER_OPS and not _is_number(cond.get("value")):
        errors.append(f"{where}: value for {op!r} must be numeric")
    elif isinstance(cond.get("value"), (dict, list)) or cond.get("value") is None:
        errors.append(f"{where}: value must be a scalar")
    return errors


def resolve_benchmarks(prereg: dict[str, Any] | None) -> list[dict[str, Any]]:
    """Return the benchmark entries, applying the default 8k tick entry."""
    default = [{"label": "tick8k", "regex": "^BenchmarkTick/8k$", "env": {}}]
    if not isinstance(prereg, dict):
        return default
    entries = prereg.get("benchmarks")
    if entries is None:
        return default
    if not isinstance(entries, list) or not entries:
        return default
    return entries


def validate_prereg(
    prereg: Any,
    experiment_id: str,
    base_sha: str | None,
    candidate_sha: str | None,
    profile: str = "full",
) -> list[str]:
    """Validate prereg schema and optional SHA bindings."""
    errors: list[str] = []
    if not isinstance(prereg, dict):
        return ["prereg must be a JSON object"]
    if prereg.get("id") != experiment_id:
        errors.append(f"prereg id {prereg.get('id')!r} does not match --id {experiment_id!r}")
    if "base_sha" in prereg and base_sha is not None:
        value = prereg.get("base_sha")
        if not isinstance(value, str) or value.lower() != base_sha.lower():
            errors.append(f"prereg base_sha {value!r} != base HEAD {base_sha!r}")
    if "candidate_sha" in prereg and candidate_sha is not None:
        value = prereg.get("candidate_sha")
        if not isinstance(value, str) or value.lower() != candidate_sha.lower():
            errors.append(f"prereg candidate_sha {value!r} != candidate HEAD {candidate_sha!r}")

    if "benchmarks" in prereg and prereg["benchmarks"] is not None:
        benchmarks = prereg["benchmarks"]
        if not isinstance(benchmarks, list):
            errors.append("prereg benchmarks must be a list")
        else:
            if len(benchmarks) > 0:
                seen: set[str] = set()
                for index, entry in enumerate(benchmarks):
                    where = f"benchmarks[{index}]"
                    if not isinstance(entry, dict):
                        errors.append(f"{where}: must be an object")
                        continue
                    label = entry.get("label")
                    if (
                        not isinstance(label, str)
                        or not _SAFE_LABEL_RE.match(label)
                        or label in {".", ".."}
                    ):
                        errors.append(f"{where}: unsafe or missing label {label!r}")
                    elif label in seen:
                        errors.append(f"{where}: duplicate label {label!r}")
                    else:
                        seen.add(label)
                    regex = entry.get("regex")
                    if not isinstance(regex, str) or not regex.strip():
                        errors.append(f"{where}: regex must be a non-empty string")
                    env = entry.get("env", {})
                    if env is not None and not isinstance(env, dict):
                        errors.append(f"{where}: env must be an object")
                    elif isinstance(env, dict):
                        for key, value in env.items():
                            if not isinstance(key, str) or not key:
                                errors.append(f"{where}: env keys must be strings")
                            elif not isinstance(value, (str, int, float, bool)):
                                errors.append(f"{where}: env[{key!r}] must be scalar")

    for group in ("accept", "guards"):
        if group not in prereg:
            if group == "accept" and profile in ("screen", "full", "promotion"):
                errors.append("prereg accept must be a non-empty list")
            continue
        conditions = prereg[group]
        if not isinstance(conditions, list):
            errors.append(f"prereg {group} must be a list")
            continue
        if group == "accept" and profile in ("screen", "full", "promotion") and not conditions:
            errors.append("prereg accept must be a non-empty list")
        for index, cond in enumerate(conditions):
            errors.extend(validate_condition(cond, f"{group}[{index}]"))
    if profile == "screen":
        errors.extend(validate_screen_metrics(prereg))
    return errors


def prereg_metric_names(prereg: dict[str, Any] | None) -> list[str]:
    """Return accept/guard metric names in declaration order."""
    if not isinstance(prereg, dict):
        return []
    names: list[str] = []
    for group in ("accept", "guards"):
        conditions = prereg.get(group)
        if not isinstance(conditions, list):
            continue
        for cond in conditions:
            if not isinstance(cond, dict):
                continue
            metric = cond.get("metric")
            if isinstance(metric, str) and metric:
                names.append(metric)
    return names


def validate_screen_metrics(prereg: dict[str, Any] | None) -> list[str]:
    """Screen only runs A/B and percentile benchmarks; reject other metrics."""
    errors: list[str] = []
    for metric in prereg_metric_names(prereg):
        if metric.startswith("ab."):
            continue
        if metric.startswith(("pct.off.", "pct.obs.")):
            continue
        errors.append(
            f"screen profile metric {metric!r} is unsupported; "
            "use ab.* or pct.{off,obs}.*, or run the full profile"
        )
    return errors


def screen_percentile_modes(prereg: dict[str, Any] | None) -> list[str]:
    """Return the percentile telemetry modes requested by a prereg."""
    modes: list[str] = []
    for metric in prereg_metric_names(prereg):
        if metric.startswith("pct.off.") and "off" not in modes:
            modes.append("off")
        elif metric.startswith("pct.obs.") and "obs" not in modes:
            modes.append("obs")
    return [mode for mode in ("off", "obs") if mode in modes]


def validate_reuse_full_verdict(
    verdict: Any,
    *,
    experiment_id: str,
    base_sha: str | None,
    candidate_sha: str | None,
    prereg_sha256: str | None,
    benchmark_labels: list[str],
) -> list[str]:
    """Validate an accepted full-profile verdict before promoting from it."""
    errors: list[str] = []
    if not isinstance(verdict, dict):
        return ["reused verdict must be a JSON object"]
    if verdict.get("profile") != "full":
        errors.append(f"profile is {verdict.get('profile')!r}, expected 'full'")
    if verdict.get("status") != "accepted":
        errors.append(f"status is {verdict.get('status')!r}, expected 'accepted'")
    if verdict.get("exit_code") != 0:
        errors.append(f"exit_code is {verdict.get('exit_code')!r}, expected 0")
    if verdict.get("id") != experiment_id:
        errors.append(f"id is {verdict.get('id')!r}, expected {experiment_id!r}")
    for field, expected in (
        ("base_sha", base_sha),
        ("candidate_sha", candidate_sha),
        ("prereg_sha256", prereg_sha256),
    ):
        if verdict.get(field) != expected:
            errors.append(f"{field} is {verdict.get(field)!r}, expected {expected!r}")

    stages = verdict.get("stages")
    if not isinstance(stages, list):
        errors.append("stages must be a list")
    else:
        by_name = {
            stage.get("name"): stage
            for stage in stages
            if isinstance(stage, dict) and isinstance(stage.get("name"), str)
        }
        required = [
            "make_check",
            "build",
            "conformance",
            "hold",
            "hold_bot_checks",
            "telemetry",
            "percentiles-off",
            "percentiles-obs",
            "prereg_conditions",
            *(f"ab-{label}" for label in benchmark_labels),
        ]
        for name in required:
            stage = by_name.get(name)
            if stage is None:
                errors.append(f"missing required stage {name!r}")
            elif stage.get("status") != "pass":
                errors.append(f"stage {name!r} status is {stage.get('status')!r}, expected 'pass'")

    if not isinstance(verdict.get("metrics"), dict):
        errors.append("metrics must be an object")
    conditions = verdict.get("conditions")
    if not isinstance(conditions, list) or not conditions:
        errors.append("conditions must be a non-empty list")
    else:
        for index, cond in enumerate(conditions):
            if not isinstance(cond, dict) or cond.get("ok") is not True:
                errors.append(f"conditions[{index}] is not a passing condition")
    return errors


def evaluate_condition(cond: dict[str, Any], metrics: dict[str, Any]) -> dict[str, Any]:
    """Evaluate one prereg condition against the flat metrics dict."""
    metric = cond.get("metric")
    op = cond.get("op")
    expected = cond.get("value")
    result: dict[str, Any] = {
        "metric": metric,
        "op": op,
        "value": expected,
        "actual": None,
        "ok": False,
        "detail": "",
    }
    if metric not in metrics:
        result["detail"] = f"metric {metric!r} missing"
        return result
    actual = metrics[metric]
    result["actual"] = actual

    if op not in SUPPORTED_OPS:
        result["detail"] = f"unsupported op {op!r}"
        return result

    if op in _ORDER_OPS:
        if not _is_number(actual):
            result["detail"] = f"metric {metric!r} is not numeric (got {actual!r})"
            return result
        if not _is_number(expected):
            result["detail"] = f"threshold {expected!r} is not numeric"
            return result
        a = float(actual)
        b = float(expected)
        if op == "<=":
            ok = a <= b
        elif op == "<":
            ok = a < b
        elif op == ">=":
            ok = a >= b
        else:
            ok = a > b
        result["ok"] = bool(ok)
    else:
        if _is_number(actual) and _is_number(expected):
            equal = float(actual) == float(expected)
        else:
            equal = actual == expected
        if op == "==":
            result["ok"] = bool(equal)
        else:
            result["ok"] = bool(not equal)

    result["detail"] = f"{actual} {op} {expected}: " + ("ok" if result["ok"] else "failed")
    return result


def flatten_numeric(obj: Any, prefix: str, out: dict[str, Any] | None = None) -> dict[str, Any]:
    """Flatten numeric/bool scalar leaves with dotted keys."""
    if out is None:
        out = {}
    if isinstance(obj, dict):
        for key in sorted(obj, key=lambda item: str(item)):
            flatten_numeric(obj[key], f"{prefix}.{key}", out)
    elif isinstance(obj, list):
        return out
    elif isinstance(obj, bool):
        out[prefix] = obj
    elif isinstance(obj, (int, float)):
        if isinstance(obj, float) and not math.isfinite(obj):
            return out
        out[prefix] = obj
    return out


# ---------------------------------------------------------------------------
# Host, lock, ports, git helpers
# ---------------------------------------------------------------------------


def read_loadavg() -> float:
    text = Path("/proc/loadavg").read_text(encoding="utf-8")
    return float(text.split()[0])


def acquire_lock(path: Path) -> int | None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd = os.open(str(path), os.O_CREAT | os.O_RDWR, 0o644)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        os.close(fd)
        return None
    try:
        os.ftruncate(fd, 0)
        os.write(fd, f"{os.getpid()}\n".encode("ascii"))
    except OSError:
        pass
    return fd


def release_lock(fd: int) -> None:
    try:
        fcntl.flock(fd, fcntl.LOCK_UN)
    finally:
        os.close(fd)


def _allocate_tcp_port(avoid_udp: range | None = None) -> int | None:
    for _ in range(32):
        sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        try:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
        except OSError:
            return None
        finally:
            sock.close()
        if avoid_udp is not None and port in avoid_udp:
            continue
        return port
    return None


def allocate_ports(
    low: int = 7600,
    high: int = 12000,
    count: int = 16,
    rng: random.Random | None = None,
) -> tuple[int, int]:
    """Find *count* consecutive free UDP ports and a free TCP metrics port.

    Probe sockets are released before returning.
    """
    if high - low + 1 < count:
        raise RuntimeError(f"port range {low}..{high} too small for {count} ports")
    windows = high - low - count + 2
    start_offset = rng.randrange(windows) if rng is not None else random.randrange(windows)
    for step in range(windows):
        base = low + ((start_offset + step) % windows)
        sockets: list[socket.socket] = []
        ok = True
        try:
            for port in range(base, base + count):
                sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
                try:
                    sock.bind(("0.0.0.0", port))
                except OSError:
                    sock.close()
                    ok = False
                    break
                sockets.append(sock)
        finally:
            for sock in sockets:
                sock.close()
        if not ok:
            continue
        tcp = _allocate_tcp_port(range(base, base + count))
        if tcp is None:
            continue
        return base, tcp
    raise RuntimeError(f"could not allocate {count} consecutive free UDP ports in {low}..{high}")


# ---------------------------------------------------------------------------
# Gate runner
# ---------------------------------------------------------------------------


class GateRunner:
    def __init__(
        self,
        args: argparse.Namespace,
        base_dir: Path,
        candidate_dir: Path,
        run_dir: Path,
        ledger_path: Path,
    ):
        self.args = args
        self.base_dir = base_dir
        self.candidate_dir = candidate_dir
        self.run_dir = run_dir
        self.logs_dir = run_dir / "logs"
        self.ledger_path = ledger_path
        self.profile = args.profile

        self.started_at = common.utc_now_iso()
        self.finished_at: str | None = None
        self.stages: list[dict[str, Any]] = []
        self.metrics: dict[str, Any] = {}
        self.conditions: list[dict[str, Any]] = []
        self.reasons: list[str] = []
        self.commands: list[dict[str, Any]] = []
        self.artifacts: dict[str, Any] = {
            "run_dir": str(run_dir),
            "logs_dir": str(self.logs_dir),
            "verdict_json": str(run_dir / "verdict.json"),
            "verdict_md": str(run_dir / "verdict.md"),
            "prereg": None,
            "telemetry": None,
        }
        self.prereg: dict[str, Any] | None = None
        self.prereg_sha256: str | None = None
        self.base_sha: str | None = None
        self.candidate_sha: str | None = None
        self.bot: Path | None = None
        self.hostname = socket.gethostname()
        try:
            self.nproc: int | None = len(os.sched_getaffinity(0))
        except AttributeError:
            self.nproc = os.cpu_count()
        self.load_before: float | None = None
        self.load_after: float | None = None
        self.telemetry_summary: dict[str, Any] | None = None
        self.reused_full_path: Path | None = None

    # -- bookkeeping --------------------------------------------------------

    def add_stage(
        self,
        name: str,
        status: str,
        detail: str = "",
        duration: float = 0.0,
        artifact: str | None = None,
    ) -> None:
        self.stages.append(
            {
                "name": name,
                "ok": status == "pass",
                "status": status,
                "detail": detail,
                "reason": detail if status != "pass" else "",
                "duration_s": round(float(duration), 3),
                "artifact": artifact,
            }
        )

    def stop(self, status: str, reason: str) -> NoReturn:
        self.reasons.append(reason)
        raise GateStop(status)

    def relative_artifact(self, path: Path | None) -> str | None:
        if path is None:
            return None
        try:
            return str(path.relative_to(self.run_dir))
        except ValueError:
            return str(path)

    # -- subprocess ---------------------------------------------------------

    def run_command(
        self,
        stage: str,
        argv: list[str],
        cwd: Path,
        log_path: Path,
        timeout: float,
        env_overrides: dict[str, str] | None = None,
    ) -> tuple[int | None, bool, str | None, float, str]:
        log_path.parent.mkdir(parents=True, exist_ok=True)
        overrides = {str(k): str(v) for k, v in (env_overrides or {}).items()}
        self.commands.append(
            {
                "stage": stage,
                "argv": [str(part) for part in argv],
                "cwd": str(cwd),
                "env": overrides,
                "log": self.relative_artifact(log_path),
            }
        )
        env = os.environ.copy()
        env.update(overrides)
        started = time.monotonic()
        code: int | None = None
        timed_out = False
        error: str | None = None
        try:
            with open(log_path, "wb") as handle:
                proc = subprocess.run(
                    [str(part) for part in argv],
                    cwd=str(cwd),
                    env=env,
                    stdin=subprocess.DEVNULL,
                    stdout=handle,
                    stderr=subprocess.STDOUT,
                    timeout=timeout,
                )
                code = proc.returncode
        except subprocess.TimeoutExpired:
            timed_out = True
            error = f"timeout after {timeout}s"
        except OSError as exc:
            error = str(exc)
        duration = time.monotonic() - started
        try:
            text = log_path.read_text(encoding="utf-8", errors="replace")
        except OSError:
            text = ""
        return code, timed_out, error, duration, text

    @staticmethod
    def _tail(text: str, lines: int = 5) -> str:
        parts = [line.strip() for line in text.splitlines() if line.strip()]
        return " | ".join(parts[-lines:])[:600]

    def _script_argv(self, script: Path, extra: list[str]) -> list[str]:
        if os.access(script, os.X_OK):
            return [str(script), *extra]
        return ["bash", str(script), *extra]

    # -- git helpers --------------------------------------------------------

    def _git(self, cwd: Path, *args: str) -> subprocess.CompletedProcess[str]:
        return subprocess.run(
            ["git", "-C", str(cwd), *args],
            capture_output=True,
            text=True,
            timeout=60,
        )

    def _resolve_worktree(self, directory: Path, label: str) -> tuple[str, str]:
        if not directory.is_dir():
            self.stop("invalid", f"{label} directory not found: {directory}")
        try:
            inside = self._git(directory, "rev-parse", "--is-inside-work-tree")
            if inside.returncode != 0 or inside.stdout.strip() != "true":
                self.stop(
                    "invalid",
                    f"{label} is not a git worktree: {directory}",
                )
            head = self._git(directory, "rev-parse", "HEAD")
            if head.returncode != 0:
                self.stop(
                    "invalid",
                    f"cannot resolve {label} HEAD: {head.stderr.strip()}",
                )
            sha = head.stdout.strip()
            if not re.fullmatch(r"[0-9a-f]{40}", sha):
                self.stop("invalid", f"{label} HEAD is not a 40-char SHA: {sha!r}")
            status = self._git(directory, "status", "--porcelain")
            if status.returncode != 0:
                self.stop(
                    "invalid",
                    f"cannot read {label} status: {status.stderr.strip()}",
                )
            dirty = [line for line in status.stdout.splitlines() if line.strip()]
            if dirty:
                preview = ", ".join(dirty[:5])
                self.stop(
                    "invalid",
                    f"{label} worktree is dirty ({len(dirty)} path(s)): {preview}",
                )
        except (OSError, subprocess.SubprocessError) as exc:
            self.stop("invalid", f"git failed for {label}: {exc}")
        return sha, str(directory)

    def _resolve_bot(self) -> Path:
        raw: str | None = self.args.bot or os.environ.get("BOT") or None
        if raw:
            candidate = Path(raw).expanduser()
        else:
            try:
                result = self._git(self.candidate_dir, "worktree", "list", "--porcelain")
            except (OSError, subprocess.SubprocessError) as exc:
                self.stop("invalid", f"cannot list git worktrees: {exc}")
            if result.returncode != 0:
                self.stop(
                    "invalid",
                    f"cannot list git worktrees: {result.stderr.strip()}",
                )
            main_worktree: Path | None = None
            for line in result.stdout.splitlines():
                if line.startswith("worktree "):
                    main_worktree = Path(line[len("worktree ") :].strip())
                    break
            if main_worktree is None:
                self.stop("invalid", "could not find main worktree path")
            candidate = main_worktree / "target" / "release" / "tide-bot"
        candidate = candidate.resolve()
        if not candidate.is_file() or not os.access(candidate, os.X_OK):
            self.stop(
                "invalid",
                f"official bot not executable: {candidate}",
            )
        return candidate

    # -- preflight ----------------------------------------------------------

    def preflight(self) -> None:
        started = time.monotonic()
        try:
            self.load_before = read_loadavg()
        except (OSError, ValueError) as exc:
            self.add_stage(
                "preflight_host",
                "invalid",
                f"cannot read /proc/loadavg: {exc}",
                time.monotonic() - started,
            )
            self.stop("invalid", f"cannot read /proc/loadavg: {exc}")
        if self.load_before > self.args.max_load:
            detail = f"1-minute load {self.load_before:.2f} > max {self.args.max_load:.2f}"
            self.add_stage(
                "preflight_host",
                "invalid",
                detail,
                time.monotonic() - started,
            )
            self.stop("invalid", f"high preflight load: {detail}")
        self.add_stage(
            "preflight_host",
            "pass",
            f"load1={self.load_before:.2f} nproc={self.nproc} host={self.hostname}",
            time.monotonic() - started,
        )

        # Git state and SHAs.
        started = time.monotonic()
        self.base_sha, _ = self._resolve_worktree(self.base_dir, "base")
        self.candidate_sha, _ = self._resolve_worktree(self.candidate_dir, "candidate")
        if self.profile == "baseline" and self.base_sha != self.candidate_sha:
            detail = (
                f"baseline requires base and candidate at the same HEAD; "
                f"base={self.base_sha} candidate={self.candidate_sha}"
            )
            self.add_stage("preflight_git", "invalid", detail, time.monotonic() - started)
            self.stop("invalid", detail)
        self.add_stage(
            "preflight_git",
            "pass",
            f"base={self.base_sha} candidate={self.candidate_sha} clean",
            time.monotonic() - started,
        )

        # Prereg load, copy and validation.
        started = time.monotonic()
        if self.args.prereg:
            prereg_path = Path(self.args.prereg).expanduser().resolve()
            if not prereg_path.is_file():
                detail = f"prereg not found: {prereg_path}"
                self.add_stage(
                    "preflight_prereg",
                    "invalid",
                    detail,
                    time.monotonic() - started,
                )
                self.stop("invalid", detail)
            raw = prereg_path.read_bytes()
            copy_path = self.run_dir / "prereg.json"
            copy_path.write_bytes(raw)
            self.artifacts["prereg"] = str(copy_path)
            try:
                parsed = json.loads(raw.decode("utf-8"))
            except (UnicodeDecodeError, json.JSONDecodeError) as exc:
                self.prereg_sha256 = common.sha256_file(copy_path)
                detail = f"prereg is not valid JSON: {exc}"
                self.add_stage(
                    "preflight_prereg",
                    "invalid",
                    detail,
                    time.monotonic() - started,
                )
                self.stop("invalid", detail)
            if not isinstance(parsed, dict):
                self.prereg_sha256 = common.sha256_file(copy_path)
                detail = "prereg must be a JSON object"
                self.add_stage(
                    "preflight_prereg",
                    "invalid",
                    detail,
                    time.monotonic() - started,
                )
                self.stop("invalid", detail)
            self.prereg = parsed
            self.prereg_sha256 = common.sha256_json(parsed)
            errors = validate_prereg(
                parsed,
                self.args.id,
                self.base_sha,
                self.candidate_sha,
                self.profile,
            )
            if errors:
                detail = "; ".join(errors)
                self.add_stage(
                    "preflight_prereg",
                    "invalid",
                    detail,
                    time.monotonic() - started,
                )
                self.stop("invalid", f"prereg invalid: {detail}")
            self.add_stage(
                "preflight_prereg",
                "pass",
                f"sha256={self.prereg_sha256}",
                time.monotonic() - started,
                artifact=self.artifacts["prereg"],
            )
        else:
            if self.profile in ("screen", "full", "promotion"):
                detail = f"{self.profile} profile requires --prereg"
                self.add_stage(
                    "preflight_prereg",
                    "invalid",
                    detail,
                    time.monotonic() - started,
                )
                self.stop("invalid", detail)
            self.add_stage(
                "preflight_prereg",
                "pass",
                "no prereg required for baseline",
                time.monotonic() - started,
            )

        # Changed path scope.
        started = time.monotonic()
        if self.base_sha != self.candidate_sha:
            try:
                ancestor = self._git(
                    self.candidate_dir,
                    "merge-base",
                    "--is-ancestor",
                    self.base_sha,
                    self.candidate_sha,
                )
            except (OSError, subprocess.SubprocessError) as exc:
                self.add_stage(
                    "scope",
                    "invalid",
                    f"git ancestry check failed: {exc}",
                    time.monotonic() - started,
                )
                self.stop("invalid", f"git ancestry check failed: {exc}")
            if ancestor.returncode != 0:
                detail = (
                    f"candidate {self.candidate_sha} is not a descendant of base {self.base_sha}"
                )
                self.add_stage("scope", "invalid", detail, time.monotonic() - started)
                self.stop("invalid", detail)
            diff = self._git(
                self.candidate_dir,
                "diff",
                "--name-only",
                f"{self.base_sha}..{self.candidate_sha}",
            )
            if diff.returncode != 0:
                detail = f"git diff failed: {diff.stderr.strip()}"
                self.add_stage("scope", "invalid", detail, time.monotonic() - started)
                self.stop("invalid", detail)
            changed = [line.strip() for line in diff.stdout.splitlines() if line.strip()]
        else:
            changed = []
        outside = [path for path in changed if not path.startswith(SUBMISSION_PREFIX)]
        if outside:
            detail = f"changed paths outside {SUBMISSION_PREFIX}: " + ", ".join(outside[:10])
            self.add_stage("scope", "fail", detail, time.monotonic() - started)
            self.stop("rejected", detail)
        self.add_stage(
            "scope",
            "pass",
            f"{len(changed)} changed path(s) within {SUBMISSION_PREFIX}",
            time.monotonic() - started,
        )

        # Frozen path audit.
        started = time.monotonic()
        base_frozen, base_missing = self._frozen_hashes(self.base_dir)
        cand_frozen, cand_missing = self._frozen_hashes(self.candidate_dir)
        differences: list[str] = []
        for item in sorted(set(base_missing) | set(cand_missing)):
            differences.append(f"missing:{item}")
        for key in sorted(set(base_frozen) | set(cand_frozen)):
            if key not in base_frozen or key not in cand_frozen:
                differences.append(f"added/removed:{key}")
            elif base_frozen[key] != cand_frozen[key]:
                differences.append(f"changed:{key}")
        if differences:
            detail = "frozen path differences: " + ", ".join(differences[:14])
            self.add_stage("frozen", "fail", detail, time.monotonic() - started)
            self.stop("rejected", detail)
        self.add_stage(
            "frozen",
            "pass",
            f"{len(base_frozen)} frozen file(s) identical",
            time.monotonic() - started,
        )

        # Bot resolution. Screen runs no tide-bot stages.
        started = time.monotonic()
        if self.profile == "screen":
            self.add_stage(
                "preflight_bot",
                "pass",
                "not required for screen profile",
                time.monotonic() - started,
            )
            return
        try:
            self.bot = self._resolve_bot()
        except GateStop as stop:
            self.add_stage(
                "preflight_bot",
                "invalid",
                self.reasons[-1] if self.reasons else "bot missing",
                time.monotonic() - started,
            )
            raise stop
        self.add_stage(
            "preflight_bot",
            "pass",
            str(self.bot),
            time.monotonic() - started,
        )

    def _frozen_hashes(self, root: Path) -> tuple[dict[str, str], list[str]]:
        hashes: dict[str, str] = {}
        missing: list[str] = []
        for rel in FROZEN_FILES:
            path = root / rel
            if path.is_file():
                hashes[rel] = common.sha256_file(path)
            else:
                missing.append(rel)
        for rel_dir in FROZEN_DIRS:
            directory = root / rel_dir
            if not directory.is_dir():
                missing.append(rel_dir)
                continue
            for path in sorted(directory.rglob("*")):
                if not path.is_file():
                    continue
                rel = path.relative_to(root).as_posix()
                hashes[rel] = common.sha256_file(path)
        return hashes, missing

    # -- stages -------------------------------------------------------------

    def stage_make_check(self) -> None:
        log_path = self.logs_dir / "make-check.log"
        code, timed_out, error, duration, text = self.run_command(
            "make_check",
            ["make", "check"],
            self.candidate_dir,
            log_path,
            MAKE_CHECK_TIMEOUT_S,
        )
        artifact = self.relative_artifact(log_path)
        if timed_out or error:
            detail = f"make check infra error: {error}"
            self.add_stage("make_check", "invalid", detail, duration, artifact)
            self.stop("invalid", detail)
        if code != 0:
            detail = f"make check exited {code}: {self._tail(text)}"
            self.add_stage("make_check", "fail", detail, duration, artifact)
            self.stop("rejected", detail)
        self.add_stage("make_check", "pass", "exit 0", duration, artifact)

    def stage_build(self) -> None:
        script = self.candidate_dir / "build.sh"
        if not script.is_file():
            detail = f"build script not found: {script}"
            self.add_stage("build", "invalid", detail)
            self.stop("invalid", detail)
        log_path = self.logs_dir / "build.log"
        argv = [str(script)] if os.access(script, os.X_OK) else ["bash", str(script)]
        code, timed_out, error, duration, text = self.run_command(
            "build", argv, self.candidate_dir, log_path, BUILD_TIMEOUT_S
        )
        artifact = self.relative_artifact(log_path)
        if timed_out or error:
            detail = f"build infra error: {error}"
            self.add_stage("build", "invalid", detail, duration, artifact)
            self.stop("invalid", detail)
        if code != 0:
            detail = f"build exited {code}: {self._tail(text)}"
            self.add_stage("build", "fail", detail, duration, artifact)
            self.stop("rejected", detail)
        self.add_stage("build", "pass", "exit 0", duration, artifact)

    def _run_conformance(
        self,
        stage_name: str,
        log_name: str,
        seed: int,
        bot_seed: int,
    ) -> None:
        script = self.candidate_dir / "scripts" / "conformance.sh"
        if not script.is_file():
            detail = f"conformance script not found: {script}"
            self.add_stage(stage_name, "invalid", detail)
            self.stop("invalid", detail)
        try:
            udp, _tcp = allocate_ports()
        except RuntimeError as exc:
            detail = f"could not allocate UDP ports: {exc}"
            self.add_stage(stage_name, "invalid", detail)
            self.stop("invalid", detail)
        env = {
            "BOT": str(self.bot),
            "SKIP_BUILD": "1",
            "COUNT": str(CONFORMANCE_COUNT),
            "SECS": str(CONFORMANCE_SECS),
            "THREADS": "2",
            "SEED": str(seed),
            "BOT_SEED": str(bot_seed),
            "PORT": str(udp),
        }
        log_path = self.logs_dir / log_name
        argv = self._script_argv(script, [])
        code, timed_out, error, duration, text = self.run_command(
            stage_name,
            argv,
            self.candidate_dir,
            log_path,
            CONFORMANCE_TIMEOUT_S,
            env,
        )
        artifact = self.relative_artifact(log_path)
        if timed_out or error:
            detail = f"conformance infra error: {error}"
            self.add_stage(stage_name, "invalid", detail, duration, artifact)
            self.stop("invalid", detail)
        if is_loadgen_void(text):
            detail = (
                f"seed={seed} bot_seed={bot_seed}: conformance VOID "
                f"(host/load generator overloaded) ({self._tail(text)})"
            )
            self.add_stage(stage_name, "invalid", detail, duration, artifact)
            self.stop("invalid", detail)
        problems: list[str] = []
        if code != 0:
            problems.append(f"exit {code}")
        if not re.search(r"^CONFORMANT:", text, re.MULTILINE):
            problems.append("missing CONFORMANT line")
        if re.search(r"^[ \t]+(FAIL|NOT RUN)[ \t]", text, re.MULTILINE):
            problems.append("output contains FAIL or NOT RUN row")
        if not re.search(r"^odds over the whole run:\s*PASS\s*$", text, re.MULTILINE):
            problems.append("odds check did not PASS")
        if problems:
            detail = f"seed={seed} bot_seed={bot_seed}: " + "; ".join(problems)
            detail += f" ({self._tail(text)})"
            self.add_stage(stage_name, "fail", detail, duration, artifact)
            self.stop("rejected", detail)
        self.add_stage(
            stage_name,
            "pass",
            f"seed={seed} bot_seed={bot_seed} conformance PASS",
            duration,
            artifact,
        )

    def stage_conformance(self) -> None:
        self._run_conformance("conformance", "conformance.log", BASE_SEED, BASE_BOT_SEED)
        if self.profile == "promotion":
            self._run_conformance(
                "conformance_heldout",
                "conformance-heldout.log",
                HELDOUT_SEED,
                HELDOUT_BOT_SEED,
            )

    def stage_hold(self) -> None:
        script = self.candidate_dir / "scripts" / "bench.sh"
        if not script.is_file():
            detail = f"bench script not found: {script}"
            self.add_stage("hold", "invalid", detail)
            self.stop("invalid", detail)
        try:
            udp, tcp = allocate_ports()
        except RuntimeError as exc:
            detail = f"could not allocate ports for hold: {exc}"
            self.add_stage("hold", "invalid", detail)
            self.stop("invalid", detail)
        env = {"BOT": str(self.bot)}
        log_path = self.logs_dir / "hold.log"
        extra = [
            "--count",
            str(HOLD_COUNT),
            "--secs",
            str(HOLD_SECS),
            "--threads",
            "2",
            "--seed",
            str(BASE_SEED),
            "--bot-seed",
            str(BASE_BOT_SEED),
            "--heartbeat",
            HOLD_HEARTBEAT,
            "--port",
            str(udp),
            "--metrics",
            f"127.0.0.1:{tcp}",
            "--skip-build",
        ]
        argv = self._script_argv(script, extra)
        code, timed_out, error, duration, text = self.run_command(
            "hold",
            argv,
            self.candidate_dir,
            log_path,
            HOLD_TIMEOUT_S,
            env,
        )
        artifact = self.relative_artifact(log_path)
        if timed_out or error:
            detail = f"hold infra error: {error}"
            self.add_stage("hold", "invalid", detail, duration, artifact)
            self.stop("invalid", detail)
        if is_loadgen_void(text):
            detail = f"hold VOID (host/load generator overloaded): {self._tail(text)}"
            self.add_stage("hold", "invalid", detail, duration, artifact)
            self.stop("invalid", detail)
        if code != 0:
            detail = f"bench.sh exited {code}: {self._tail(text)}"
            self.add_stage("hold", "fail", detail, duration, artifact)
            self.stop("rejected", detail)

        matches = list(re.finditer(r"^artifacts:\s*(.+?)\s*$", text, re.MULTILINE))
        if not matches:
            detail = "bench.sh output did not include an artifacts line"
            self.add_stage("hold", "fail", detail, duration, artifact)
            self.stop("rejected", detail)
        bench_artifacts = Path(matches[-1].group(1).strip())
        if not bench_artifacts.is_absolute():
            bench_artifacts = (self.candidate_dir / bench_artifacts).resolve()
        if not bench_artifacts.is_dir():
            detail = f"bench artifacts directory missing: {bench_artifacts}"
            self.add_stage("hold", "fail", detail, duration, artifact)
            self.stop("rejected", detail)

        hold_dir = self.run_dir / "hold"
        hold_dir.mkdir(parents=True, exist_ok=True)
        for name in ("manifest.json", "bot.txt", "server.log"):
            source = bench_artifacts / name
            if not source.is_file():
                detail = f"bench artifact missing: {source}"
                self.add_stage("hold", "fail", detail, duration, artifact)
                self.stop("rejected", detail)
            shutil.copy2(source, hold_dir / name)
        for source in sorted(glob.glob(str(bench_artifacts / "metrics-*.txt"))):
            shutil.copy2(source, hold_dir / Path(source).name)

        bot_text = (hold_dir / "bot.txt").read_text(encoding="utf-8", errors="replace")
        parsed = parse_bot_hold(bot_text)
        if parsed.get("verdict") == "VOID":
            detail = f"hold VOID (host/load generator overloaded): {self._tail(bot_text)}"
            self.add_stage("hold", "invalid", detail, duration, artifact)
            self.stop("invalid", detail)
        for key in (
            "players",
            "verdict",
            "tick_p50_ms",
            "tick_p95_ms",
            "tick_p99_ms",
            "input_p95_ms",
            "input_p99_ms",
            "visibility_pct",
            "visibility_checks",
            "moves",
            "uses",
            "missed_pct",
            "drops_pct",
            "odds_line",
            "odds_check_status",
        ):
            value = parsed.get(key)
            if value is not None:
                self.metrics[f"hold.{key}"] = value
        self.add_stage(
            "hold",
            "pass",
            f"bot verdict={parsed.get('verdict')} players={parsed.get('players')} "
            f"p95={parsed.get('tick_p95_ms')} p99={parsed.get('tick_p99_ms')}",
            duration,
            artifact=self.relative_artifact(hold_dir),
        )
        ok, problems = evaluate_hold_result(parsed, HOLD_COUNT)
        if not ok:
            detail = "; ".join(problems)
            self.add_stage(
                "hold_bot_checks",
                "fail",
                detail,
                0.0,
                self.relative_artifact(hold_dir / "bot.txt"),
            )
            self.stop("rejected", f"hold bot checks failed: {detail}")
        self.add_stage(
            "hold_bot_checks",
            "pass",
            "PASS, 0 missed ticks, 0 drops, visibility >=99.9%, odds PASS",
            0.0,
            self.relative_artifact(hold_dir / "bot.txt"),
        )

    def stage_telemetry(self) -> None:
        server_log = self.run_dir / "hold" / "server.log"
        try:
            summary = telemetry.summarize_files([server_log])
        except Exception as exc:
            detail = f"telemetry summary failed: {exc}"
            self.add_stage("telemetry", "invalid", detail)
            self.stop("invalid", detail)
        self.telemetry_summary = summary
        telemetry_path = self.run_dir / "telemetry.json"
        common.write_json(telemetry_path, summary)
        self.artifacts["telemetry"] = str(telemetry_path)
        flatten_numeric(summary, "telemetry", self.metrics)

        problems: list[str] = []
        windows = summary.get("windows") or {}
        count = windows.get("count", 0)
        if not _is_number(count) or count <= 0:
            problems.append(f"telemetry windows.count={count!r} <= 0")

        jump_agg = summary.get("jump_aggregate") or {}
        jump_entries = summary.get("jumps") or []
        jumps_total = max(
            jump_agg.get("jumps_total", 0) or 0,
            len(jump_entries) if isinstance(jump_entries, list) else 0,
        )
        unresolved_entries = sum(
            1
            for entry in jump_entries
            if isinstance(entry, dict) and not entry.get("resolved", False)
        )
        jumps_unresolved = max(
            jump_agg.get("jumps_unresolved", 0) or 0,
            unresolved_entries,
        )
        if jumps_total > 0 and jumps_unresolved > 0:
            problems.append(f"jumps unresolved: {jumps_unresolved} of {jumps_total}")

        totals = (summary.get("anomalies") or {}).get("totals") or {}
        bad = []
        for key in TELEMETRY_FAIL_TOTALS:
            value = totals.get(key, 0) or 0
            if _is_number(value) and value != 0:
                bad.append(f"{key}={value}")
        if bad:
            problems.append("nonzero anomaly totals: " + ", ".join(bad))

        if problems:
            detail = "; ".join(problems)
            self.add_stage(
                "telemetry",
                "fail",
                detail,
                0.0,
                self.relative_artifact(telemetry_path),
            )
            self.stop("rejected", f"telemetry failed: {detail}")

        extremes = (summary.get("anomalies") or {}).get("extremes") or {}
        self.add_stage(
            "telemetry",
            "pass",
            f"windows={count} slow={totals.get('slow', 0)} "
            f"missed={totals.get('missed', 0)} "
            f"cpu_x100={extremes.get('cpu_cores_x100')} "
            f"tick_p99_us={extremes.get('tick_p99_us')}",
            0.0,
            self.relative_artifact(telemetry_path),
        )

    def _run_percentiles(self, stage_name: str, mode: str, obs: str) -> None:
        log_name = f"percentiles-{mode}.log"
        log_path = self.logs_dir / log_name
        env = {
            "GOMAXPROCS": "2",
            "XF_TICK_PCT": "1",
            "XF_TICK_PCT_SHAPES": PCT_SHAPES,
            "XF_TICK_PCT_N": "100",
            "XF_TICK_PCT_ALLOC_RUNS": "10",
            "XF_OBS": obs,
        }
        argv = [
            "go",
            "test",
            "./internal/game",
            "-run",
            "TestTickPercentiles",
            "-v",
            "-count=1",
        ]
        code, timed_out, error, duration, text = self.run_command(
            stage_name,
            argv,
            self.candidate_dir,
            log_path,
            PCT_TIMEOUT_S,
            env,
        )
        artifact = self.relative_artifact(log_path)
        if timed_out or error:
            detail = f"percentile probe infra error: {error}"
            self.add_stage(stage_name, "invalid", detail, duration, artifact)
            self.stop("invalid", detail)
        if code != 0:
            detail = f"percentile probe exited {code}: {self._tail(text)}"
            self.add_stage(stage_name, "fail", detail, duration, artifact)
            self.stop("rejected", detail)
        parsed = parse_tick_pct_log(text)
        problems: list[str] = []
        for size in PCT_SIZES:
            if size not in parsed:
                problems.append(f"missing size {size}")
                continue
            entry = parsed[size]
            if entry.get("allocs_skipped") or entry.get("allocs_per_tick") is None:
                problems.append(f"size {size}: allocs_per_tick skipped")
            elif entry["allocs_per_tick"] != 0.0:
                problems.append(f"size {size}: allocs_per_tick={entry['allocs_per_tick']} != 0")
        for size, entry in sorted(parsed.items()):
            for field in PCT_FIELDS:
                value = entry.get(field)
                if value is not None:
                    self.metrics[f"pct.{mode}.{size}.{field}"] = value
        if problems:
            detail = "; ".join(problems)
            self.add_stage(stage_name, "fail", detail, duration, artifact)
            self.stop("rejected", f"percentile probe {mode}: {detail}")
        self.add_stage(
            stage_name,
            "pass",
            f"mode={mode} all sizes present, allocs/tick=0",
            duration,
            artifact,
        )

    def stage_percentiles(self) -> None:
        self._run_percentiles("percentiles-off", "off", "0")
        self._run_percentiles("percentiles-obs", "obs", "1")

    def stage_ab(self) -> None:
        script = self.base_dir / "scripts" / "bench-ab.sh"
        if not script.is_file():
            detail = f"base bench-ab.sh not found: {script}"
            self.add_stage("paired_ab", "invalid", detail)
            self.stop("invalid", detail)
        benchmarks = resolve_benchmarks(self.prereg)
        for entry in benchmarks:
            label = str(entry.get("label"))
            stage_name = f"ab-{label}"
            env_overrides = {
                "BENCH_REGEX": str(entry.get("regex")),
                "GOMAXPROCS": "2",
            }
            for key, value in (entry.get("env") or {}).items():
                env_overrides[str(key)] = str(value)
            log_path = self.logs_dir / f"ab-{label}.log"
            extra = [
                str(self.base_dir),
                str(self.candidate_dir),
                "--pairs",
                str(self.args.pairs),
                "--benchtime",
                str(self.args.benchtime),
            ]
            argv = self._script_argv(script, extra)
            code, timed_out, error, duration, text = self.run_command(
                stage_name,
                argv,
                self.base_dir,
                log_path,
                AB_TIMEOUT_S,
                env_overrides,
            )
            artifact = self.relative_artifact(log_path)
            if timed_out or error:
                detail = f"bench-ab infra error: {error}"
                self.add_stage(stage_name, "invalid", detail, duration, artifact)
                self.stop("invalid", detail)
            if code != 0:
                detail = f"bench-ab exited {code}: {self._tail(text)}"
                self.add_stage(stage_name, "fail", detail, duration, artifact)
                self.stop("rejected", detail)
            parsed = parse_bench_ab(text)
            missing = [key for key in ("base_ms", "cand_ms", "ratio") if parsed.get(key) is None]
            if missing or parsed.get("pairs_count", 0) <= 0:
                detail = (
                    "could not parse bench-ab output"
                    if not missing
                    else "bench-ab summary missing: " + ", ".join(missing)
                )
                self.add_stage(stage_name, "fail", detail, duration, artifact)
                self.stop("rejected", f"paired A/B {label}: {detail}")
            metrics = {
                "ratio": parsed["ratio"],
                "base_ms": parsed["base_ms"],
                "cand_ms": parsed["cand_ms"],
                "base_bytes": parsed["base_bytes"],
                "cand_bytes": parsed["cand_bytes"],
                "base_allocs": parsed["base_allocs"],
                "cand_allocs": parsed["cand_allocs"],
                "favoring_pairs": parsed["favoring_pairs"],
                "pairs": parsed["pairs_count"],
            }
            for key, value in metrics.items():
                if value is not None:
                    self.metrics[f"ab.{label}.{key}"] = value
            self.add_stage(
                stage_name,
                "pass",
                f"ratio={parsed['ratio']} favoring={parsed['favoring_pairs']}/"
                f"{parsed['pairs_count']}",
                duration,
                artifact,
            )

    def stage_conditions(self) -> None:
        assert self.prereg is not None
        for group in ("accept", "guards"):
            for cond in self.prereg.get(group, []) or []:
                result = evaluate_condition(cond, self.metrics)
                result["group"] = group
                self.conditions.append(result)
        failed = [item for item in self.conditions if not item["ok"]]
        if failed:
            for item in failed:
                self.reasons.append(
                    f"{item['group']} condition failed: {item['metric']} "
                    f"{item['op']} {item['value']} (actual={item['actual']}): "
                    f"{item['detail']}"
                )
            detail = f"{len(failed)} of {len(self.conditions)} condition(s) failed"
            self.add_stage("prereg_conditions", "fail", detail)
            self.stop("rejected", "prereg conditions failed")
        self.add_stage(
            "prereg_conditions",
            "pass",
            f"{len(self.conditions)} condition(s) passed",
        )

    def stage_reuse_full(self) -> None:
        started = time.monotonic()
        raw = Path(str(self.args.reuse_full)).expanduser()
        if raw.is_dir():
            raw = raw / "verdict.json"
        path = raw.resolve()
        if not path.is_file():
            detail = f"reused full verdict not found: {path}"
            self.add_stage("reuse_full", "invalid", detail, time.monotonic() - started)
            self.stop("invalid", detail)
        try:
            parsed = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, UnicodeDecodeError, json.JSONDecodeError) as exc:
            detail = f"cannot read reused full verdict {path}: {exc}"
            self.add_stage("reuse_full", "invalid", detail, time.monotonic() - started)
            self.stop("invalid", detail)
        labels = [str(entry.get("label")) for entry in resolve_benchmarks(self.prereg)]
        errors = validate_reuse_full_verdict(
            parsed,
            experiment_id=self.args.id,
            base_sha=self.base_sha,
            candidate_sha=self.candidate_sha,
            prereg_sha256=self.prereg_sha256,
            benchmark_labels=labels,
        )
        if errors or not isinstance(parsed, dict):
            detail = "; ".join(errors or ["reused verdict must be a JSON object"])
            self.add_stage("reuse_full", "invalid", detail, time.monotonic() - started)
            self.stop("invalid", f"reused full verdict invalid: {detail}")
        metrics = parsed.get("metrics")
        if isinstance(metrics, dict):
            self.metrics.update(copy.deepcopy(metrics))
        telemetry_summary = parsed.get("telemetry")
        if isinstance(telemetry_summary, dict):
            self.telemetry_summary = copy.deepcopy(telemetry_summary)
        copy_path = self.run_dir / "reused-full-verdict.json"
        try:
            if path != copy_path.resolve():
                shutil.copy2(path, copy_path)
        except OSError as exc:
            detail = f"cannot preserve reused full verdict {path}: {exc}"
            self.add_stage("reuse_full", "invalid", detail, time.monotonic() - started)
            self.stop("invalid", detail)
        self.reused_full_path = path
        artifact = self.relative_artifact(copy_path)
        self.artifacts["reused_full"] = artifact
        self.add_stage(
            "reuse_full",
            "pass",
            f"reused accepted full verdict {path} (sha256={common.sha256_file(copy_path)})",
            time.monotonic() - started,
            artifact,
        )

    # -- pipeline and finalization -----------------------------------------

    def pipeline(self) -> None:
        self.preflight()
        if self.profile == "screen":
            self.stage_make_check()
            self.stage_build()
            for mode in screen_percentile_modes(self.prereg):
                self._run_percentiles(f"percentiles-{mode}", mode, "0" if mode == "off" else "1")
            self.stage_ab()
            self.stage_conditions()
            return
        if self.profile == "promotion" and self.args.reuse_full:
            self.stage_reuse_full()
            self.stage_make_check()
            self.stage_build()
            self._run_conformance(
                "conformance_heldout",
                "conformance-heldout.log",
                HELDOUT_SEED,
                HELDOUT_BOT_SEED,
            )
            self.stage_conditions()
            return
        self.stage_make_check()
        self.stage_build()
        self.stage_conformance()
        self.stage_hold()
        self.stage_telemetry()
        self.stage_percentiles()
        if self.profile in ("full", "promotion"):
            self.stage_ab()
            self.stage_conditions()

    def _verdict_md(self, verdict: dict[str, Any]) -> str:
        lines: list[str] = []
        lines.append(f"# Xenofauna loop gate: {verdict['id']}")
        lines.append("")
        lines.append(f"- profile: `{verdict['profile']}`")
        lines.append(f"- status: `{verdict['status']}`")
        lines.append(f"- exit_code: `{verdict['exit_code']}`")
        lines.append(f"- started_at: {verdict['started_at']}")
        lines.append(f"- finished_at: {verdict['finished_at']}")
        lines.append(f"- base_dir: `{verdict['base_dir']}`")
        lines.append(f"- candidate_dir: `{verdict['candidate_dir']}`")
        lines.append(f"- base_sha: `{verdict['base_sha']}`")
        lines.append(f"- candidate_sha: `{verdict['candidate_sha']}`")
        host = verdict["host"]
        lines.append(
            "- host: "
            f"`{host['hostname']}` nproc={host['nproc']} "
            f"load_before={host['load_before']} load_after={host['load_after']} "
            f"max_load={host['max_load']}"
        )
        lines.append(f"- prereg_sha256: `{verdict['prereg_sha256']}`")
        if verdict.get("reused_full"):
            lines.append(f"- reused_full: `{verdict['reused_full']}`")
        if host.get("load_after_warning"):
            lines.append(f"- warning: {host['load_after_warning']}")
        lines.append("")

        def clean(value: Any) -> str:
            return str(value).replace("|", "\\|").replace("\n", " ")

        lines.append("## Reasons")
        lines.append("")
        if verdict["reasons"]:
            for reason in verdict["reasons"]:
                lines.append(f"- {reason}")
        else:
            lines.append("- none")
        lines.append("")

        lines.append("## Stages")
        lines.append("")
        lines.append("| stage | status | duration_s | detail | artifact |")
        lines.append("|---|---|---:|---|---|")
        for stage in verdict["stages"]:
            lines.append(
                f"| {clean(stage['name'])} | {stage['status']} | "
                f"{stage['duration_s']} | {clean(stage['detail'])} | "
                f"{clean(stage.get('artifact') or '')} |"
            )
        lines.append("")

        if verdict["conditions"]:
            lines.append("## Conditions")
            lines.append("")
            lines.append("| group | metric | op | value | actual | ok | detail |")
            lines.append("|---|---|---|---|---|---|---|")
            for cond in verdict["conditions"]:
                lines.append(
                    f"| {cond['group']} | {clean(cond['metric'])} | "
                    f"{cond['op']} | {clean(cond['value'])} | "
                    f"{clean(cond['actual'])} | "
                    f"{'PASS' if cond['ok'] else 'FAIL'} | "
                    f"{clean(cond['detail'])} |"
                )
            lines.append("")

        lines.append("## Metrics")
        lines.append("")
        selected = {
            key: value
            for key, value in verdict["metrics"].items()
            if key.startswith(("hold.", "ab.", "pct."))
            or key.startswith("telemetry.anomalies.totals.")
            or key.startswith("telemetry.anomalies.extremes.")
            or key.startswith("telemetry.jump_aggregate.jumps_")
            or key in ("telemetry.windows.count", "telemetry.slow_ticks.count")
        }
        if selected:
            lines.append("| metric | value |")
            lines.append("|---|---:|")
            for key in sorted(selected):
                lines.append(f"| {clean(key)} | {clean(selected[key])} |")
        else:
            lines.append("- none")
        lines.append("")
        return "\n".join(lines)

    def finalize(self, status: str, exit_code: int) -> int:
        self.finished_at = common.utc_now_iso()
        try:
            self.load_after = read_loadavg()
        except (OSError, ValueError):
            self.load_after = None
        load_after_warning = None
        if self.load_after is not None and self.load_after > self.args.max_load:
            load_after_warning = (
                f"post-run load1 {self.load_after:.2f} > max "
                f"{self.args.max_load:.2f} (recorded only, run not invalidated)"
            )
        verdict: dict[str, Any] = {
            "schema_version": SCHEMA_VERSION,
            "id": self.args.id,
            "profile": self.profile,
            "status": status,
            "exit_code": exit_code,
            "started_at": self.started_at,
            "finished_at": self.finished_at,
            "base_dir": str(self.base_dir),
            "candidate_dir": str(self.candidate_dir),
            "base_sha": self.base_sha,
            "candidate_sha": self.candidate_sha,
            "host": {
                "hostname": self.hostname,
                "nproc": self.nproc,
                "load_before": self.load_before,
                "load_after": self.load_after,
                "max_load": self.args.max_load,
                "load_after_warning": load_after_warning,
            },
            "prereg_sha256": self.prereg_sha256,
            "stages": self.stages,
            "conditions": self.conditions,
            "metrics": self.metrics,
            "reasons": self.reasons,
            "artifacts": self.artifacts,
            "commands": self.commands,
        }
        if self.telemetry_summary is not None:
            verdict["telemetry"] = self.telemetry_summary
        if self.reused_full_path is not None:
            verdict["reused_full"] = str(self.reused_full_path)

        verdict_path = self.run_dir / "verdict.json"
        verdict_md_path = self.run_dir / "verdict.md"
        common.write_json(verdict_path, verdict)
        verdict_md_path.write_text(self._verdict_md(verdict), encoding="utf-8")

        timestamp = self.finished_at
        if self.profile == "baseline":
            record: dict[str, Any] = {
                "type": "baseline",
                "id": self.args.id,
                "profile": self.profile,
                "base_sha": self.base_sha,
                "candidate_sha": self.candidate_sha,
                "timestamp": timestamp,
                "prereg": copy.deepcopy(self.prereg),
                "prereg_sha256": self.prereg_sha256,
                "status": status,
                "reasons": self.reasons,
                "metrics": self.metrics,
                "verdict_path": str(verdict_path),
            }
        else:
            record = {
                "type": "experiment",
                "id": self.args.id,
                "profile": self.profile,
                "base_sha": self.base_sha,
                "candidate_sha": self.candidate_sha,
                "timestamp": timestamp,
                "prereg": copy.deepcopy(self.prereg),
                "prereg_sha256": self.prereg_sha256,
                "status": status,
                "reasons": self.reasons,
                "metrics": self.metrics,
                "verdict_path": str(verdict_path),
            }
        if self.reused_full_path is not None:
            record["reused_full"] = str(self.reused_full_path)
        try:
            common.append_ledger(self.ledger_path, record)
        except Exception as exc:
            print(f"gate: failed to append ledger: {exc}", file=sys.stderr)
            self.reasons.append(f"ledger append failed: {exc}")
            exit_code = 2
            verdict["exit_code"] = exit_code
            verdict["reasons"] = self.reasons
            common.write_json(verdict_path, verdict)

        self._print_summary(verdict, verdict_path)
        return exit_code

    def _print_summary(self, verdict: dict[str, Any], verdict_path: Path) -> None:
        print(
            f"gate: id={verdict['id']} profile={verdict['profile']} "
            f"status={verdict['status']} exit={verdict['exit_code']}"
        )
        if verdict.get("base_sha") or verdict.get("candidate_sha"):
            print(f"  base={verdict.get('base_sha')} candidate={verdict.get('candidate_sha')}")
        for stage in verdict["stages"]:
            marker = {
                "pass": "PASS",
                "fail": "FAIL",
                "invalid": "INVALID",
            }.get(stage["status"], stage["status"].upper())
            print(f"  {marker:<7} {stage['name']} ({stage['duration_s']:.1f}s) {stage['detail']}")
        for cond in verdict["conditions"]:
            marker = "PASS" if cond["ok"] else "FAIL"
            print(
                f"  {marker} {cond['group']} {cond['metric']} {cond['op']} "
                f"{cond['value']} actual={cond['actual']}"
            )
        for reason in verdict["reasons"]:
            print(f"  reason: {reason}")
        print(f"  verdict: {verdict_path}")


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------


def build_arg_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="gate.py",
        description="Deterministic local loop evaluator for Xenofauna slices.",
    )
    parser.add_argument("--base", required=True, help="base submission directory")
    parser.add_argument("--candidate", required=True, help="candidate submission directory")
    parser.add_argument("--id", required=True, help="experiment id")
    parser.add_argument(
        "--profile",
        required=True,
        choices=("baseline", "screen", "full", "promotion"),
    )
    parser.add_argument("--prereg", default=None, help="prereg JSON file")
    parser.add_argument(
        "--reuse-full",
        default=None,
        help="accepted full-profile verdict.json or run dir to reuse for promotion",
    )
    parser.add_argument(
        "--ledger",
        default=str(common.DEFAULT_LEDGER),
        help=f"append-only ledger path (default: {common.DEFAULT_LEDGER})",
    )
    parser.add_argument(
        "--run-root",
        default=None,
        help="run artifact root (default: common.default_run_root())",
    )
    parser.add_argument(
        "--lock-path",
        default=str(DEFAULT_LOCK_PATH),
        help=f"measurement lock path (default: {DEFAULT_LOCK_PATH})",
    )
    parser.add_argument("--bot", default=None, help="path to tide-bot binary")
    parser.add_argument("--pairs", type=int, default=5, help="paired A/B pairs")
    parser.add_argument("--benchtime", default="3s", help="go test -benchtime value")
    parser.add_argument(
        "--max-load",
        type=float,
        default=0.5,
        help="maximum 1-minute load average before starting",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_arg_parser()
    args = parser.parse_args(argv)
    if not args.id or "/" in args.id or "\\" in args.id or args.id in {".", ".."}:
        print(f"gate: unsafe or empty --id: {args.id!r}", file=sys.stderr)
        return 2
    if args.pairs < 1:
        print("gate: --pairs must be >= 1", file=sys.stderr)
        return 2
    if args.reuse_full and args.profile != "promotion":
        print("gate: --reuse-full requires --profile promotion", file=sys.stderr)
        return 2

    base_dir = Path(args.base).expanduser().resolve()
    candidate_dir = Path(args.candidate).expanduser().resolve()
    run_root = (
        Path(args.run_root).expanduser().resolve() if args.run_root else common.default_run_root()
    )
    run_dir = run_root / args.id
    ledger_path = Path(args.ledger).expanduser()
    lock_path = Path(args.lock_path).expanduser()

    lock_fd = acquire_lock(lock_path)
    if lock_fd is None:
        reason = f"measurement lock busy: {lock_path}"
        try:
            record_type = "baseline" if args.profile == "baseline" else "experiment"
            common.append_ledger(
                ledger_path,
                {
                    "type": record_type,
                    "id": args.id,
                    "profile": args.profile,
                    "base_sha": None,
                    "candidate_sha": None,
                    "timestamp": common.utc_now_iso(),
                    "prereg": None,
                    "prereg_sha256": None,
                    "status": "invalid",
                    "reasons": [reason],
                    "metrics": {},
                    "verdict_path": None,
                },
            )
        except Exception as exc:
            print(f"gate: failed to append ledger: {exc}", file=sys.stderr)
        print(f"gate: {reason}", file=sys.stderr)
        return 2
    try:
        try:
            (run_dir / "logs").mkdir(parents=True, exist_ok=True)
        except OSError as exc:
            print(f"gate: cannot create run directory {run_dir}: {exc}", file=sys.stderr)
            return 2
        runner = GateRunner(args, base_dir, candidate_dir, run_dir, ledger_path)
        try:
            runner.pipeline()
        except GateStop as stop:
            code = 2 if stop.status == "invalid" else 1
            return runner.finalize(stop.status, code)
        if args.profile == "baseline":
            return runner.finalize("baseline", 0)
        return runner.finalize("accepted", 0)
    finally:
        release_lock(lock_fd)


if __name__ == "__main__":
    raise SystemExit(main())
