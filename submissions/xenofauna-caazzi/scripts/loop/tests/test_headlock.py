#!/usr/bin/env python3
import contextlib
import io
import json
import subprocess
import sys
import tempfile
import unittest
import urllib.error
from email.message import Message
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import headlock

REPO = "owner/repo"
PR = 12
PR_PATH = f"/repos/{REPO}/pulls/{PR}"
COMMENTS_PATH = f"/repos/{REPO}/issues/{PR}/comments"


def checks_path(sha):
    return f"/repos/{REPO}/commits/{sha}/check-runs"


class FakeApi:
    def __init__(self, responses):
        self.responses = dict(responses)
        self.calls = []

    def get_json(self, path):
        self.calls.append(path)
        base = path.split("?", 1)[0]
        if base not in self.responses:
            raise AssertionError(f"unexpected API path: {path}")
        value = self.responses[base]
        if isinstance(value, Exception):
            raise value
        return value


def pr_payload(sha, branch="xenofauna", **overrides):
    payload = {
        "head": {"sha": sha, "ref": branch},
        "state": "open",
        "draft": False,
        "mergeable_state": "clean",
        "labels": [],
    }
    payload.update(overrides)
    return payload


def check_runs_payload(runs=None):
    if runs is None:
        runs = [
            {
                "name": "submission",
                "status": "completed",
                "conclusion": "success",
            }
        ]
    return {"total_count": len(runs), "check_runs": runs}


class HeadlockTestBase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.repo_dir = Path(self.tmp.name) / "repo"
        subprocess.run(["git", "init", "-q", str(self.repo_dir)], check=True)
        subprocess.run(
            ["git", "-C", str(self.repo_dir), "config", "user.email", "t@example.com"],
            check=True,
        )
        subprocess.run(
            ["git", "-C", str(self.repo_dir), "config", "user.name", "Test User"],
            check=True,
        )
        (self.repo_dir / "file.txt").write_text("one\n", encoding="utf-8")
        subprocess.run(["git", "-C", str(self.repo_dir), "add", "."], check=True)
        subprocess.run(
            ["git", "-C", str(self.repo_dir), "commit", "-q", "-m", "init"],
            check=True,
        )
        self.sha = subprocess.check_output(
            ["git", "-C", str(self.repo_dir), "rev-parse", "HEAD"], text=True
        ).strip()

    def tearDown(self):
        self.tmp.cleanup()

    def make_git_runner(
        self,
        ls_remote_sha=None,
        ls_remote_rc=0,
        ls_remote_stderr="",
        ls_remote_ref=None,
    ):
        state = {
            "ls_remote_sha": self.sha if ls_remote_sha is None else ls_remote_sha,
            "ls_remote_rc": ls_remote_rc,
            "ls_remote_stderr": ls_remote_stderr,
            "ls_remote_ref": ls_remote_ref or "refs/heads/xenofauna",
        }

        def runner(worktree, args):
            if args and args[0] == "ls-remote":
                if state["ls_remote_rc"] != 0:
                    return state["ls_remote_rc"], "", state["ls_remote_stderr"]
                return (
                    0,
                    f"{state['ls_remote_sha']}\t{state['ls_remote_ref']}\n",
                    "",
                )
            return headlock.default_git_runner(worktree, args)

        return runner

    def make_api(
        self,
        sha=None,
        pr_over=None,
        runs=None,
        comments=None,
        pr_exc=None,
        checks_exc=None,
        comments_exc=None,
    ):
        target_sha = self.sha if sha is None else sha
        pr_value = pr_payload(target_sha) if pr_over is None else pr_over
        if pr_exc is not None:
            pr_value = pr_exc
        checks_value = check_runs_payload(runs) if not isinstance(runs, Exception) else runs
        if checks_exc is not None:
            checks_value = checks_exc
        comments_value = [] if comments is None else comments
        if comments_exc is not None:
            comments_value = comments_exc
        return FakeApi(
            {
                PR_PATH: pr_value,
                checks_path(target_sha): checks_value,
                COMMENTS_PATH: comments_value,
            }
        )

    def run_checks(
        self,
        api=None,
        git_runner=None,
        expected_sha=None,
        sha=None,
    ):
        if api is None:
            api = self.make_api(sha=sha)
        if git_runner is None:
            git_runner = self.make_git_runner()
        return headlock.run_headlock(
            worktree=str(self.repo_dir),
            repo=REPO,
            pr=PR,
            remote="fork",
            branch="xenofauna",
            expected_sha=expected_sha,
            api=api,
            git_runner=git_runner,
        )

    def check_by_name(self, report, name):
        matches = [c for c in report["checks"] if c["name"] == name]
        self.assertEqual(len(matches), 1, f"check {name} not unique/present")
        return matches[0]


