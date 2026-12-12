#!/usr/bin/env python3
"""Replay a chosen compiler recipe under a local build-time budget.

Never runs an evaluation hold or touches the submission build/run scripts.
Build a compatible control first; select only a completed executable.
"""
import argparse
import datetime as dt
import fcntl
import json
import os
from pathlib import Path
import shlex
import shutil
import subprocess
import sys
import time

from bench import DEFAULT, PROFILES, COMPETITION_FEATURES, digest, positive, runtime_setting
from build_matrix import VARIANTS, atomic_json, build_env
from profile_training import evidence, profile_records
from research_host import build_identity, identity_key, run_until, training_context

ENTRY = Path(__file__).resolve().parents[1]
ROOT = ENTRY.parents[1]
BENCH = ENTRY / "tools/bench.py"


def publish(source, dest):
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_name(dest.name + ".tmp")
    try:
        shutil.copy2(source, tmp)
        tmp.replace(dest)
    finally:
        tmp.unlink(missing_ok=True)


def record_binary(path):
    return {"path": str(path), "sha256": digest(path), "bytes": path.stat().st_size}


def checked_profile(manifest_path, profile, identity, runtime, context, bot, terrain):
    old = json.loads(manifest_path.read_text())
    previous = old.get("profile_build_identity")
    if not previous:
        raise ValueError("profile lacks build identity; collect with the new PGO driver")
    if identity["source_status"] or previous.get("source_status"):
        raise ValueError("saved-profile replay requires a clean source checkout")
    if previous != identity:
        different = sorted(k for k in set(previous) | set(identity)
                           if previous.get(k) != identity.get(k))
        raise ValueError("saved profile is incompatible: " + ", ".join(different))
    if old.get("runtime_settings") != runtime:
        raise ValueError("saved profile runtime settings differ from the replay recipe")
    if old.get("training_context") != context:
        raise ValueError("saved profile worker/sender/affinity context differs")
    if not terrain.is_file() or digest(terrain) != old.get("terrain_sha256"):
        raise ValueError("saved profile terrain missing or SHA-256 mismatch")
    bot_verified = bot.is_file()
    if bot_verified and digest(bot) != old.get("bot_sha256"):
        raise ValueError("saved profile bot SHA-256 mismatch")
    info = old.get("merged_profile", {})
    if not profile.is_file() or not profile.stat().st_size or digest(profile) != info.get("sha256"):
        raise ValueError("saved profile missing, empty or SHA-256 mismatch")
    training = old.get("training", [])
    if not training or not all(row.get("accepted") is True for row in training):
        raise ValueError("saved profile has incomplete or rejected training provenance")
    # Verify every intended scene/seed was accepted, not just a prefix.
    if "scenes" in old:
        expected = {(scene["name"], seed) for scene in old["scenes"]
                    for seed in old["args"]["train_seeds"]}
        observed = {(row["scene"]["name"], row["seed"]) for row in training}
        if expected != observed or len(training) != len(expected):
            raise ValueError("saved profile is missing an intended scene/seed")
    return {"path": str(profile), "sha256": info["sha256"],
            "bytes": profile.stat().st_size, "manifest": str(manifest_path),
            "manifest_sha256": digest(manifest_path),
            "training_seeds": sorted({row["seed"] for row in training}),
            "bot_sha256": old.get("bot_sha256"), "bot_verified": bot_verified,
            "terrain_sha256": old["terrain_sha256"]}


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--recipe", choices=["plain", "saved-pgo", "bounded-pgo"], default="plain")
    p.add_argument("--variant", choices=VARIANTS, default="native-fat")
    p.add_argument("--native-cpu")
    p.add_argument("--features", default=COMPETITION_FEATURES)
    p.add_argument("--budget-secs", type=positive, default=600)
    p.add_argument("--target-secs", type=positive, default=510)
    p.add_argument("--final-reserve-secs", type=positive, default=150)
    p.add_argument("--publish-reserve-secs", type=positive, default=5)
    p.add_argument("--target-cache", type=Path, help="opt-in persistent Cargo targets; default is isolated")
    p.add_argument("--saved-manifest", type=Path)
    p.add_argument("--saved-profile", type=Path,
                   help="default: merged.profdata beside --saved-manifest")
    p.add_argument("--runtime-profile", choices=[x for x in PROFILES if x != "baseline"],
                   default="threshold")
    p.add_argument("--setting", type=runtime_setting, action="append", default=[])
    p.add_argument("--bot", type=Path, default=ROOT / "target/release/tide-bot")
    p.add_argument("--terrain", type=Path, default=ENTRY / "terrain.txt")
    p.add_argument("--train-count", type=positive, default=500)
    p.add_argument("--train-secs", type=positive, default=30)
    p.add_argument("--train-seed", type=positive, default=42)
    p.add_argument("--train-limit-secs", type=positive, default=100)
    p.add_argument("--train-counters", choices=["0", "1"], default="1")
    p.add_argument("--min-periods", type=int, default=0)
    p.add_argument("--min-records", type=int, default=0)
    p.add_argument("--port", type=positive, default=7300)
    p.add_argument("--workers", type=positive)
    p.add_argument("--senders", type=int)
    p.add_argument("--bot-threads", type=positive)
    p.add_argument("--server-cpus")
    p.add_argument("--bot-cpus")
    for role in ("fan", "io", "send", "sim", "fish"):
        p.add_argument("--pin-" + role)
    p.add_argument("--out", type=Path, default=ENTRY / "results/budget-build" /
                   dt.datetime.now(dt.timezone.utc).strftime("%Y%m%dT%H%M%SZ"))
    a = p.parse_args()
    if not sys.platform.startswith("linux"):
        p.error("use Linux or WSL2")
    if not (a.publish_reserve_secs < a.target_secs <= a.budget_secs):
        p.error("publish reserve must be below target, target at most budget")
    if a.recipe != "plain" and a.final_reserve_secs + a.publish_reserve_secs >= a.target_secs:
        p.error("final link and publication reserves must leave time for earlier stages")
    if a.recipe == "saved-pgo" and not a.saved_manifest:
        p.error("saved-pgo requires --saved-manifest")
    if a.recipe != "saved-pgo" and (a.saved_manifest or a.saved_profile):
        p.error("saved profile inputs require --recipe saved-pgo")
    if (a.port > 65520 or (a.senders is not None and a.senders < 0)
            or a.train_seed >= 1 << 64 or min(a.min_periods, a.min_records) < 0
            or (a.min_records and a.train_counters != "1")):
        p.error("invalid port, senders, seed or evidence gate")

    started = time.monotonic()
    deadline = started + a.target_secs
    work_end = deadline - a.publish_reserve_secs
    training_end = work_end - a.final_reserve_secs
    out = a.out.resolve()
    out.mkdir(parents=True, exist_ok=False)
    manifest_path = out / "manifest.json"
    runtime = {**DEFAULT, **PROFILES[a.runtime_profile], **dict(a.setting)}
    context = training_context(a)
    manifest = {"args": vars(a), "runtime_settings": runtime, "training_context": context,
                "stages": [],
                "status": "incomplete", "selected": None,
                "note": "Time-capped local recipe; selection is not a benchmark verdict."}
    def save():
        manifest["elapsed_seconds"] = time.monotonic() - started
        manifest["within_target"] = manifest["elapsed_seconds"] <= a.target_secs
        manifest["within_budget"] = manifest["elapsed_seconds"] <= a.budget_secs
        atomic_json(manifest_path, manifest)

    def stage(name, cmd, env, end, *, capture=False, check=True, meta=None):
        item = {"name": name, "command": list(map(str, cmd)),
                "available_seconds": max(0., end - time.monotonic()),
                "status": "running", **(meta or {})}
        manifest["stages"].append(item)
        save()
        begin = time.monotonic()
        try:
            print("+ " + shlex.join(item["command"]), flush=True)
            code, output = run_until(cmd, ENTRY, env, end,
                                     log=None if capture else out / (name + ".log"),
                                     check=check)
            item.update(status="completed", exit=code)
            return code, output
        except (TimeoutError, subprocess.TimeoutExpired) as exc:
            item.update(status="timeout", error=str(exc))
            raise
        except (OSError, subprocess.CalledProcessError) as exc:
            item.update(status="failed", error=str(exc))
            raise
        finally:
            item["wall_seconds"] = time.monotonic() - begin
            save()

    env = os.environ.copy()
    for name in ("TIDE_PGO_TRAIN", "LLVM_PROFILE_FILE", "LD_PRELOAD"):
        env.pop(name, None)
    lock = None
    try:
        # Identity queries also consume the budget, not hidden setup time.
        def capture(cmd, e):
            return stage("identity-" + str(len(manifest["stages"])), cmd, e,
                         work_end, capture=True)[1].strip()
        version = capture(["rustc", "-vV"], env)
        host = next(line.split(": ", 1)[1] for line in version.splitlines()
                    if line.startswith("host: "))
        env, compiler = build_env(env, out / "targets/control", VARIANTS[a.variant], a.native_cpu)
        identity = build_identity(capture, env, compiler, a.features, version, host)
        manifest["profile_build_identity"] = identity
        manifest["compiler"] = compiler
        cache = a.target_cache.resolve() if a.target_cache else None
        if cache is not None:
            cache.mkdir(parents=True, exist_ok=True)
            lock = (cache / ".budget-build.lock").open("a")
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        flags = compiler["rustflags"]

        def build(name, build_flags, end, *, cache_id=None):
            target = out / "targets" / name
            if cache is not None and cache_id is not None and not identity["source_status"]:
                target = cache / identity_key({"identity": identity, "recipe": cache_id})
            binary = target / host / "release/tide-server"
            state = "warm-target" if binary.is_file() else (
                "existing-partial-target" if target.exists() else "new-target")
            e = env.copy()
            e["CARGO_TARGET_DIR"] = str(target)
            e["CARGO_ENCODED_RUSTFLAGS"] = "\x1f".join(build_flags)
            cmd = ["cargo", "build", "--release", "--locked", "--target", host, "-p", "tide-server"]
            if a.features:
                cmd += ["--features", a.features]
            stage("build-" + name, cmd, e, end,
                  meta={"target": str(target), "target_state": state, "flags": build_flags})
            if not binary.is_file() or not binary.stat().st_size:
                raise RuntimeError("successful Cargo stage did not produce a server")
            dest = out / name / "tide-server"
            publish(binary, dest)
            manifest.setdefault("builds", {})[name] = record_binary(dest)
            save()
            return dest

        def select(path, recipe):
            # The target deadline includes a small publication reserve.
            if time.monotonic() >= deadline:
                raise TimeoutError("no publication time remains")
            dest = out / "selected/tide-server"
            publish(path, dest)
            manifest["selected"] = {**record_binary(dest), "recipe": recipe,
                                    "source_binary": str(path)}
            save()

        control = build("control", flags, work_end, cache_id="plain")
        select(control, "plain")
        manifest["status"] = "control-ready"
        save()
        if a.recipe == "plain":
            manifest["status"] = "completed"
            return 0

        if time.monotonic() >= training_end:
            raise TimeoutError("remaining time reserved for candidate link/publication")
        sysroot = Path(stage("llvm-sysroot", ["rustc", "--print", "sysroot"],
                             env, training_end, capture=True)[1].strip())
        profdata = sysroot / "lib/rustlib" / host / "bin/llvm-profdata"
        if not profdata.is_file():
            raise RuntimeError("matching LLVM tools unavailable")
        manifest["llvm_profdata"] = stage("llvm-version", [profdata, "--version"], env,
                                          training_end, capture=True)[1].strip()

        if a.recipe == "saved-pgo":
            source = a.saved_manifest.resolve()
            merged = (a.saved_profile or source.parent / "merged.profdata").resolve()
            manifest["merged_profile"] = checked_profile(
                source, merged, identity, runtime, context, a.bot.resolve(), a.terrain.resolve())
            # Include the path in the warm-target key: profile-use is a
            # compiler argument, and Cargo may invalidate a different path.
            cache_id = {"profile": digest(merged), "path": str(merged)}
        else:
            bot = a.bot.resolve()
            terrain = a.terrain.resolve()
            if not bot.is_file() or not terrain.is_file():
                raise RuntimeError("bounded training requires existing bot and terrain")
            raw = out / "raw"
            raw.mkdir()
            instrumented = build("instrumented", flags + ["-C", f"profile-generate={raw}"],
                                 training_end)
            scene = dict(name="bounded", count=a.train_count, seconds=a.train_secs,
                         warmup="instant", weight=1, min_periods=a.min_periods,
                         min_records_per_viewer=a.min_records)
            trial = out / "training-run"
            cmd = [sys.executable, str(BENCH), "--bot", str(bot), "--terrain", str(terrain),
                   "--port", str(a.port), "--server", str(instrumented),
                   "--profile-dir", str(raw), "--profiles", a.runtime_profile,
                   "--count", str(a.train_count), "--secs", str(a.train_secs),
                   "--warmup", "instant", "--shutdown-timeout", "15",
                   "--seeds", str(a.train_seed), "--out", str(trial)]
            for field in ("workers", "senders", "bot_threads", "server_cpus", "bot_cpus",
                          "pin_fan", "pin_io", "pin_send", "pin_sim", "pin_fish"):
                value = getattr(a, field)
                if value is not None:
                    cmd += ["--" + field.replace("_", "-"), str(value)]
            cmd += [arg for k, v in a.setting for arg in ("--setting", f"{k}={v}")]
            cmd += ["--setting", f"TIDE_FANOUT_COUNTERS={a.train_counters}"]
            code, _ = stage("training", cmd, env,
                            min(training_end, time.monotonic() + a.train_limit_secs), check=False)
            item = evidence(trial / f"{a.train_seed}-{a.runtime_profile}", scene, code)
            profiles = sorted(raw.glob("*.profraw"))
            item.update(seed=a.train_seed, profiles=profile_records(profiles),
                        instrumented_sha256=digest(instrumented))
            if not profiles or any(not f.stat().st_size for f in profiles):
                item.update(accepted=False, profile_status="missing-or-empty")
            manifest["training"] = [item]
            manifest["bot_sha256"] = digest(bot)
            manifest["terrain_sha256"] = digest(terrain)
            save()
            if not item["accepted"]:
                raise RuntimeError("bounded training rejected: " + item["reason"])
            merged = out / "merged.profdata"
            stage("merge", [profdata, "merge", "-o", merged, *profiles], env, training_end)
            if not merged.is_file() or not merged.stat().st_size:
                raise RuntimeError("no merged profile")
            manifest["merged_profile"] = record_binary(merged)
            cache_id = None  # fresh profile and path; do not reuse old target
        stage("profile-show", [profdata, "show", merged], env, training_end)
        save()
        candidate = build("candidate", flags + ["-C", f"profile-use={merged}"],
                          work_end, cache_id=cache_id)
        if digest(merged) != manifest["merged_profile"]["sha256"]:
            raise RuntimeError("profile changed during candidate build")
        select(candidate, a.recipe)
        manifest["status"] = "completed"
        return 0
    except (OSError, ValueError, KeyError, TypeError, RuntimeError, TimeoutError, subprocess.SubprocessError) as exc:
        manifest["error"] = str(exc)
        manifest["status"] = "fallback-control" if manifest["selected"] else "incomplete"
        print(f"{manifest['status']}: {exc}", file=sys.stderr, flush=True)
        return 0 if manifest["selected"] else 1
    finally:
        if lock is not None:
            lock.close()
        save()
        print(f"Manifest: {manifest_path}; status: {manifest['status']}", flush=True)


if __name__ == "__main__":
    sys.exit(main())
