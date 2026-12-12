#!/usr/bin/env python3
"""Build, train and compare local LLVM PGO servers. Never used by build.sh."""
import argparse
import datetime as dt
import json
import os
from pathlib import Path
import shlex
import subprocess
import sys
import time

from bench import DEFAULT, PROFILES, COMPETITION_FEATURES, digest, runtime_setting
from build_matrix import atomic_json, build_env
from profile_training import evidence, profile_records, scene_arg, scenes_for
from research_host import build_identity, training_context

ENTRY = Path(__file__).resolve().parents[1]
ROOT = ENTRY.parents[1]
BENCH = ENTRY / "tools/bench.py"

def output(cmd, env=None):
    return subprocess.check_output(cmd, cwd=ENTRY, env=env, text=True).strip()

def run(cmd, env=None):
    print("+ " + shlex.join(map(str, cmd)), flush=True)
    subprocess.run(list(map(str, cmd)), cwd=ENTRY, env=env, check=True)

def positive(s):
    n = int(s)
    if n < 1:
        raise argparse.ArgumentTypeError("must be positive")
    return n

def host_triple(version):
    return next(line.split(": ", 1)[1] for line in version.splitlines()
                if line.startswith("host: "))

def build(out, host, flags, base_env, features):
    env = base_env.copy()
    env["CARGO_TARGET_DIR"] = str(out)
    # Cargo's encoded flags preserve paths with spaces without shell splitting.
    env.pop("RUSTFLAGS", None)
    env["CARGO_ENCODED_RUSTFLAGS"] = "\x1f".join(flags)
    cmd = ["cargo", "build", "--release", "--locked", "--target", host,
           "-p", "tide-server"]
    if features:
        cmd += ["--features", features]
    run(cmd, env)
    binary = out / host / "release/tide-server"
    if not binary.is_file():
        raise RuntimeError(f"missing built server: {binary}")
    return binary

