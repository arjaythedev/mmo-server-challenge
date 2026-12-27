#!/usr/bin/env python3
"""Parse official PR benchmark result comments and record them in the ledger.

The comment format is produced by ops/bench/report.py in the challenge repo.
This module is read-only with respect to GitHub; it only reads local files and
the local JSONL ledger.

CLI:
  python3 scripts/loop/official.py parse --comment-file FILE
  python3 scripts/loop/official.py record --experiment ID --comment-file FILE \
      [--ledger PATH] [--json]
"""

from __future__ import annotations

import argparse
import copy
import json
import re
import sys
from pathlib import Path
from typing import Any

# Make sibling imports work when this file is executed as a script.
_HERE = Path(__file__).resolve().parent
if str(_HERE) not in sys.path:
    sys.path.insert(0, str(_HERE))

from common import (  # noqa: E402
    DEFAULT_LEDGER,
    LedgerError,
    append_ledger,
    read_ledger,
    utc_now_iso,
)


class OfficialParseError(ValueError):
    """Raised when a comment is not an official benchmark report."""


_NUMBER_RE = re.compile(r"[-+]?\d[\d,]*(?:\.\d+)?")
_SEPARATOR_CELL_RE = re.compile(r"^:?-{1,}:?$")
_PASS_FAIL_VALUES = {
    "pass": True,
    "passed": True,
    "yes": True,
    "true": True,
    "fail": False,
    "failed": False,
    "no": False,
    "false": False,
}


def _clean_cell(cell: str) -> str:
    return cell.strip().strip("`").replace("**", "").strip()


def _parse_number(cell: str) -> float | None:
    cleaned = _clean_cell(cell)
    if not cleaned or cleaned in {"?", "-", "n/a", "N/A"}:
        return None
    match = _NUMBER_RE.search(cleaned)
    if not match:
        return None
    token = match.group(0).replace(",", "")
    try:
        return float(token)
    except ValueError:
        return None


def _parse_int(cell: str) -> int | None:
    value = _parse_number(cell)
    if value is None:
        return None
    return round(value)


def _parse_visibility(cell: str) -> tuple[float | None, float | None]:
    """Return (visibility_pct, visibility_fraction)."""
    cleaned = _clean_cell(cell)
    if not cleaned or cleaned == "?":
        return None, None
    value = _parse_number(cleaned)
    if value is None:
        return None, None
    if "%" in cleaned:
        return value, value / 100.0
    if 0.0 <= value <= 1.0:
        return value * 100.0, value
    return value, value / 100.0


def _split_table_row(line: str) -> list[str]:
    stripped = line.strip()
    if stripped.startswith("|"):
        stripped = stripped[1:]
    if stripped.endswith("|"):
        stripped = stripped[:-1]
    return [cell.strip() for cell in stripped.split("|")]


def _is_separator_row(cells: list[str]) -> bool:
    if not cells:
        return False
    return all(
        bool(_SEPARATOR_CELL_RE.match(cell.strip())) for cell in cells if cell.strip()
    ) and any(cell.strip() for cell in cells)


def parse_markdown_tables(text: str) -> list[dict[str, Any]]:
    """Extract markdown pipe tables as {"headers": [...], "rows": [[...]]}."""
    tables: list[dict[str, Any]] = []
    block: list[str] = []

    def flush() -> None:
        if not block:
            return
        parsed_rows = [_split_table_row(line) for line in block]
        if len(parsed_rows) >= 2 and _is_separator_row(parsed_rows[1]):
            headers = [_clean_cell(cell).lower() for cell in parsed_rows[0]]
            data_rows = [row for row in parsed_rows[2:] if not _is_separator_row(row)]
            tables.append({"headers": headers, "rows": data_rows})
        elif len(parsed_rows) >= 1:
            headers = [_clean_cell(cell).lower() for cell in parsed_rows[0]]
            data_rows = [row for row in parsed_rows[1:] if not _is_separator_row(row)]
            tables.append({"headers": headers, "rows": data_rows})
        block.clear()

    for line in text.splitlines():
        if line.strip().startswith("|"):
            block.append(line)
        else:
            flush()
    flush()
    return tables


