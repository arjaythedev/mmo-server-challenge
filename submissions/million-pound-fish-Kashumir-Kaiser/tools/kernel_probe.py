#!/usr/bin/env python3
"""Time-capped target-host probe and conservative, opt-in tuning proposal.

Never changes the server's default dispatch. Probe the exact executable;
feed the resulting configuration into the existing full-load A/B tooling.
"""
import argparse
import datetime as dt
import json
import math
import os
from pathlib import Path
import statistics
import subprocess
import sys
import time

from bench import (DEFAULT, PROFILES, THRESHOLD_WORKERS, THRESHOLD_SENDERS,
                   digest, positive, read_tuning_config, runtime_setting)
from build_matrix import atomic_json
from research_host import host_cpu, identity_key, run_until

ENTRY = Path(__file__).resolve().parents[1]


def choose(result, control, minimum):
    supported = result["supported"]
    actual = result["auto"] if control == "auto" else control
    if actual not in supported:
        raise ValueError("configured control kernel unsupported on target host")
    scenes = ("sparse", "dense")
    summary = {}
    for kernel in supported:
        stats = {}
        for scene in scenes:
            rows = [r for r in result["rows"] if r["kernel"] == kernel and r["scene"] == scene]
            if sorted(r["round"] for r in rows) != list(range(result["rounds"])):
                raise ValueError("incomplete/duplicate probe rounds")
            values = [r["ns_per_lane"] for r in rows]
            if not all(math.isfinite(x) and x > 0 for x in values):
                raise ValueError("invalid probe timings")
            med = statistics.median(values)
            q1, _, q3 = statistics.quantiles(values, n=4, method="inclusive")
            stats[scene] = {"median_ns_per_lane": med, "q1": q1, "q3": q3,
                            "min": min(values), "max": max(values),
                            "relative_iqr": (q3 - q1) / med}
        summary[kernel] = stats
    candidates = []
    for kernel in supported:
        if kernel == actual:
            continue
        gains = []
        for scene in scenes:
            a, b = summary[actual][scene], summary[kernel][scene]
            gain = 1 - b["median_ns_per_lane"] / a["median_ns_per_lane"]
            noise = max(minimum, a["relative_iqr"], b["relative_iqr"])
            gains.append((gain, noise, b["q3"] < a["q1"]))
        # Require both fixed workloads to improve beyond observed spread
        # and nonoverlapping middle quartiles. Otherwise retain control.
        if all(g > n and separate for g, n, separate in gains):
            candidates.append((min(g for g, _, _ in gains), kernel))
    return (max(candidates)[1] if candidates else control), summary


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--server", type=Path, required=True)
    p.add_argument("--profile", choices=[x for x in PROFILES if x != "baseline"],
                   default="threshold")
    p.add_argument("--config", type=Path, help="complete saved config; replaces named profile")
    p.add_argument("--setting", type=runtime_setting, action="append", default=[])
    p.add_argument("--workers", type=positive)
    p.add_argument("--senders", type=int)
    p.add_argument("--cpus", help="optional taskset CPU list for this probe")
    p.add_argument("--rounds", type=positive, default=7)
    p.add_argument("--passes", type=positive, default=32)
    p.add_argument("--timeout-secs", type=positive, default=20)
    p.add_argument("--min-gain", type=float, default=.03)
    p.add_argument("--cache-dir", type=Path)
    p.add_argument("--reuse-cache", action="store_true")
    p.add_argument("--out", type=Path, default=ENTRY / "results/kernel-probe" /
                   dt.datetime.now(dt.timezone.utc).strftime("%Y%m%dT%H%M%SZ"))
    a = p.parse_args()
    if not sys.platform.startswith("linux") or not 3 <= a.rounds <= 31 or not 1 <= a.passes <= 256:
        p.error("use Linux/WSL with 3..31 rounds and 1..256 passes")
    if not 0 <= a.min_gain < 1 or a.timeout_secs < 2 or (a.senders is not None and a.senders < 0):
        p.error("invalid gain, timeout or sender count")
    if a.reuse_cache and a.cache_dir is None:
        p.error("--reuse-cache requires --cache-dir")
    server = a.server.resolve()
    if not server.is_file():
        p.error(f"missing server: {server}")
    base = (read_tuning_config(a.config) if a.config else
            {"settings": {**DEFAULT, **PROFILES[a.profile]},
             "workers": THRESHOLD_WORKERS, "senders": THRESHOLD_SENDERS})
    config = {"settings": {**base["settings"], **dict(a.setting)},
              "workers": a.workers if a.workers is not None else base["workers"],
              "senders": a.senders if a.senders is not None else base["senders"]}
    control = config["settings"]["TIDE_AOI"]
    batch = config["settings"]["TIDE_AOI_BATCH"]
    if batch not in ("0", "32", "64"):
        p.error("probe only supports existing 0/32/64 AOI batch widths")
    width = 16 if batch == "0" else int(batch)
    ident = {"schema": 1, "cpu": host_cpu(), "allowed_cpus": sorted(os.sched_getaffinity(0)),
             "requested_cpus": a.cpus, "binary_sha256": digest(server), "config": config,
             "width": width, "rounds": a.rounds, "passes": a.passes, "min_gain": a.min_gain}
    key = identity_key(ident)
    cache = a.cache_dir.resolve() / (key + ".json") if a.cache_dir else None
    out = a.out.resolve()
    out.mkdir(parents=True, exist_ok=False)
    atomic_json(out / "control.json", config)
    report = {"identity": ident, "cache_key": key, "status": "control",
              "selected": control, "note": "Kernel-only proposal, not full-server performance."}
    begin = time.monotonic()
    try:
        if a.reuse_cache and cache.is_file():
            saved = json.loads(cache.read_text())
            if saved.get("identity") != ident:
                raise ValueError("cached probe identity mismatch")
            result = saved["result"]
            report["cache_hit"] = True
        else:
            cmd = [str(server), "--research-kernel-probe", "--probe-width", str(width),
                   "--probe-rounds", str(a.rounds), "--probe-passes", str(a.passes)]
            if a.cpus:
                cmd = ["taskset", "-c", a.cpus] + cmd
            env = {k: v for k, v in os.environ.items()
                   if not k.startswith("TIDE_") and k not in ("LD_PRELOAD", "LLVM_PROFILE_FILE")}
            _, raw = run_until(cmd, ENTRY, env, begin + a.timeout_secs)
            (out / "raw.json").write_text(raw)
            result = json.loads(raw)
            report["cache_hit"] = False
        if (result.get("rounds"), result.get("passes"), result.get("width")) != (
                a.rounds, a.passes, width):
            raise ValueError("probe dimensions differ from request")
        selected, summary = choose(result, control, a.min_gain)
        report.update(status="candidate" if selected != control else "control-no-clear-win",
                      selected=selected, summary=summary, result=result)
        if cache is not None and not report["cache_hit"]:
            cache.parent.mkdir(parents=True, exist_ok=True)
            atomic_json(cache, {"identity": ident, "result": result})
    except (OSError, ValueError, KeyError, TypeError, TimeoutError, subprocess.SubprocessError) as exc:
        report.update(status="control-probe-unavailable", selected=control, error=str(exc))
        print(f"Probe unavailable, retaining control: {exc}", file=sys.stderr)
    finally:
        report["wall_seconds"] = time.monotonic() - begin
        atomic_json(out / "report.json", report)
        proposal = {**config, "settings": {**config["settings"], "TIDE_AOI": report["selected"]}}
        atomic_json(out / "candidate.json", proposal)
    print(f"{report['status']}: TIDE_AOI={report['selected']}; results: {out}", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