def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--self-test", action="store_true")
    p.add_argument("--target-cpu", default="native",
                   help="generic, native, or a supported LLVM target CPU")
    p.add_argument("--lto", choices=["fat", "thin", "off"], default="fat")
    p.add_argument("--codegen-units", type=positive, default=1)
    p.add_argument("--opt-level", type=int, choices=[2,3], default=3)
    p.add_argument("--runtime-profile", choices=[x for x in PROFILES if x != "baseline"],
                   default="threshold")
    p.add_argument("--features", default=COMPETITION_FEATURES, help="same Cargo features for all builds")
    p.add_argument("--setting", type=runtime_setting, action="append", default=[])
    p.add_argument("--terrain", type=Path, default=ENTRY / "terrain.txt")
    p.add_argument("--mix", choices=["smoke", "hotspot"], default="smoke")
    p.add_argument("--train-scene", type=scene_arg, action="append", default=[],
                   help="override mix; NAME:COUNT:SECS:instant|ramp:WEIGHT:MIN_PERIODS:MIN_RECORDS")
    p.add_argument("--train-step-secs", type=positive, default=10)
    p.add_argument("--train-counters", choices=["0", "1"], default="1",
                   help="training-only diagnostic exception; final evaluation uses --setting/default")
    p.add_argument("--train-count", type=positive, default=500)
    p.add_argument("--train-secs", type=positive, default=60)
    p.add_argument("--train-seeds", nargs="+", type=positive, default=[42,617,2027])
    p.add_argument("--eval-count", type=positive, default=2000)
    p.add_argument("--eval-secs", type=positive, default=300)
    p.add_argument("--eval-seeds", nargs="+", type=positive, default=[84,9182])
    p.add_argument("--skip-eval", action="store_true")
    p.add_argument("--port", type=positive, default=7300)
    p.add_argument("--bot", type=Path, default=ROOT / "target/release/tide-bot")
    p.add_argument("--server-cpus")
    p.add_argument("--bot-cpus")
    p.add_argument("--workers", type=positive)
    p.add_argument("--senders", type=int)
    p.add_argument("--bot-threads", type=positive)
    for role in ("fan","io","send","sim","fish"):
        p.add_argument("--pin-"+role)
    p.add_argument("--out", type=Path, default=ENTRY / "results/pgo" /
                   dt.datetime.now(dt.timezone.utc).strftime("%Y%m%dT%H%M%SZ"))
    a = p.parse_args()
    if a.self_test:
        assert host_triple("rustc 1.100.1\nhost: x86_64-unknown-linux-gnu\nLLVM version: 22") == "x86_64-unknown-linux-gnu"
        print("PGO argument helper: PASS")
        return 0
    if not sys.platform.startswith("linux"):
        p.error("use Linux or WSL2")
    if (len(set(a.train_seeds)) != len(a.train_seeds)
        or len(set(a.eval_seeds)) != len(a.eval_seeds)
        or set(a.train_seeds) & set(a.eval_seeds)):
        p.error("training and evaluation seeds must be unique and disjoint")
    if any(seed >= 1 << 64 for seed in a.train_seeds + a.eval_seeds):
        p.error("seeds must fit u64")
    if a.port > 65520 or (a.senders is not None and a.senders < 0):
        p.error("invalid port or sender count")
    if not a.skip_eval and a.eval_secs < 300:
        p.error("evaluation requires a hold of at least 300 seconds")
    out = a.out.resolve()
    bot = a.bot.resolve()
    if not bot.is_file():
        p.error(f"build the unmodified upstream tide-bot first: {bot}")
    a.terrain = a.terrain.resolve()
    if not a.terrain.is_file():
        p.error(f"missing terrain: {a.terrain}")
    try:
        scenes = scenes_for(a)
    except ValueError as exc:
        p.error(str(exc))
    if a.train_counters == "0" and any(s["min_records_per_viewer"] for s in scenes):
        p.error("dense evidence requires --train-counters 1")
    if "," in str(out) or "\n" in str(out):
        p.error("output path cannot contain comma or newline (LLVM weighted-input syntax)")
    version = output(["rustc","-vV"])
    host = host_triple(version)
    sysroot = Path(output(["rustc","--print","sysroot"]))
    profdata = sysroot / "lib/rustlib" / host / "bin/llvm-profdata"
    if not profdata.is_file():
        p.error("matching LLVM tools missing; run rustup component add llvm-tools-preview")
    out.mkdir(parents=True, exist_ok=False)
    raw = out / "raw"
    raw.mkdir()
    merged = out / "merged.profdata"
    env = os.environ.copy()
    env.pop("LLVM_PROFILE_FILE", None)
    env.pop("TIDE_PGO_TRAIN", None)
    env.pop("LD_PRELOAD", None)
    env.pop("CARGO_BUILD_RUSTFLAGS", None)
    env.pop("CARGO_BUILD_TARGET", None)
    env, compiler = build_env(env, out / "baseline",
                              (a.target_cpu, a.lto, a.codegen_units, a.opt_level), None)
    flags = compiler["rustflags"]
    manifest_path = out / "build-config.json"
    runtime = {**DEFAULT, **PROFILES[a.runtime_profile], **dict(a.setting)}
    train_runtime = {**runtime, "TIDE_FANOUT_COUNTERS": a.train_counters}
    manifest = {
        "source_commit": output(["git", "rev-parse", "HEAD"], env),
        "source_status": output(["git", "status", "--porcelain", "--untracked-files=no",
                                 "--", "."], env),
        "rustc": version, "llvm_profdata": output([str(profdata),"--version"]),
        "compiler": compiler, "base_flags": flags, "args": vars(a),
        "profile_build_identity": build_identity(output, env, compiler, a.features, version, host),
        "bot_sha256": digest(bot), "terrain_sha256": digest(a.terrain),
        "runtime_settings": runtime, "training_settings": train_runtime,
        "training_context": training_context(a),
        "scenes": scenes, "builds": {}, "training": [],
        "note": "Local training only; timing misses do not constitute passing capacity.",
    }
    if Path("/proc/cpuinfo").is_file():
        manifest["cpuinfo_first"] = Path("/proc/cpuinfo").read_text().split("\n\n", 1)[0]
    def save():
        atomic_json(manifest_path, manifest)

    def recorded_build(name, build_flags):
        started = time.monotonic()
        entry = {"status": "building", "flags": build_flags}
        manifest["builds"][name] = entry
        save()
        try:
            binary = build(out / name, host, build_flags, env, a.features)
            entry.update(status="built", binary=str(binary), sha256=digest(binary),
                         bytes=binary.stat().st_size)
            return binary
        except (OSError, RuntimeError, subprocess.CalledProcessError) as exc:
            entry.update(status="build-failed", error=str(exc))
            raise
        finally:
            entry["wall_seconds"] = time.monotonic() - started
            save()

    save()
    # Identical source, release profile, feature set and CPU for all builds.
    base = recorded_build("baseline", flags)
    instrumented = recorded_build("instrumented", flags + ["-C", f"profile-generate={raw}"])
    common = [sys.executable, str(BENCH), "--bot", str(bot), "--terrain", str(a.terrain),
              "--port", str(a.port)]
    if a.workers is not None:
        common += ["--workers",str(a.workers)]
    if a.server_cpus:
        common += ["--server-cpus",a.server_cpus]
    if a.bot_cpus:
        common += ["--bot-cpus",a.bot_cpus]
    for field in ("senders","bot_threads","pin_fan","pin_io","pin_send","pin_sim","pin_fish"):
        val = getattr(a,field)
        if val is not None:
            common += ["--"+field.replace("_","-"),str(val)]
    settings = [arg for k, v in a.setting for arg in ("--setting", f"{k}={v}")]
    baseline_settings = [arg for k, v in a.setting for arg in ("--baseline-setting", f"{k}={v}")]
    train_settings = settings + ["--setting", f"TIDE_FANOUT_COUNTERS={a.train_counters}"]
    weighted = []
    scene_dir = out / "scene-profiles"
    scene_dir.mkdir()
    for scene in scenes:
        scene_profiles = []
        for seed in a.train_seeds:
            trial = out / "training" / scene["name"] / str(seed)
            trial_raw = raw / scene["name"] / str(seed)
            trial_raw.mkdir(parents=True)
            cmd = common + train_settings + [
                "--server", str(instrumented), "--profile-dir", str(trial_raw),
                "--profiles", a.runtime_profile, "--count", str(scene["count"]),
                "--secs", str(scene["seconds"]), "--warmup", scene["warmup"],
                "--step-secs", str(a.train_step_secs), "--shutdown-timeout", "60",
                "--seeds", str(seed), "--out", str(trial)]
            started = time.monotonic()
            print("+ " + shlex.join(cmd), flush=True)
            code = subprocess.run(cmd, cwd=ENTRY, env=env).returncode
            item = evidence(trial / f"{seed}-{a.runtime_profile}", scene, code)
            profiles = sorted(trial_raw.glob("*.profraw"))
            item.update(seed=seed, wall_seconds=time.monotonic() - started,
                        instrumented_sha256=manifest["builds"]["instrumented"]["sha256"],
                        profiles=profile_records(profiles))
            if not profiles or any(f.stat().st_size == 0 for f in profiles):
                item.update(accepted=False, profile_status="missing-or-empty")
            else:
                item["profile_status"] = "present"
            manifest["training"].append(item)
            save()
            if not item["accepted"]:
                raise RuntimeError(f"training scene {scene['name']} seed {seed} rejected: "
                                   f"{item['training_status']}: {item['reason']}; "
                                   f"profile={item['profile_status']}")
            scene_profiles.extend(profiles)
        scene_merged = scene_dir / f"{scene['name']}.profdata"
        run([str(profdata), "merge", "-o", str(scene_merged), *map(str, scene_profiles)], env)
        if not scene_merged.is_file() or not scene_merged.stat().st_size:
            raise RuntimeError(f"missing merged scene profile: {scene_merged}")
        weighted.append((scene["weight"], scene_merged))
        manifest.setdefault("scene_profiles", []).append({
            **profile_records([scene_merged])[0], "scene": scene["name"], "weight": scene["weight"]})
        save()
    started = time.monotonic()
    run([str(profdata), "merge", "-o", str(merged),
         *[f"--weighted-input={weight},{path}" for weight, path in weighted]], env)
    if not merged.is_file() or not merged.stat().st_size:
        raise RuntimeError("missing final merged profile")
    (out / "profdata-show.txt").write_text(output([str(profdata), "show", str(merged)], env) + "\n")
    manifest["merged_profile"] = {**profile_records([merged])[0],
                                  "merge_wall_seconds": time.monotonic() - started}
    save()
    optimized = recorded_build("optimized", flags + ["-C", f"profile-use={merged}"])
    print(f"Baseline: {base}\nPGO:      {optimized}\nProfile:  {merged}",flush=True)
    if not a.skip_eval:
        cmd = common + settings + baseline_settings + [
            "--server", str(optimized), "--baseline-server", str(base),
            "--profiles", a.runtime_profile, "baseline", "--baseline-profile", a.runtime_profile,
            "--count", str(a.eval_count), "--secs", str(a.eval_secs),
            "--seeds", *map(str, a.eval_seeds), "--out", str(out / "evaluation")]
        code = subprocess.run(cmd, cwd=ENTRY, env=env).returncode
        manifest["evaluation_exit"] = code
        save()
        return code
    return 0

if __name__ == "__main__":
    sys.exit(main())