class HeadlockPassTests(HeadlockTestBase):
    def test_clean_pass(self):
        report, code = self.run_checks(expected_sha=self.sha)
        self.assertEqual(code, 0)
        self.assertTrue(report["ok"])
        self.assertFalse(report["blocked"])
        self.assertEqual(report["sha"], self.sha)
        self.assertEqual(report["short_sha"], self.sha[:7])
        names = [c["name"] for c in report["checks"]]
        for expected in [
            "local_head",
            "worktree_clean",
            "expected_sha",
            "remote_head",
            "pr_head",
            "pr_state",
            "pr_draft",
            "pr_mergeable_state",
            "pr_branch",
            "pr_labels",
            "check_runs",
            "pending_benchmark_request",
        ]:
            self.assertIn(expected, names)
        self.assertTrue(all(c["ok"] for c in report["checks"]))

    def test_cli_json_output(self):
        api = self.make_api()
        git_runner = self.make_git_runner()
        stdout = io.StringIO()
        with contextlib.redirect_stdout(stdout):
            code = headlock.main(
                [
                    "--worktree",
                    str(self.repo_dir),
                    "--repo",
                    REPO,
                    "--pr",
                    str(PR),
                    "--json",
                ],
                api=api,
                git_runner=git_runner,
            )
        self.assertEqual(code, 0)
        report = json.loads(stdout.getvalue())
        self.assertTrue(report["ok"])
        self.assertEqual(report["sha"], self.sha)
        self.assertEqual(report["short_sha"], self.sha[:7])
        self.assertIsInstance(report["checks"], list)

    def test_cli_human_output(self):
        api = self.make_api()
        git_runner = self.make_git_runner()
        stdout = io.StringIO()
        with contextlib.redirect_stdout(stdout):
            code = headlock.main(
                [
                    "--worktree",
                    str(self.repo_dir),
                    "--repo",
                    REPO,
                    "--pr",
                    str(PR),
                ],
                api=api,
                git_runner=git_runner,
            )
        self.assertEqual(code, 0)
        text = stdout.getvalue()
        self.assertIn("PASS local_head:", text)
        self.assertIn("RESULT: READY", text)
        self.assertNotIn("FAIL ", text)

    def test_resolved_benchmark_request_comment_passes(self):
        comments = [
            {
                "id": 1,
                "created_at": "2026-12-17T00:00:00Z",
                "body": "Please add the benchmark label for this commit.",
            },
            {
                "id": 2,
                "created_at": "2026-12-17T00:01:00Z",
                "body": (
                    f"Official benchmark started for `{self.sha[:7]}` "
                    "(https://github.com/owner/repo/actions/runs/1). "
                    "It takes 30 to 120 minutes; the score lands here."
                ),
            },
        ]
        report, code = self.run_checks(api=self.make_api(comments=comments))
        self.assertEqual(code, 0)
        check = self.check_by_name(report, "pending_benchmark_request")
        self.assertTrue(check["ok"])
        self.assertIn("1 request(s) detected", check["detail"])
        self.assertIn("1 resolved", check["detail"])

    def test_superseded_request_resolved_by_later_request_and_bot_start(self):
        comments = [
            {
                "id": 7620216850,
                "created_at": "2026-12-16T00:00:00Z",
                "body": "Please run the benchmark on `2e93969`.",
            },
            {
                "id": 7683164980,
                "created_at": "2026-12-16T00:10:00Z",
                "body": (
                    "Please run the benchmark on `8e011f0`. "
                    "This supersedes the earlier rerun request on `2e93969`."
                ),
            },
            {
                "id": 7683999999,
                "created_at": "2026-12-16T00:11:00Z",
                "body": "Official benchmark started for `8e011f0` (log).",
            },
        ]
        report, code = self.run_checks(api=self.make_api(comments=comments))
        self.assertEqual(code, 0)
        check = self.check_by_name(report, "pending_benchmark_request")
        self.assertTrue(check["ok"])
        self.assertIn("2 request(s) detected", check["detail"])
        self.assertIn("2 resolved", check["detail"])

    def test_superseded_multi_sha_request_resolved_by_later_request_and_bot_start(self):
        comments = [
            {
                "id": 7786924410,
                "created_at": "2026-12-16T02:00:00Z",
                "body": (
                    "Please add the benchmark label for `b1a424a` "
                    "(older commits `f407340`, `5be194a`, `92e8fb3`, `6bb44e7`)."
                ),
            },
            {
                "id": 7800735622,
                "created_at": "2026-12-16T03:00:00Z",
                "body": (
                    "Please add the benchmark label for `e4db7ba`. "
                    "This supersedes the pending `b1a424a` request."
                ),
            },
            {
                "id": 7800999999,
                "created_at": "2026-12-16T03:01:00Z",
                "body": "Official benchmark started for `e4db7ba` (log).",
            },
        ]
        report, code = self.run_checks(api=self.make_api(comments=comments))
        self.assertEqual(code, 0)
        check = self.check_by_name(report, "pending_benchmark_request")
        self.assertTrue(check["ok"])
        self.assertIn("2 request(s) detected", check["detail"])
        self.assertIn("2 resolved", check["detail"])

    def test_result_comment_alone_is_not_a_request(self):
        comments = [
            {
                "id": 10,
                "created_at": "2026-12-17T01:00:00Z",
                "body": (
                    f"## Official benchmark: **9,000 players**\n\n"
                    f"Commit `{self.sha[:7]}` · HOTSPOT_SEED `1` · "
                    "[run log](https://github.com/owner/repo/actions/runs/2)\n"
                ),
            }
        ]
        report, code = self.run_checks(api=self.make_api(comments=comments))
        self.assertEqual(code, 0)
        self.assertTrue(self.check_by_name(report, "pending_benchmark_request")["ok"])