def _row_value(row: list[str], index: int | None) -> str:
    if index is None or index >= len(row):
        return ""
    return row[index]


def _parse_step_row(headers: list[str], row: list[str], kind: str) -> dict[str, Any]:
    index = {name: i for i, name in enumerate(headers)}

    def col(*names: str) -> int | None:
        for name in names:
            if name in index:
                return index[name]
        return None

    players = _parse_int(_row_value(row, col("players")))
    verdict_raw = _clean_cell(
        _row_value(row, col("verdict", "result", "pass/fail", "status"))
    ).lower()
    passed = verdict_raw in {"pass", "passed"}
    why_cell = _clean_cell(_row_value(row, col("why it failed", "why", "failures")))
    failures = [part.strip() for part in why_cell.split(";") if part.strip()]

    tick_p95 = _parse_number(_row_value(row, col("tick p95", "tick p95 ms")))
    tick_p99 = _parse_number(_row_value(row, col("tick p99", "tick p99 ms")))
    visibility_pct, visibility = _parse_visibility(_row_value(row, col("visibility")))

    bytes_cell = _row_value(row, col("bytes/player/s", "bytes per player/s", "bytes_per_player_s"))
    bytes_per_player_s = _parse_int(bytes_cell)

    input_p95 = _parse_number(_row_value(row, col("input p95", "input p95 ms")))
    input_p99 = _parse_number(_row_value(row, col("input p99", "input p99 ms")))
    missed_pct = None
    drops_pct = None
    for failure in failures:
        lower = failure.lower()
        match = re.search(r"input latency p95\s+([\d.]+)\s*ms", lower)
        if match:
            input_p95 = float(match.group(1))
        match = re.search(r"input latency p99\s+([\d.]+)\s*ms", lower)
        if match:
            input_p99 = float(match.group(1))
        match = re.search(r"missed ticks\s+([\d.]+)\s*%", lower)
        if match:
            missed_pct = float(match.group(1))
        match = re.search(r"dropped connections\s+([\d.]+)\s*%", lower)
        if match:
            drops_pct = float(match.group(1))

    return {
        "players": players,
        "verdict": verdict_raw,
        "result": verdict_raw,
        "passed": passed,
        "tick_p95_ms": tick_p95,
        "tick_p99_ms": tick_p99,
        "input_p95_ms": input_p95,
        "input_p99_ms": input_p99,
        "missed_pct": missed_pct,
        "drops_pct": drops_pct,
        "visibility_pct": visibility_pct,
        "visibility": visibility,
        "bytes_per_player_s": bytes_per_player_s,
        "why_failed": why_cell,
        "failures": failures,
        "table_kind": kind,
    }


def _find_step_tables(text: str) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    ramp_steps: list[dict[str, Any]] = []
    holds: list[dict[str, Any]] = []
    for table in parse_markdown_tables(text):
        headers = table["headers"]
        if "players" not in headers:
            continue
        if "verdict" in headers or "status" in headers:
            _, as_hold = _classify_kind(headers)
            for row in table["rows"]:
                step = _parse_step_row(headers, row, "hold" if as_hold else "ramp")
                (holds if as_hold else ramp_steps).append(step)
        elif "result" in headers:
            for row in table["rows"]:
                step = _parse_step_row(headers, row, "hold")
                holds.append(step)
        else:
            # Unknown table with players; treat rows with pass/fail text as ramp.
            for row in table["rows"]:
                step = _parse_step_row(headers, row, "ramp")
                ramp_steps.append(step)
    return ramp_steps, holds


def _classify_kind(headers: list[str]) -> tuple[bool, bool]:
    # Reserved helper in case a table has both verdict and result columns.
    is_hold = "result" in headers and "verdict" not in headers
    return (not is_hold), is_hold


