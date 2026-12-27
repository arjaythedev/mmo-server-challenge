#!/usr/bin/env python3
"""Read-only benchmark head-lock readiness checker (AGENTS.md section 8).

MUST NOT write to GitHub, push, label, comment, or use the gh CLI.  It only
reads local git state (rev-parse, status, ls-remote) and anonymous public
GitHub REST API endpoints:

  GET /repos/{repo}/pulls/{pr}
  GET /repos/{repo}/commits/{sha}/check-runs
  GET /repos/{repo}/issues/{pr}/comments

No GitHub token is sent; requests stay anonymous.  Exit codes:
  0  every check passed
  1  at least one check failed
  2  blocked by an API/network error (or a pending GitHub merge state)

Pending benchmark request heuristic (deliberately conservative):
  * A comment is a bot start/result comment if it matches the formats produced
    by benchmark.yml and ops/bench/report.py ("Official benchmark started for
    `<sha>`", "Official benchmark not run:", "## Official benchmark:", or the
    report footer).
  * A request comment is any other comment that mentions "benchmark" and
    either (a) uses request/label/run wording (for example "please add the
    benchmark label", "/benchmark", "run the benchmark", "ready to
    benchmark"), or (b) mentions a 7-char or 40-char hex SHA while avoiding
    past-tense report words (scored, result, completed, failed, ...).
  * Pending requests are walked in chronological order.  A later bot comment
    resolves pending requests if the bot comment has no SHA, if the request has
    no target SHA, or if the two SHAs are prefix-compatible.  A later request
    comment that explicitly supersedes earlier request(s) also resolves pending
    requests whose target SHA is prefix-compatible with a SHA in its supersede
    clause.  Remaining pending requests fail the check and their comment ids
    and shortened bodies are reported.

CLI:
  python3 scripts/loop/headlock.py --worktree PATH --repo OWNER/REPO --pr N \\
      [--remote fork] [--branch xenofauna] [--expected-sha SHA] \\
      [--api-base URL] [--json]
"""

from __future__ import annotations

import argparse
import contextlib
import json
import re
import subprocess
import urllib.error
import urllib.request
from collections.abc import Callable
from typing import Any

USER_AGENT = "xenofauna-headlock/1.0 (read-only)"
DEFAULT_API_BASE = "https://api.github.com"
_SHA40_RE = re.compile(r"^[0-9a-fA-F]{40}$")
_BOT_START_RE = re.compile(
    r"Official benchmark started for\s+`?([0-9a-fA-F]{7,40})`?", re.IGNORECASE
)
_BOT_NOT_RUN_RE = re.compile(r"Official benchmark not run:", re.IGNORECASE)
_BOT_RESULT_RE = re.compile(
    r"(^\s*##\s*Official benchmark:)|(<sub>\s*Score\s*=\s*the highest player count)",
    re.IGNORECASE | re.MULTILINE,
)
_COMMIT_SHA_RE = re.compile(r"\bCommit\s+`?([0-9a-fA-F]{7,40})`?", re.IGNORECASE)
_TARGET_SHA_RE = re.compile(r"(?<![0-9a-fA-F])(?:[0-9a-fA-F]{40}|[0-9a-fA-F]{7})(?![0-9a-fA-F])")
_SUPERSEDE_RE = re.compile(r"\bsupersed(?:e|es|ed|ing)\b[^.\n]*", re.IGNORECASE)
_REQUEST_PATTERNS = [
    re.compile(r"^\s*/benchmark\b"),
    re.compile(r"\b(please|kindly|can you|could you|would you)\b[^\n]{0,80}\bbenchmark\b"),
    re.compile(
        r"\b(add|adding|apply|applying|request|requesting|trigger|triggering|"
        r"start|starting|rerun|re-running|run|running)\b[^.\n]{0,50}\bbenchmark\b"
    ),
    re.compile(r"\bbenchmark\b[^.\n]{0,40}\b(label|request|please|ready)\b"),
    re.compile(r"\bready\b[^.\n]{0,40}\bbenchmark\b"),
]
_PAST_REPORT_RE = re.compile(
    r"\b(scored|result|results|ran|completed|finished|failed|passed|previous|"
    r"last|latest|yesterday)\b"
)


