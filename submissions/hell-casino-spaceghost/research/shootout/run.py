#!/usr/bin/env python3
"""Run one local UDP referee hold at a time. Keep referee JSON and both logs."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import resource
import signal
import subprocess
import time


def cpu_set(value):
    parts = value.split(",")
    return {int(cpu) for cpu in parts}


def server_stats(pid, seconds):
    try:
        stat = Path(f"/proc/{pid}/stat").read_text().rsplit(")", 1)[1].split()
        ticks = int(stat[11]) + int(stat[12])
        hwm = next(line.split()[1] for line in Path(f"/proc/{pid}/status").read_text().splitlines() if line.startswith("VmHWM:"))
        return {"mean_cpu_cores": round(ticks / os.sysconf("SC_CLK_TCK") / seconds, 3), "peak_rss_kib": int(hwm)}
    except (FileNotFoundError, StopIteration):
        return {}


def sha256(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def run(args):
    args.output.mkdir(parents=True, exist_ok=False)
    binary = args.server.resolve(strict=True)
    referee = args.bot.resolve(strict=True)
    env = {**os.environ, "PORT": str(args.port), "HOTSPOT_SEED": str(args.seed)}
    if args.kind == "hybrid" and args.workers is None:
        env["FANOUT_WORKERS"] = "1"
    if args.workers is not None:
        env["FANOUT_WORKERS"] = str(args.workers)
    cmd = [str(binary)]
    terrain = []
    cwd = binary.parent
    if args.kind == "tidepool":
        cwd = args.upstream_root.resolve(strict=True)
        terrain = ["--terrain", str((cwd / "data/tidepool_terrain.txt").resolve(strict=True))]
        cmd += ["--port", str(args.port), "--ports", "16", "--transport", "udp", *terrain]
    elif args.kind in ("bend", "hybrid"):
        cmd += ["+RTS", "--threads", str(len(args.server_cpus)), "--gpu", "off"]
    verdict_file = args.output / "referee.json"
    bot_cmd = [str(referee), "--host", "127.0.0.1", "--transport", "udp", "--port", str(args.port),
               "--mode", args.mode, "--count", str(args.count), "--secs", str(args.seconds),
               "--seed", str(args.seed), "--bot-seed", str(args.bot_seed), "--threads", str(len(args.bot_cpus)),
               "--out", str(verdict_file.resolve()), *terrain]
    with (args.output / "server.log").open("w") as server_log, (args.output / "referee.log").open("w") as bot_log:
        # taskset applies the mask before either process initializes its worker pool.
        pin = lambda cpus: ["taskset", "-c", ",".join(str(c) for c in sorted(cpus))]
        start = time.monotonic()
        server = subprocess.Popen(pin(args.server_cpus) + cmd, cwd=cwd, env=env,
                                  stdout=server_log, stderr=subprocess.STDOUT, start_new_session=True)
        try:
            result = subprocess.run(pin(args.bot_cpus) + bot_cmd, stdout=bot_log, stderr=subprocess.STDOUT,
                                    timeout=args.seconds + 60 * ((args.count + 999) // 1000) + 150)
            wall = time.monotonic() - start
            metadata = {"kind": args.kind, "mode": args.mode, "players": args.count, "seconds": args.seconds,
                        "hotspot_seed": args.seed, "bot_seed": args.bot_seed,
                        "fanout_workers_override": args.workers, "server_cpus": sorted(args.server_cpus), "bot_cpus": sorted(args.bot_cpus),
                        "server_sha256": sha256(binary),
                        "bot_sha256": sha256(referee),
                        "referee_exit": result.returncode, **server_stats(server.pid, wall)}
            if verdict_file.exists():
                report = json.loads(verdict_file.read_text())
                metadata["steps"] = [{k: v for k, v in row.items() if k != "counters"} for row in report.get("steps", [])]
                metadata["valid"] = report.get("valid")
                metadata["void"] = report.get("void")
                metadata["odds_pass"] = report.get("odds_pass")
            if args.mode == "check":
                # The upstream check mode prints text and does not emit --out JSON.
                bot_log.flush()
                metadata["conformant"] = result.returncode == 0 and "CONFORMANT: every core check passed." in (args.output / "referee.log").read_text()
            (args.output / "run.json").write_text(json.dumps(metadata, indent=2) + "\n")
            print(json.dumps(metadata), flush=True)
            if args.mode == "check" and not metadata["conformant"]:
                raise SystemExit("Conformance check failed; inspect referee.log")
            if args.mode != "check" and not verdict_file.exists():
                raise SystemExit("Referee did not write a report; inspect referee.log")
        finally:
            if server.poll() is None:
                os.killpg(server.pid, signal.SIGTERM)
                try:
                    server.wait(timeout=3)
                except subprocess.TimeoutExpired:
                    os.killpg(server.pid, signal.SIGKILL)
                    server.wait()


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("kind", choices=("nelua", "hybrid", "bend", "tidepool"))
    p.add_argument("--server", type=Path, required=True)
    p.add_argument("--bot", type=Path, required=True)
    p.add_argument("--upstream-root", type=Path)
    p.add_argument("--mode", choices=("hold", "check"), default="hold")
    p.add_argument("--count", type=int, default=1000)
    p.add_argument("--seconds", type=int, default=300)
    p.add_argument("--workers", type=int, choices=range(1, 17), help="override the Nelua port worker count")
    p.add_argument("--port", type=int, default=18600)
    p.add_argument("--seed", type=int, default=42)
    p.add_argument("--bot-seed", type=int, default=718)
    p.add_argument("--server-cpus", type=cpu_set, default={0, 1})
    p.add_argument("--bot-cpus", type=cpu_set, default={2, 3})
    p.add_argument("--output", type=Path, required=True)
    a = p.parse_args()
    if a.kind == "tidepool" and a.upstream_root is None:
        p.error("Tidepool needs --upstream-root")
    if a.server_cpus & a.bot_cpus or not (a.server_cpus | a.bot_cpus) <= os.sched_getaffinity(0):
        p.error("select disjoint server and referee CPUs available to this process")
    soft, hard = resource.getrlimit(resource.RLIMIT_NOFILE)
    needed = a.count + 256
    if soft < needed:
        resource.setrlimit(resource.RLIMIT_NOFILE, (needed, hard))
    run(a)