def parse_comment(text: str) -> dict[str, Any]:
    """Parse an official benchmark PR comment into a structured dict."""
    if not isinstance(text, str) or not text.strip():
        raise OfficialParseError("empty benchmark comment")

    lines = text.splitlines()
    header_index = -1
    header_rest = ""
    not_run_reason: str | None = None
    kind: str | None = None

    for idx, line in enumerate(lines):
        match = re.match(r"^\s*##\s*Official benchmark:\s*(.*)$", line, re.IGNORECASE)
        if match:
            header_index = idx
            header_rest = match.group(1).strip()
            kind = "report"
            break
        match = re.match(r"^\s*Official benchmark not run:\s*(.*)$", line, re.IGNORECASE)
        if match and not_run_reason is None:
            not_run_reason = match.group(1).strip()
            kind = "not_run"
    if kind is None:
        raise OfficialParseError(
            "not an official benchmark comment: missing '## Official benchmark:' header"
        )

    notes: list[str] = []
    stopped_reason: str | None = None
    scored = False
    official_score: int | None = 0

    if kind == "not_run":
        stopped_reason = not_run_reason.rstrip(".") if not_run_reason else not_run_reason
        if not_run_reason:
            notes.append(f"Official benchmark not run: {not_run_reason}")
    else:
        cleaned_header = _clean_cell(header_rest)
        match = re.search(r"([\d,]+)\s+players?", cleaned_header, re.IGNORECASE)
        if match:
            official_score = int(match.group(1).replace(",", ""))
            scored = True
        else:
            official_score = 0
            if "no score" in cleaned_header.lower():
                scored = False
            else:
                notes.append(f"Unrecognized benchmark headline: {header_rest}")
        for line in lines[header_index + 1 :]:
            match = re.match(r"^\s*Stopped because\s+(.*)$", line, re.IGNORECASE)
            if match:
                stopped_reason = match.group(1).strip().rstrip(".")
                notes.append(f"Stopped because {stopped_reason}")
                break

    commit_sha: str | None = None
    short_sha: str | None = None
    head_sha: str | None = None
    run_url: str | None = None
    run_id: int | None = None
    seed: str | None = None
    conformance_pass: bool | None = None

    for line in lines:
        if commit_sha is None:
            match = re.search(r"\bCommit\s+`?([0-9a-fA-F]{7,40})`?", line)
            if match:
                commit_sha = match.group(1).lower()
                short_sha = commit_sha[:7]
                if len(commit_sha) == 40:
                    head_sha = commit_sha
        if run_url is None:
            match = re.search(r"\[[^\]]*run log[^\]]*\]\((https?://[^)\s]+)\)", line, re.IGNORECASE)
            if not match:
                match = re.search(r"(https?://\S+/actions/runs/\d+)", line)
            if match:
                run_url = match.group(1).rstrip(".,)")
        if seed is None:
            match = re.search(r"HOTSPOT_SEED\s*`?([^`\s]+)`?", line)
            if match:
                seed = match.group(1).strip()
        if conformance_pass is None:
            match = re.search(
                r"Conformance check\*{0,2}[^:\n]*:\s*\*{0,2}\s*(PASS|FAIL)\b",
                line,
                re.IGNORECASE,
            )
            if match:
                conformance_pass = match.group(1).upper() == "PASS"

    if run_url:
        match = re.search(r"/actions/runs/(\d+)", run_url)
        if not match:
            match = re.search(r"/runs/(\d+)", run_url)
        if match:
            run_id = int(match.group(1))

    ramp_best: int | None = None
    ramp_present = False
    ramp_valid: bool | None = None
    for line in lines:
        if re.search(r"\*\*Ramp\*\*", line) or re.match(r"^\s*Ramp\b", line):
            ramp_present = True
        match = re.search(r"best step\s*\*{0,2}\s*([\d,]+)", line, re.IGNORECASE)
        if match:
            ramp_best = int(match.group(1).replace(",", ""))
        match = re.search(r"^\s*Ramp invalid:\s*(.*)$", line, re.IGNORECASE)
        if match:
            ramp_valid = False
            note = match.group(1).strip()
            if note:
                notes.append(f"Ramp invalid: {note}")
        match = re.match(r"^\s*Note:\s*(.*)$", line, re.IGNORECASE)
        if match:
            note = match.group(0).strip()
            if note not in notes:
                notes.append(note)

    ramp_steps, holds = _find_step_tables(text)
    if (ramp_steps or ramp_best is not None or ramp_present) and ramp_valid is None:
        ramp_valid = True
    if ramp_best is None and ramp_steps:
        passed_steps = [
            s["players"] for s in ramp_steps if s["passed"] and s["players"] is not None
        ]
        if passed_steps:
            ramp_best = max(passed_steps)

    top_bytes: int | None = None
    for line in lines:
        if line.strip().startswith("|"):
            continue
        match = re.search(r"bytes\s*/\s*player\s*/\s*s[^\d\n]{0,24}([\d,]+)", line, re.IGNORECASE)
        if match:
            top_bytes = int(match.group(1).replace(",", ""))
            break

    if kind == "not_run":
        status = "not_run"
    elif scored:
        status = "scored"
    else:
        status = "no_score"

    return {
        "kind": "official_benchmark_comment",
        "status": status,
        "head_sha": head_sha,
        "short_sha": short_sha,
        "commit_sha": commit_sha,
        "run_url": run_url,
        "run_id": run_id,
        "seed": seed,
        "conformance_pass": conformance_pass,
        "official_score": official_score,
        "scored": scored,
        "ramp_best": ramp_best,
        "ramp_valid": ramp_valid,
        "ramp_steps": ramp_steps,
        "holds": holds,
        "bytes_per_player_s": top_bytes,
        "stopped_reason": stopped_reason,
        "notes": notes,
    }