class ApiError(RuntimeError):
    """Network, HTTP, or JSON error from the GitHub API."""


class GitError(RuntimeError):
    """Error running a git subprocess."""


class GitHubApi:
    """Anonymous read-only GitHub REST API client using urllib."""

    def __init__(self, api_base: str = DEFAULT_API_BASE, timeout: float = 20.0):
        self.api_base = api_base.rstrip("/")
        self.timeout = timeout

    def get_json(self, path: str) -> Any:
        url = path if path.startswith("http") else f"{self.api_base}{path}"
        request = urllib.request.Request(
            url,
            method="GET",
            headers={
                "User-Agent": USER_AGENT,
                "Accept": "application/vnd.github+json",
                "X-GitHub-Api-Version": "2022-11-28",
            },
        )
        try:
            with urllib.request.urlopen(request, timeout=self.timeout) as response:
                raw = response.read()
        except urllib.error.HTTPError as exc:
            body = ""
            with contextlib.suppress(Exception):
                body = exc.read().decode("utf-8", "replace")[:300]
            detail = f"GET {url}: HTTP {exc.code} {exc.reason}"
            if body:
                detail += f": {body}"
            raise ApiError(detail) from exc
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            raise ApiError(f"GET {url}: {exc}") from exc
        try:
            return json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            raise ApiError(f"GET {url}: invalid JSON response: {exc}") from exc


def default_git_runner(worktree: str, args: list[str]) -> tuple[int, str, str]:
    """Run git in *worktree*; returns (returncode, stdout, stderr)."""
    command = ["git", "-C", str(worktree), *args]
    try:
        proc = subprocess.run(
            command,
            capture_output=True,
            text=True,
            timeout=60,
        )
    except (OSError, subprocess.SubprocessError) as exc:
        raise GitError(f"git {' '.join(args)}: {exc}") from exc
    return proc.returncode, proc.stdout, proc.stderr


def _add_check(checks: list[dict[str, Any]], name: str, ok: bool, detail: str) -> None:
    checks.append({"name": name, "ok": bool(ok), "detail": detail})


def _fetch_paginated(
    api: Any,
    path: str,
    list_key: str | None = None,
    max_pages: int = 20,
) -> list[Any]:
    items: list[Any] = []
    page = 1
    per_page = 100
    while page <= max_pages:
        query = f"per_page={per_page}" if page == 1 else f"per_page={per_page}&page={page}"
        separator = "&" if "?" in path else "?"
        data = api.get_json(f"{path}{separator}{query}")
        if list_key is not None:
            if not isinstance(data, dict):
                raise ApiError(f"GET {path}: expected object response")
            batch = data.get(list_key) or []
            if not isinstance(batch, list):
                raise ApiError(f"GET {path}: expected {list_key} list")
            items.extend(batch)
            total = data.get("total_count")
            if len(batch) < per_page:
                break
            if isinstance(total, int) and len(items) >= total:
                break
        else:
            if not isinstance(data, list):
                raise ApiError(f"GET {path}: expected list response")
            batch = data
            items.extend(batch)
            if len(batch) < per_page:
                break
        page += 1
    return items


def _extract_target_shas(body: str) -> list[str]:
    seen: list[str] = []
    for match in _TARGET_SHA_RE.finditer(body or ""):
        value = match.group(0).lower()
        if value not in seen:
            seen.append(value)
    return seen