class HeadlockFailureTests(HeadlockTestBase):
    def test_dirty_tree(self):
        (self.repo_dir / "dirty.txt").write_text("untracked\n", encoding="utf-8")
        report, code = self.run_checks()
        self.assertEqual(code, 1)
        self.assertFalse(report["ok"])
        check = self.check_by_name(report, "worktree_clean")
        self.assertFalse(check["ok"])
        self.assertIn("dirty.txt", check["detail"])

    def test_expected_sha_mismatch(self):
        wrong = "0" * 40
        report, code = self.run_checks(expected_sha=wrong)
        self.assertEqual(code, 1)
        check = self.check_by_name(report, "expected_sha")
        self.assertFalse(check["ok"])
        self.assertIn(wrong, check["detail"])
        self.assertIn(self.sha, check["detail"])

    def test_remote_head_mismatch_and_missing_ref(self):
        wrong = "1" * 40
        report, code = self.run_checks(git_runner=self.make_git_runner(ls_remote_sha=wrong))
        self.assertEqual(code, 1)
        check = self.check_by_name(report, "remote_head")
        self.assertFalse(check["ok"])
        self.assertIn(wrong, check["detail"])

        report, code = self.run_checks(
            git_runner=self.make_git_runner(
                ls_remote_ref="refs/heads/other", ls_remote_sha=self.sha
            )
        )
        self.assertEqual(code, 1)
        self.assertIn("not found", self.check_by_name(report, "remote_head")["detail"])

    def test_pr_head_mismatch_and_branch_mismatch(self):
        other = "2" * 40
        report, code = self.run_checks(
            api=self.make_api(pr_over=pr_payload(other, branch="other-branch"))
        )
        self.assertEqual(code, 1)
        self.assertFalse(self.check_by_name(report, "pr_head")["ok"])
        branch_check = self.check_by_name(report, "pr_branch")
        self.assertFalse(branch_check["ok"])
        self.assertIn("other-branch", branch_check["detail"])

    def test_pending_and_failed_check_runs(self):
        runs = [
            {"name": "submission", "status": "completed", "conclusion": "success"},
            {"name": "ci", "status": "in_progress", "conclusion": None},
            {"name": "lint", "status": "completed", "conclusion": "failure"},
        ]
        report, code = self.run_checks(api=self.make_api(runs=runs))
        self.assertEqual(code, 1)
        check = self.check_by_name(report, "check_runs")
        self.assertFalse(check["ok"])
        self.assertIn("ci(in_progress)", check["detail"])
        self.assertIn("lint(failure)", check["detail"])
        self.assertIn("1 pending", check["detail"])
        self.assertIn("1 failed", check["detail"])

    def test_no_check_runs_fails(self):
        report, code = self.run_checks(api=self.make_api(runs=[]))
        self.assertEqual(code, 1)
        check = self.check_by_name(report, "check_runs")
        self.assertFalse(check["ok"])
        self.assertIn("no check runs", check["detail"])

    def test_benchmark_label_fails(self):
        report, code = self.run_checks(
            api=self.make_api(
                pr_over=pr_payload(self.sha, labels=[{"name": "Benchmark"}, {"name": "other"}])
            )
        )
        self.assertEqual(code, 1)
        check = self.check_by_name(report, "pr_labels")
        self.assertFalse(check["ok"])
        self.assertIn("benchmark", check["detail"])

    def test_draft_pr_fails(self):
        report, code = self.run_checks(api=self.make_api(pr_over=pr_payload(self.sha, draft=True)))
        self.assertEqual(code, 1)
        check = self.check_by_name(report, "pr_draft")
        self.assertFalse(check["ok"])
        self.assertIn("draft=True", check["detail"])

    def test_closed_pr_fails(self):
        report, code = self.run_checks(
            api=self.make_api(pr_over=pr_payload(self.sha, state="closed"))
        )
        self.assertEqual(code, 1)
        self.assertFalse(self.check_by_name(report, "pr_state")["ok"])

    def test_null_or_pending_mergeable_state_blocked(self):
        for value in (None, "unknown", "pending"):
            report, code = self.run_checks(
                api=self.make_api(pr_over=pr_payload(self.sha, mergeable_state=value))
            )
            self.assertEqual(code, 2, value)
            self.assertTrue(report["blocked"])
            self.assertFalse(report["ok"])
            check = self.check_by_name(report, "pr_mergeable_state")
            self.assertFalse(check["ok"])
            self.assertIn("blocked", check["detail"])

    def test_pending_benchmark_request_comment_detection(self):
        body = "Please add the benchmark label for the candidate commit. Ready to run."
        comments = [
            {
                "id": 555,
                "created_at": "2026-12-17T02:00:00Z",
                "body": body,
            }
        ]
        report, code = self.run_checks(api=self.make_api(comments=comments))
        self.assertEqual(code, 1)
        check = self.check_by_name(report, "pending_benchmark_request")
        self.assertFalse(check["ok"])
        self.assertIn("id=555", check["detail"])
        self.assertIn("Please add the benchmark label", check["detail"])

    def test_request_with_target_sha_requires_compatible_bot_sha(self):
        target = "abcdef1"
        comments = [
            {
                "id": 1,
                "created_at": "2026-12-17T00:00:00Z",
                "body": f"Benchmark target `{target}` is ready.",
            },
            {
                "id": 2,
                "created_at": "2026-12-17T00:05:00Z",
                "body": "Official benchmark started for `1234567` (log).",
            },
        ]
        report, code = self.run_checks(api=self.make_api(comments=comments))
        self.assertEqual(code, 1)
        check = self.check_by_name(report, "pending_benchmark_request")
        self.assertFalse(check["ok"])
        self.assertIn("id=1", check["detail"])

        # A later bot comment for the matching SHA resolves it.
        comments.append(
            {
                "id": 3,
                "created_at": "2026-12-17T00:06:00Z",
                "body": (
                    f"## Official benchmark: **9,500 players**\n\n"
                    f"Commit `{target}` · [run log](https://example.com/actions/runs/3)\n"
                ),
            }
        )
        report, code = self.run_checks(api=self.make_api(comments=comments))
        self.assertEqual(code, 0)
        self.assertTrue(self.check_by_name(report, "pending_benchmark_request")["ok"])

    def test_supersede_result_sha_does_not_resolve_unrelated_request(self):
        comments = [
            {
                "id": 900,
                "created_at": "2026-12-16T04:00:00Z",
                "body": "Please add the benchmark label for `abcdef1`.",
            },
            {
                "id": 901,
                "created_at": "2026-12-16T04:05:00Z",
                "body": (
                    "Please add the benchmark label for `fedcba9`. "
                    "This supersedes the earlier benchmark result on `f407340`."
                ),
            },
            {
                "id": 902,
                "created_at": "2026-12-16T04:06:00Z",
                "body": "Official benchmark started for `fedcba9` (log).",
            },
        ]
        report, code = self.run_checks(api=self.make_api(comments=comments))
        self.assertEqual(code, 1)
        check = self.check_by_name(report, "pending_benchmark_request")
        self.assertFalse(check["ok"])
        self.assertIn("id=900", check["detail"])
        self.assertIn("1 pending", check["detail"])

    def test_past_report_comment_not_treated_as_request(self):
        comments = [
            {
                "id": 77,
                "created_at": "2026-12-17T00:00:00Z",
                "body": "The last benchmark scored 9,500 on abcdef1 yesterday.",
            }
        ]
        report, code = self.run_checks(api=self.make_api(comments=comments))
        self.assertEqual(code, 0)
        self.assertIn(
            "0 request(s) detected",
            self.check_by_name(report, "pending_benchmark_request")["detail"],
        )