def _pass_fail_value(value: Any) -> bool | None:
    if isinstance(value, bool):
        return value
    if isinstance(value, str):
        return _PASS_FAIL_VALUES.get(value.strip().lower())
    return None


def values_equivalent(prediction: Any, actual: Any) -> bool:
    """Compare a prediction value with an actual value.

    Supports exact equality, numeric equality, and pass/fail string or bool
    equivalence ("pass" == "PASS" == True, "fail" == False, etc.).
    """
    if isinstance(prediction, bool) or isinstance(actual, bool):
        predicted_bool = _pass_fail_value(prediction)
        actual_bool = _pass_fail_value(actual)
        if predicted_bool is not None and actual_bool is not None:
            return predicted_bool == actual_bool
        if isinstance(prediction, bool) != isinstance(actual, bool):
            return False
        return prediction == actual
    if isinstance(prediction, str) and isinstance(actual, str):
        predicted_bool = _pass_fail_value(prediction)
        actual_bool = _pass_fail_value(actual)
        if predicted_bool is not None and actual_bool is not None:
            return predicted_bool == actual_bool
        return prediction == actual
    if isinstance(prediction, (int, float)) and isinstance(actual, (int, float)):
        return prediction == actual
    return prediction == actual


def compare_prediction(prediction: Any, parsed: dict[str, Any]) -> dict[str, Any]:
    """Compare simple prediction keys present in both prediction and actual."""
    result: dict[str, Any] = {
        "compared_keys": [],
        "matched": [],
        "mismatches": [],
        "skipped_keys": [],
        "note": None,
    }
    if prediction is None:
        result["note"] = "no official_prediction recorded for the experiment"
        return result
    if not isinstance(prediction, dict):
        result["note"] = f"official_prediction is not an object (got {type(prediction).__name__})"
        return result

    for key in sorted(prediction):
        pred_value = prediction[key]
        if key not in parsed:
            result["skipped_keys"].append({"key": key, "reason": "not present in parsed actual"})
            continue
        actual_value = parsed[key]
        if isinstance(pred_value, (dict, list)) or isinstance(actual_value, (dict, list)):
            result["skipped_keys"].append({"key": key, "reason": "non-scalar value"})
            continue
        entry = {"key": key, "prediction": pred_value, "actual": actual_value}
        if values_equivalent(pred_value, actual_value):
            result["matched"].append(entry)
        else:
            result["mismatches"].append(entry)
        result["compared_keys"].append(key)

    result["all_matched"] = len(result["mismatches"]) == 0
    if not result["compared_keys"]:
        result["note"] = "no overlapping prediction keys in parsed actual"
    elif result["mismatches"]:
        result["note"] = f"{len(result['mismatches'])} prediction key(s) did not match"
    else:
        result["note"] = f"all {len(result['matched'])} compared key(s) matched"
    return result