def _classify_comment(body: str) -> tuple[str, Any]:
    """Classify a PR comment for the conservative pending-request heuristic."""
    text = body or ""
    match = _BOT_START_RE.search(text)
    if match:
        return "bot_start", match.group(1).lower()
    if _BOT_NOT_RUN_RE.search(text):
        return "bot_not_run", None
    if _BOT_RESULT_RE.search(text):
        match = _COMMIT_SHA_RE.search(text)
        return "bot_result", match.group(1).lower() if match else None
    if not re.search(r"\bbenchmark\b", text, re.IGNORECASE):
        return "other", None
    lower = text.lower()
    shas = _extract_target_shas(text)
    if any(pattern.search(lower) for pattern in _REQUEST_PATTERNS):
        return "request", shas
    if shas and not _PAST_REPORT_RE.search(lower):
        return "request", shas
    return "other", None


def _superseded_shas(body: str) -> list[str]:
    shas: list[str] = []
    for match in _SUPERSEDE_RE.finditer(body or ""):
        for sha in _extract_target_shas(match.group(0)):
            if sha not in shas:
                shas.append(sha)
    return shas


def _shas_compatible(event_sha: str | None, target_shas: list[str]) -> bool:
    if not event_sha or not target_shas:
        return True
    for target in target_shas:
        if event_sha.startswith(target) or target.startswith(event_sha):
            return True
    return False


def _shorten_body(body: str, limit: int = 140) -> str:
    collapsed = " ".join((body or "").split())
    if len(collapsed) <= limit:
        return collapsed
    return collapsed[: limit - 3] + "..."


def _comment_sort_key(comment: dict[str, Any]) -> tuple[str, int]:
    created = str(comment.get("created_at") or "")
    raw_id = comment.get("id")
    numeric_id = 0
    if raw_id is not None:
        try:
            numeric_id = int(raw_id)
        except (TypeError, ValueError):
            numeric_id = 0
    return created, numeric_id


def _run_comment_heuristic(comments: list[dict[str, Any]]) -> tuple[bool, str]:
    ordered = sorted(comments, key=_comment_sort_key)
    pending: list[dict[str, Any]] = []
    request_count = 0
    resolved_count = 0
    for comment in ordered:
        body = comment.get("body")
        if not isinstance(body, str):
            body = ""
        kind, info = _classify_comment(body)
        if kind in ("bot_start", "bot_result", "bot_not_run"):
            if not pending:
                continue
            event_sha = None if kind == "bot_not_run" else info
            remaining: list[dict[str, Any]] = []
            for request in pending:
                if kind == "bot_not_run" or _shas_compatible(event_sha, request["shas"]):
                    resolved_count += 1
                else:
                    remaining.append(request)
            pending = remaining
        elif kind == "request":
            superseded_shas = _superseded_shas(body)
            if superseded_shas and pending:
                remaining = []
                for request in pending:
                    if request["shas"] and any(
                        _shas_compatible(sha, request["shas"]) for sha in superseded_shas
                    ):
                        resolved_count += 1
                    else:
                        remaining.append(request)
                pending = remaining
            request_count += 1
            pending.append(
                {
                    "id": comment.get("id"),
                    "body": body,
                    "shas": info or [],
                    "created_at": comment.get("created_at"),
                }
            )
    if not pending:
        return True, (
            f"no pending benchmark request comments "
            f"({request_count} request(s) detected, {resolved_count} resolved)"
        )
    pieces = []
    for request in pending[:5]:
        targets = ",".join(request["shas"]) if request["shas"] else "?"
        pieces.append(
            f"id={request['id']} target={targets} body={_shorten_body(request['body'])!r}"
        )
    extra = f" (+{len(pending) - 5} more)" if len(pending) > 5 else ""
    detail = (
        f"{len(pending)} pending benchmark request comment(s) with no later "
        f"bot start/result: {', '.join(pieces)}{extra}"
    )
    if resolved_count:
        detail += f"; {resolved_count} earlier request(s) resolved"
    return False, detail


