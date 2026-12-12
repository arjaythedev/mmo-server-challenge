#!/usr/bin/env python3
"""Build isolated server variants; optionally compare with the unmodified bot.

This is a local/cloud development helper. It never edits Cargo.toml, build.sh,
the upstream bot, the official scoring harness, or the selected server source.
"""
import argparse
import csv
import datetime as dt
import hashlib
import json
import os
from pathlib import Path
import shlex
import shutil
import subprocess
import sys
import time

from bench import DEFAULT, PROFILES, COMPETITION_FEATURES, runtime_setting

ENTRY = Path(__file__).resolve().parents[1]
ROOT = ENTRY.parents[1]
BENCH = ENTRY / "tools/bench.py"

# (CPU, LTO, codegen units, optimization level)
VARIANTS = {
    "generic-fat": ("generic", "fat", 1, 3),
    "generic-thin": ("generic", "thin", 1, 3),
    "generic-off": ("generic", "off", 1, 3),
    "native-fat": ("native", "fat", 1, 3),
    "native-thin": ("native", "thin", 1, 3),
    "native-off": ("native", "off", 1, 3),
    "native-thin-4": ("native", "thin", 4, 3),
    "native-thin-16": ("native", "thin", 16, 3),
    "native-off-4": ("native", "off", 4, 3),
    "native-opt2": ("native", "fat", 1, 2),
}
DEFAULT_VARIANTS = ["generic-fat", "native-fat", "native-thin",
                    "native-off", "native-thin-4", "native-opt2"]


def positive(s):
    n = int(s)
    if n < 1:
        raise argparse.ArgumentTypeError("must be positive")
    return n


def output(cmd, env=None):
    return subprocess.check_output(cmd, cwd=ENTRY, env=env, text=True).strip()


def run(cmd, env=None):
    cmd = list(map(str, cmd))
    print("+ " + shlex.join(cmd), flush=True)
    subprocess.run(cmd, cwd=ENTRY, env=env, check=True)


def digest(path):
    h = hashlib.sha256()
    with path.open("rb") as f:
        for block in iter(lambda: f.read(1024 * 1024), b""):
            h.update(block)
    return h.hexdigest()


def build_env(base, target_dir, variant, named_cpu):
    cpu, lto, units, level = variant
    if cpu == "native" and named_cpu is not None:
        cpu = named_cpu
    env = base.copy()
    # The manifest's fat-LTO release profile remains untouched. Cargo's
    # environment override affects only this build invocation.
    env.pop("RUSTFLAGS", None)
    env.pop("CARGO_BUILD_RUSTFLAGS", None)
    env.pop("CARGO_ENCODED_RUSTFLAGS", None)
    env.pop("CARGO_BUILD_TARGET", None)
    env["CARGO_TARGET_DIR"] = str(target_dir)
    env["CARGO_PROFILE_RELEASE_LTO"] = lto
    env["CARGO_PROFILE_RELEASE_CODEGEN_UNITS"] = str(units)
    env["CARGO_PROFILE_RELEASE_OPT_LEVEL"] = str(level)
    # Preserve the checked-in debug level and normal unwind semantics.
    env["CARGO_ENCODED_RUSTFLAGS"] = "-C\x1ftarget-cpu=" + cpu
    return env, {"cpu": cpu, "lto": lto, "codegen_units": units,
                 "opt_level": level, "rustflags": ["-C", "target-cpu=" + cpu]}


def atomic_json(path, obj):
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(obj, indent=2, default=str) + "\n")
    tmp.replace(path)