def _find_experiment(records: list[dict[str, Any]], experiment_id: str) -> dict[str, Any] | None:
    found: dict[str, Any] | None = None
    for record in records:
        if record.get("type") != "experiment":
            continue
        record_id = record.get("id", record.get("experiment_id"))
        if record_id is not None and str(record_id) == str(experiment_id):
            found = record
    return found


def cmd_parse(args: argparse.Namespace) -> int:
    try:
        text = Path(args.comment_file).read_text(encoding="utf-8")
    except OSError as exc:
        print(f"error: cannot read comment file: {exc}", file=sys.stderr)
        return 1
    try:
        parsed = parse_comment(text)
    except OfficialParseError as exc:
        print(f"error: parse failed: {exc}", file=sys.stderr)
        return 1
    print(json.dumps(parsed, indent=2, sort_keys=True, ensure_ascii=False))
    return 0


def cmd_record(args: argparse.Namespace) -> int:
    try:
        records = read_ledger(args.ledger)
    except LedgerError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1

    experiment = _find_experiment(records, args.experiment)
    if experiment is None:
        print(
            f"error: experiment {args.experiment!r} not found in {args.ledger}",
            file=sys.stderr,
        )
        return 1

    try:
        text = Path(args.comment_file).read_text(encoding="utf-8")
    except OSError as exc:
        print(f"error: cannot read comment file: {exc}", file=sys.stderr)
        return 1
    try:
        parsed = parse_comment(text)
    except OfficialParseError as exc:
        print(f"error: parse failed: {exc}", file=sys.stderr)
        return 1

    prereg = experiment.get("prereg")
    prediction = None
    if isinstance(prereg, dict):
        prediction = prereg.get("official_prediction")
    prediction_copy = copy.deepcopy(prediction)
    compare = compare_prediction(prediction_copy, parsed)

    record = {
        "type": "official_result",
        "recorded_at": utc_now_iso(),
        "experiment_id": str(args.experiment),
        "comment_file": str(args.comment_file),
        "parsed": parsed,
        "prediction": prediction_copy,
        "compare": compare,
    }
    try:
        append_ledger(args.ledger, record)
    except LedgerError as exc:
        print(f"error: cannot append ledger: {exc}", file=sys.stderr)
        return 1

    if args.json:
        print(json.dumps(record, indent=2, sort_keys=True, ensure_ascii=False))
    else:
        status = parsed.get("status")
        score = parsed.get("official_score")
        print(f"experiment: {args.experiment}")
        print(
            "parsed: "
            f"status={status} sha={parsed.get('short_sha')} "
            f"score={score} conformance={parsed.get('conformance_pass')} "
            f"ramp_best={parsed.get('ramp_best')} "
            f"holds={len(parsed.get('holds', []))} "
            f"ramp_steps={len(parsed.get('ramp_steps', []))}"
        )
        if compare.get("note"):
            print(f"compare: {compare['note']}")
        for mismatch in compare.get("mismatches", []):
            print(
                f"  MISMATCH {mismatch['key']}: "
                f"prediction={mismatch['prediction']!r} actual={mismatch['actual']!r}"
            )
        for match in compare.get("matched", []):
            print(f"  match {match['key']}: {match['actual']!r}")
        print(json.dumps(record, indent=2, sort_keys=True, ensure_ascii=False))
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Parse official benchmark result comments and record them."
    )
    sub = parser.add_subparsers(dest="command", required=True)

    parse_p = sub.add_parser("parse", help="parse a result comment to JSON")
    parse_p.add_argument("--comment-file", required=True)
    parse_p.set_defaults(func=cmd_parse)

    record_p = sub.add_parser("record", help="record a parsed result against an experiment ledger")
    record_p.add_argument("--experiment", required=True)
    record_p.add_argument("--comment-file", required=True)
    record_p.add_argument("--ledger", default=str(DEFAULT_LEDGER))
    record_p.add_argument("--json", action="store_true", help="print JSON only")
    record_p.set_defaults(func=cmd_record)
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    return args.func(args)


if __name__ == "__main__":
    raise SystemExit(main())