def run_headlock(
    worktree: str,
    repo: str,
    pr: int,
    remote: str = "fork",
    branch: str = "xenofauna",
    expected_sha: str | None = None,
    api_base: str = DEFAULT_API_BASE,
    api: Any | None = None,
    git_runner: Callable[[str, list[str]], tuple[int, str, str]] | None = None,
) -> tuple[dict[str, Any], int]:
    """Run all head-lock checks; returns (report, exit_code)."""
    checks: list[dict[str, Any]] = []
    blocked = False
    if api is None:
        api = GitHubApi(api_base)
    if git_runner is None:
        git_runner = default_git_runner

    # 1. Local HEAD.
    local_sha: str | None = None
    try:
        rc, out, err = git_runner(worktree, ["rev-parse", "HEAD"])
        candidate = out.strip()
        if rc == 0 and _SHA40_RE.match(candidate):
            local_sha = candidate.lower()
            _add_check(checks, "local_head", True, local_sha)
        else:
            message = (err or out).strip()[:200]
            _add_check(
                checks,
                "local_head",
                False,
                f"git rev-parse HEAD failed rc={rc}: {message}",
            )
    except Exception as exc:
        _add_check(checks, "local_head", False, f"git rev-parse HEAD error: {exc}")

    # 2. Clean worktree (no ignored-file filtering; untracked files count).
    try:
        rc, out, err = git_runner(worktree, ["status", "--porcelain"])
        dirty_lines = [line for line in out.splitlines() if line.strip()]
        if rc != 0:
            message = (err or out).strip()[:200]
            _add_check(
                checks,
                "worktree_clean",
                False,
                f"git status --porcelain failed rc={rc}: {message}",
            )
        elif dirty_lines:
            shown = dirty_lines[:30]
            suffix = (
                f" (+{len(dirty_lines) - len(shown)} more)" if len(dirty_lines) > len(shown) else ""
            )
            _add_check(
                checks,
                "worktree_clean",
                False,
                "working tree is dirty: " + "; ".join(shown) + suffix,
            )
        else:
            _add_check(checks, "worktree_clean", True, "working tree is clean")
    except Exception as exc:
        _add_check(checks, "worktree_clean", False, f"git status error: {exc}")

    # 3. Expected SHA.
    if expected_sha:
        normalized_expected = expected_sha.strip().lower()
        if local_sha is None:
            _add_check(
                checks,
                "expected_sha",
                False,
                f"local HEAD unavailable; expected={normalized_expected}",
            )
        elif local_sha == normalized_expected:
            _add_check(
                checks,
                "expected_sha",
                True,
                f"local HEAD matches {normalized_expected}",
            )
        else:
            _add_check(
                checks,
                "expected_sha",
                False,
                f"local HEAD {local_sha} != expected {normalized_expected}",
            )
    else:
        _add_check(
            checks,
            "expected_sha",
            local_sha is not None,
            (
                f"no --expected-sha; candidate local HEAD {local_sha}"
                if local_sha
                else "no --expected-sha and local HEAD unavailable"
            ),
        )

    # 4. Remote branch ref.
    if local_sha is None:
        _add_check(
            checks,
            "remote_head",
            False,
            "local HEAD unavailable; cannot compare remote",
        )
    else:
        ref = f"refs/heads/{branch}"
        try:
            rc, out, err = git_runner(worktree, ["ls-remote", remote, ref])
            if rc != 0:
                message = (err or out).strip()[:200]
                _add_check(
                    checks,
                    "remote_head",
                    False,
                    f"git ls-remote {remote} {ref} failed rc={rc}: {message}",
                )
            else:
                remote_sha = None
                for line in out.splitlines():
                    parts = line.split()
                    if len(parts) >= 2 and parts[1] == ref:
                        remote_sha = parts[0].strip().lower()
                        break
                if remote_sha is None:
                    _add_check(
                        checks,
                        "remote_head",
                        False,
                        f"ref {ref} not found on remote {remote}",
                    )
                elif remote_sha == local_sha:
                    _add_check(
                        checks,
                        "remote_head",
                        True,
                        f"{remote}/{ref} matches local HEAD {local_sha}",
                    )
                else:
                    _add_check(
                        checks,
                        "remote_head",
                        False,
                        f"{remote}/{ref} is {remote_sha}, local HEAD is {local_sha}",
                    )
        except Exception as exc:
            _add_check(
                checks,
                "remote_head",
                False,
                f"git ls-remote {remote} {ref} error: {exc}",
            )

    # 5. PR endpoint checks.
    pr_data: dict[str, Any] | None = None
    try:
        payload = api.get_json(f"/repos/{repo}/pulls/{pr}")
        if not isinstance(payload, dict):
            raise ApiError("PR response is not a JSON object")
        pr_data = payload
    except Exception as exc:
        blocked = True
        _add_check(checks, "pr_api", False, f"GitHub PR API error: {exc}")

    if pr_data is not None:
        head = pr_data.get("head") if isinstance(pr_data.get("head"), dict) else {}
        pr_head_sha = str(head.get("sha") or "").lower()
        _add_check(
            checks,
            "pr_head",
            bool(local_sha and pr_head_sha == local_sha),
            f"local HEAD={local_sha or 'unavailable'} pr.head.sha={pr_head_sha or 'missing'}",
        )

        state = pr_data.get("state")
        _add_check(checks, "pr_state", state == "open", f"state={state!r}")

        draft = pr_data.get("draft")
        _add_check(
            checks,
            "pr_draft",
            draft is False,
            f"draft={draft!r}" + ("; draft PRs are not benchmarkable" if draft else ""),
        )

        mergeable_state = pr_data.get("mergeable_state")
        if mergeable_state == "clean":
            _add_check(checks, "pr_mergeable_state", True, "mergeable_state=clean")
        elif mergeable_state in (None, "unknown", "pending"):
            # GitHub returns null/unknown while computing mergeability.  Treat
            # it as blocked, not silently ready.
            blocked = True
            _add_check(
                checks,
                "pr_mergeable_state",
                False,
                f"mergeable_state={mergeable_state!r}; GitHub has not reported "
                "a clean merge state yet (blocked)",
            )
        else:
            _add_check(
                checks,
                "pr_mergeable_state",
                False,
                f"mergeable_state={mergeable_state!r}; expected 'clean'",
            )

        head_ref = head.get("ref")
        if head_ref is None:
            _add_check(checks, "pr_branch", False, "PR head.ref missing from API response")
        else:
            _add_check(
                checks,
                "pr_branch",
                head_ref == branch,
                f"pr.head.ref={head_ref!r} expected={branch!r}",
            )

        raw_labels = pr_data.get("labels") or []
        labels: list[str] = []
        if isinstance(raw_labels, list):
            for label in raw_labels:
                if isinstance(label, dict):
                    labels.append(str(label.get("name", "")))
                else:
                    labels.append(str(label))
        has_benchmark_label = any(label.strip().lower() == "benchmark" for label in labels)
        label_detail = "labels=" + (", ".join(labels) if labels else "(none)")
        if has_benchmark_label:
            label_detail += "; contains 'benchmark' label"
        _add_check(
            checks,
            "pr_labels",
            not has_benchmark_label,
            label_detail,
        )

    # 6. Check runs for the candidate SHA.
    if local_sha is None:
        _add_check(
            checks,
            "check_runs",
            False,
            "local HEAD unavailable; cannot check commit check-runs",
        )
    else:
        try:
            runs = _fetch_paginated(
                api,
                f"/repos/{repo}/commits/{local_sha}/check-runs",
                list_key="check_runs",
            )
            if not runs:
                _add_check(
                    checks,
                    "check_runs",
                    False,
                    f"no check runs found for {local_sha}",
                )
            else:
                pending_names: list[str] = []
                failed_names: list[str] = []
                for run in runs:
                    if not isinstance(run, dict):
                        continue
                    name = str(run.get("name") or run.get("id") or "?")
                    status = run.get("status")
                    conclusion = run.get("conclusion")
                    if status != "completed":
                        pending_names.append(f"{name}({status})")
                    elif conclusion != "success":
                        failed_names.append(f"{name}({conclusion})")
                ok = not pending_names and not failed_names
                detail = (
                    f"{len(runs)} check run(s): "
                    f"{len(pending_names)} pending, {len(failed_names)} failed"
                )
                if pending_names:
                    detail += "; pending=" + ", ".join(pending_names)
                if failed_names:
                    detail += "; failed=" + ", ".join(failed_names)
                _add_check(checks, "check_runs", ok, detail)
        except Exception as exc:
            blocked = True
            _add_check(
                checks,
                "check_runs",
                False,
                f"GitHub check-runs API error: {exc}",
            )

    # 7. Pending benchmark request heuristic from PR conversation comments.
    try:
        comments = _fetch_paginated(api, f"/repos/{repo}/issues/{pr}/comments", list_key=None)
        comment_ok, comment_detail = _run_comment_heuristic(comments)
        _add_check(checks, "pending_benchmark_request", comment_ok, comment_detail)
    except Exception as exc:
        blocked = True
        _add_check(
            checks,
            "pending_benchmark_request",
            False,
            f"GitHub PR comments API error: {exc}",
        )

    all_ok = all(check["ok"] for check in checks) and not blocked
    report: dict[str, Any] = {
        "ok": all_ok,
        "blocked": blocked,
        "checks": checks,
        "sha": local_sha,
        "short_sha": local_sha[:7] if local_sha else None,
    }
    if blocked:
        exit_code = 2
    elif all_ok:
        exit_code = 0
    else:
        exit_code = 1
    return report, exit_code