class HeadlockApiErrorTests(HeadlockTestBase):
    def test_pr_api_error_blocks_with_exit_2(self):
        api = self.make_api(pr_exc=headlock.ApiError("HTTP 403 rate limited"))
        report, code = self.run_checks(api=api)
        self.assertEqual(code, 2)
        self.assertTrue(report["blocked"])
        self.assertFalse(report["ok"])
        check = self.check_by_name(report, "pr_api")
        self.assertFalse(check["ok"])
        self.assertIn("rate limited", check["detail"])

    def test_check_runs_api_error_blocks(self):
        api = self.make_api(checks_exc=headlock.ApiError("network down"))
        report, code = self.run_checks(api=api)
        self.assertEqual(code, 2)
        self.assertTrue(report["blocked"])
        check = self.check_by_name(report, "check_runs")
        self.assertFalse(check["ok"])
        self.assertIn("network down", check["detail"])

    def test_comments_api_error_blocks(self):
        api = self.make_api(comments_exc=headlock.ApiError("comments failed"))
        report, code = self.run_checks(api=api)
        self.assertEqual(code, 2)
        self.assertTrue(report["blocked"])
        check = self.check_by_name(report, "pending_benchmark_request")
        self.assertFalse(check["ok"])
        self.assertIn("comments failed", check["detail"])

    def test_github_api_network_error_and_http_error(self):
        client = headlock.GitHubApi("https://api.github.com")
        with mock.patch(
            "urllib.request.urlopen",
            side_effect=urllib.error.URLError("offline"),
        ):
            with self.assertRaises(headlock.ApiError) as cm:
                client.get_json("/repos/owner/repo")
            self.assertIn("offline", str(cm.exception))

        http_error = urllib.error.HTTPError(
            "https://api.github.com/x",
            403,
            "rate limit exceeded",
            Message(),
            io.BytesIO(b'{"message":"API rate limit exceeded"}'),
        )
        with mock.patch("urllib.request.urlopen", side_effect=http_error):
            with self.assertRaises(headlock.ApiError) as cm:
                client.get_json("/x")
            self.assertIn("HTTP 403", str(cm.exception))
            self.assertIn("rate limit", str(cm.exception))

    def test_anonymous_request_has_user_agent_and_no_token(self):
        captured = {}

        class FakeResponse:
            def __enter__(self):
                return self

            def __exit__(self, *args):
                return False

            def read(self):
                return b'{"ok": true}'

        def fake_urlopen(request, timeout=None):
            captured["request"] = request
            captured["timeout"] = timeout
            return FakeResponse()

        with mock.patch("urllib.request.urlopen", side_effect=fake_urlopen):
            data = headlock.GitHubApi("https://api.github.com").get_json("/x")
        self.assertEqual(data, {"ok": True})
        request = captured["request"]
        self.assertEqual(request.get_header("User-agent"), headlock.USER_AGENT)
        self.assertIsNone(request.get_header("Authorization"))
        self.assertNotIn("token", request.full_url.lower())


if __name__ == "__main__":
    unittest.main()