def self_test():
    env, settings = build_env({"RUSTFLAGS": "bad"}, Path("/tmp/build"),
                              VARIANTS["native-thin-4"], "skylake")
    assert "RUSTFLAGS" not in env
    assert settings["cpu"] == "skylake" and settings["codegen_units"] == 4
    assert env["CARGO_ENCODED_RUSTFLAGS"] == "-C\x1ftarget-cpu=skylake"
    assert env["CARGO_PROFILE_RELEASE_LTO"] == "thin"
    print("build-matrix configuration helper: PASS")


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--self-test", action="store_true")
    p.add_argument("--list", action="store_true", help="list build configurations")
    p.add_argument("--variants", nargs="+", choices=VARIANTS, default=DEFAULT_VARIANTS)
    p.add_argument("--native-cpu", help="replace native with an explicit LLVM CPU name")
    p.add_argument("--run", action="store_true", help="run local holds after building")
    p.add_argument("--profile", choices=[x for x in PROFILES if x != "baseline"],
                   default="threshold", help="same runtime settings for every binary")
    p.add_argument("--features", default=COMPETITION_FEATURES, help="same Cargo features for every binary")
    p.add_argument("--setting", type=runtime_setting, action="append", default=[])
    p.add_argument("--terrain", type=Path, default=ENTRY / "terrain.txt")
    p.add_argument("--count", type=positive, default=2000)
    p.add_argument("--secs", type=positive, default=300)
    p.add_argument("--seeds", nargs="+", type=positive, default=[42, 617])
    p.add_argument("--workers", type=positive)
    p.add_argument("--senders", type=int)
    p.add_argument("--bot-threads", type=positive)
    p.add_argument("--port", type=positive, default=7300)
    p.add_argument("--server-cpus")
    p.add_argument("--bot-cpus")
    for role in ("fan", "io", "send", "sim", "fish"):
        p.add_argument("--pin-" + role)
    p.add_argument("--bot", type=Path, default=ROOT / "target/release/tide-bot")
    p.add_argument("--keep-targets", action="store_true",
                   help="retain intermediates (large disk usage); binaries always retained")
    p.add_argument("--out", type=Path, default=ENTRY / "results/build-matrix" /
                   dt.datetime.now(dt.timezone.utc).strftime("%Y%m%dT%H%M%SZ"))
    a = p.parse_args()
    if a.list:
        for name, variant in VARIANTS.items():
            print(name, *variant)
        return 0
    if a.self_test:
        self_test()
        return 0
    if not sys.platform.startswith("linux"):
        p.error("use Linux or WSL2; native binaries target the build host")
    if len(set(a.variants)) != len(a.variants) or len(set(a.seeds)) != len(a.seeds):
        p.error("variants and seeds must be unique")
    if any(s >= 1 << 64 for s in a.seeds):
        p.error("seeds must fit u64")
    if a.port > 65520 or (a.senders is not None and a.senders < 0):
        p.error("invalid port or sender count")
    a.bot = a.bot.resolve()
    if a.run and not a.bot.is_file():
        p.error(f"build the unmodified upstream tide-bot first: {a.bot}")
    a.terrain = a.terrain.resolve()
    if a.run and not a.terrain.is_file():
        p.error(f"missing terrain: {a.terrain}")
    out = a.out.resolve()
    out.mkdir(parents=True, exist_ok=False)
    env = os.environ.copy()
    for name in ("TIDE_PGO_TRAIN", "LLVM_PROFILE_FILE", "LD_PRELOAD"):
        env.pop(name, None)
    version = output(["rustc", "-vV"], env)
    host = next(line.split(": ", 1)[1] for line in version.splitlines()
                if line.startswith("host: "))
    manifest = {
        "source_commit": output(["git", "rev-parse", "HEAD"], env),
        "source_status": output(["git", "status", "--porcelain", "--untracked-files=no",
                                 "--", "."], env),
        "rustc": version,
        "cargo": output(["cargo", "-V"], env),
        "host": host,
        "uname": list(os.uname()),
        "args": vars(a),
        "runtime_settings": {**DEFAULT, **PROFILES[a.profile], **dict(a.setting)},
        "bot_sha256": digest(a.bot) if a.bot.is_file() else None,
        "terrain_sha256": digest(a.terrain) if a.terrain.is_file() else None,
        "timing_note": "New target directories; compiler/shared caches may still be warm.",
        "builds": {},
        "note": "Unscored local A/B; no official competition capacity claim.",
    }
    if Path("/proc/cpuinfo").is_file():
        manifest["cpuinfo_first"] = Path("/proc/cpuinfo").read_text().split("\n\n", 1)[0]
    atomic_json(out / "manifest.json", manifest)
    for name in a.variants:
        target = out / "targets" / name
        build, settings = build_env(env, target, VARIANTS[name], a.native_cpu)
        binary = out / "bin" / name / "tide-server"
        result = {"settings": settings}
        manifest["builds"][name] = result
        started = time.monotonic()
        try:
            cmd = ["cargo", "build", "--release", "--locked", "--target", host,
                   "-p", "tide-server"]
            if a.features:
                cmd += ["--features", a.features]
            run(cmd, build)
            result["build_wall_seconds"] = time.monotonic() - started
            src = target / host / "release/tide-server"
            binary.parent.mkdir(parents=True)
            shutil.copy2(src, binary)
            result.update(status="built", binary=str(binary),
                          sha256=digest(binary), bytes=binary.stat().st_size)
            if not a.keep_targets:
                shutil.rmtree(target)
        except (OSError, subprocess.CalledProcessError) as exc:
            result.update(status="build-failed", error=str(exc),
                          build_wall_seconds=time.monotonic() - started)
            print(f"{name}: {exc}", file=sys.stderr, flush=True)
        atomic_json(out / "manifest.json", manifest)
    failed = any(v["status"] != "built" for v in manifest["builds"].values())
    if not a.run:
        return int(failed)

    common = [sys.executable, str(BENCH), "--bot", str(a.bot), "--terrain", str(a.terrain),
              "--profiles", a.profile, "--count", str(a.count),
              "--secs", str(a.secs), "--port", str(a.port)]
    common += [arg for k, v in a.setting for arg in ("--setting", f"{k}={v}")]
    for field in ("workers", "senders", "bot_threads", "server_cpus", "bot_cpus",
                  "pin_fan", "pin_io", "pin_send", "pin_sim", "pin_fish"):
        val = getattr(a, field)
        if val is not None:
            common += ["--" + field.replace("_", "-"), str(val)]
    rows = []
    for i, seed in enumerate(a.seeds):
        # Reverse alternating orders: fresh processes for every variant/seed.
        names = a.variants if i % 2 == 0 else a.variants[::-1]
        for name in names:
            record = manifest["builds"][name]
            if record["status"] != "built":
                continue
            trial = out / "holds" / f"{seed}-{name}"
            code = subprocess.run(common + ["--server", record["binary"],
                                   "--seeds", str(seed), "--out", str(trial)],
                                  cwd=ENTRY, env=env).returncode
            summary = trial / f"{seed}-{a.profile}" / "summary.json"
            row = {"variant": name, "seed": seed, "exit": code}
            if summary.is_file():
                row.update(json.loads(summary.read_text()))
            else:
                row["status"] = "no-summary"
            rows.append(row)
            failed |= code != 0 or row.get("status") != "pass"
            atomic_json(out / "holds.json", rows)
            fields = list(dict.fromkeys(k for r in rows for k in r))
            with (out / "holds.csv").open("w", newline="") as f:
                w = csv.DictWriter(f, fieldnames=fields)
                w.writeheader()
                w.writerows(rows)
    return int(failed)


if __name__ == "__main__":
    sys.exit(main())