def _print_human(report: dict[str, Any], exit_code: int) -> None:
    for check in report["checks"]:
        marker = "PASS" if check["ok"] else "FAIL"
        print(f"{marker} {check['name']}: {check['detail']}")
    print(f"sha: {report['sha']} ({report['short_sha']})")
    if exit_code == 0:
        print("RESULT: READY")
    elif exit_code == 2:
        print("RESULT: BLOCKED (resolve API/network or pending merge state)")
    else:
        print("RESULT: NOT READY")


def main(
    argv: list[str] | None = None,
    api: Any | None = None,
    git_runner: Callable[[str, list[str]], tuple[int, str, str]] | None = None,
) -> int:
    parser = argparse.ArgumentParser(description="Read-only official benchmark head-lock checker.")
    parser.add_argument(
        "--worktree",
        default=".",
        help="path to the submission worktree (default: current directory)",
    )
    parser.add_argument("--repo", required=True, help="GitHub repo as OWNER/REPO")
    parser.add_argument("--pr", type=int, required=True, help="pull request number")
    parser.add_argument("--remote", default="fork", help="git remote (default: fork)")
    parser.add_argument("--branch", default="xenofauna", help="branch name (default: xenofauna)")
    parser.add_argument(
        "--expected-sha",
        default=None,
        help="expected full 40-char commit SHA (default: local HEAD)",
    )
    parser.add_argument(
        "--api-base",
        default=DEFAULT_API_BASE,
        help=f"GitHub API base URL (default: {DEFAULT_API_BASE})",
    )
    parser.add_argument("--json", action="store_true", help="print JSON only")
    args = parser.parse_args(argv)

    api_obj = api if api is not None else GitHubApi(args.api_base)
    report, exit_code = run_headlock(
        worktree=args.worktree,
        repo=args.repo,
        pr=args.pr,
        remote=args.remote,
        branch=args.branch,
        expected_sha=args.expected_sha,
        api_base=args.api_base,
        api=api_obj,
        git_runner=git_runner,
    )
    if args.json:
        print(json.dumps(report, indent=2, sort_keys=True, ensure_ascii=False))
    else:
        _print_human(report, exit_code)
    return exit_code


if __name__ == "__main__":
    raise SystemExit(main())
