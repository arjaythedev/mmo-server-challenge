"""Shared identities and deadline-aware subprocesses for owner-run research."""
import hashlib
import json
import os
from pathlib import Path
import platform
import signal
import subprocess
import time


def identity_key(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(",", ":"),
                                     default=str).encode()).hexdigest()


def host_cpu():
    # Exclude volatile MHz, bogomips and process-specific data. Include
    # every distinct core signature (hybrid hosts need not be uniform).
    fields = {"vendor_id", "cpu family", "model", "model name", "stepping",
              "microcode", "flags", "Features", "CPU implementer", "CPU part",
              "CPU architecture", "CPU revision"}
    signatures = set()
    path = Path("/proc/cpuinfo")
    if path.is_file():
        for block in path.read_text().split("\n\n"):
            row = {}
            for line in block.splitlines():
                key, sep, value = line.partition(":")
                if sep and key.strip() in fields:
                    row[key.strip()] = " ".join(value.strip().split())
            if row:
                signatures.add(json.dumps(row, sort_keys=True))
    return {"machine": platform.machine(), "kernel": platform.release(),
            "cores": [json.loads(s) for s in sorted(signatures)]}


def build_identity(capture, env, compiler, features, version, host):
    # A deliberately conservative profile reuse key. Refuse dirty
    # checkouts; exact source commit and toolchain must agree. Explicit
    # environment overrides and the effective target feature set matter.
    relevant = ("CARGO_PROFILE_", "CARGO_TARGET_", "CARGO_BUILD_", "RUSTC",
                "RUSTDOC", "RUSTUP_TOOLCHAIN", "CC", "CXX", "AR", "CFLAGS",
                "CXXFLAGS", "LDFLAGS", "RUSTFLAGS", "CARGO_ENCODED_RUSTFLAGS")
    build_vars = {k: v for k, v in env.items()
                  if k.startswith(relevant) and k != "CARGO_TARGET_DIR"}
    return {
        "source_commit": capture(["git", "rev-parse", "HEAD"], env),
        "source_status": capture(["git", "status", "--porcelain",
                                  "--untracked-files=normal", "--", "."], env),
        "rustc": version, "cargo": capture(["cargo", "-V"], env),
        "host": host, "cpu": host_cpu(), "compiler": compiler,
        "features": features, "build_env": build_vars,
        "target_cfg": capture(["rustc", "--print", "cfg", "--target", host,
                               *compiler["rustflags"]], env),
    }


def training_context(args):
    # Match explicit allocation and affinity requests. Unspecified and
    # explicitly supplied defaults are intentionally distinguished.
    return {field: getattr(args, field, None) for field in (
        "workers", "senders", "bot_threads", "server_cpus", "bot_cpus",
        "pin_fan", "pin_io", "pin_send", "pin_sim", "pin_fish")}


def run_until(cmd, cwd, env, deadline, *, log=None, check=True):
    """Bound the complete process group, not just cargo or the runner parent.

    Returns (exit code, captured text). On timeout all children in the
    session receive SIGTERM, then SIGKILL. This is Linux/WSL research
    tooling; a killed training stage must never donate a partial profile.
    """
    remaining = deadline - time.monotonic()
    if remaining <= 1.0:
        raise TimeoutError("no stage time remains")
    stream = log.open("w") if log is not None else None
    try:
        proc = subprocess.Popen(list(map(str, cmd)), cwd=cwd, env=env,
                                stdout=stream if stream else subprocess.PIPE,
                                stderr=subprocess.STDOUT, text=True,
                                start_new_session=True)
        try:
            output, _ = proc.communicate(timeout=max(.001, deadline - time.monotonic() - .75))
        except (subprocess.TimeoutExpired, KeyboardInterrupt):
            for sig in (signal.SIGTERM, signal.SIGKILL):
                try:
                    os.killpg(proc.pid, sig)
                except ProcessLookupError:
                    pass
                if sig == signal.SIGTERM:
                    time.sleep(.25)
            proc.communicate()
            raise
        if check and proc.returncode:
            raise subprocess.CalledProcessError(proc.returncode, cmd, output=output)
        return proc.returncode, output or ""
    finally:
        if stream:
            stream.close()
