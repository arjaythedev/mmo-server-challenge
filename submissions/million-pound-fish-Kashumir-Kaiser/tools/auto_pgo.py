#!/usr/bin/env python3
"""Self-contained deadline-budgeted LLVM PGO release builder.

Runs only during build.sh or explicit owner invocation. The instrumented
server is isolated on loopback, and only a completed uninstrumented control
or a completed profile-use executable can be installed for normal play.
"""
import argparse
import datetime as dt
import fcntl
import json
import math
import os
from pathlib import Path
import re
import resource
import shlex
import shutil
import socket
import subprocess
import sys
import time

from bench import (DEFAULT, PROFILES, THRESHOLD_WORKERS, THRESHOLD_SENDERS,
                   digest, runtime_setting)
from build_matrix import atomic_json, build_env
from budget_build import publish, record_binary
from profile_training import evidence, profile_records
from research_host import build_identity, identity_key, run_until

ENTRY = Path(__file__).resolve().parents[1]
TARGET = ENTRY / "target"
BENCH = ENTRY / "tools/bench.py"
FEATURES = ("compact-accounts,udp-mailbox-isolated,udp-queue-soa,udp-lazy-reorder,"
            "udp-native-address,udp-class-bitmap,udp-compact-out")
ERRORS = (OSError, ValueError, KeyError, TypeError, RuntimeError,
          TimeoutError, subprocess.SubprocessError)
# The ordinary training client takes up to ~20 s to connect, waits 10 s
# after joining, then measures its hold. Keep a separate shutdown allowance.
JOIN_AND_SHUTDOWN = 50
MERGE_RESERVE = 10
MIN_HOLD = 15
DENSE_MIN_HOLD = 90  # includes a relocation and the next 30 s approach
DENSE_MERGE_RESERVE = 8


def moving_scene(count, seconds, minimum, available):
    """An optional whole scene, never charged against final compilation."""
    hold = min(seconds, int(available) - JOIN_AND_SHUTDOWN - MERGE_RESERVE - DENSE_MERGE_RESERVE)
    if count <= 5000 or hold < DENSE_MIN_HOLD:
        return None
    return dict(name="moving-crowd", count=count, seconds=hold,
                warmup="instant", weight=1, min_periods=1,
                min_records_per_viewer=max(64, minimum), moving=True)


def training_limit(soft, hard, count, dense_count):
    """Cover both scenes without lowering an inherited limit."""
    if soft == resource.RLIM_INFINITY:
        return soft
    requested = max(soft, max(count, dense_count) + 512)
    return requested if hard == resource.RLIM_INFINITY else min(hard, requested)


def retry_population(count, reason):
    # Reducing clients cannot shorten the route from town to a distant ground.
    # Advance the training seed at full population when the crowd did not form.
    return max(1, count * 2 // 3) if "coverage" in reason else count


def default_bot_threads():
    # The official load generator has a separate host. For this local
    # training run, avoid starving one or two overloaded shards.
    return max(1, min(4, len(os.sched_getaffinity(0)) // 2))


def int_env(name, fallback):
    return int(os.environ.get(name, str(fallback)))


def free_port_block():
    # Find a free, unprivileged contiguous 16-port block on localhost.
    # The runner also preflights immediately before it starts the server.
    for start in range(18300, 22300, 16):
        sockets = []
        try:
            for port in range(start, start + 16):
                sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
                sockets.append(sock)
                sock.bind(("127.0.0.1", port))
            return start
        except OSError:
            pass
        finally:
            for sock in sockets:
                sock.close()
    raise RuntimeError("no free local training port block")


def effective_runtime(profile, overrides):
    # Match the scoring runtime settings, including the run.sh safety
    # downgrades on smaller machines, unless an owner explicitly overrides.
    settings = {**DEFAULT, **PROFILES[profile]}
    workers = min(THRESHOLD_WORKERS, max(1, len(os.sched_getaffinity(0))))
    senders = THRESHOLD_SENDERS
    if len(os.sched_getaffinity(0)) < 8 or not Path(
            "/sys/devices/system/cpu/cpu0/topology/thread_siblings_list").is_file():
        settings["TIDE_PIN_LAYOUT"] = "off"
    cpuinfo = Path("/proc/cpuinfo").read_text(errors="replace")
    if not re.search(r"\bbmi2\b", cpuinfo):
        settings["TIDE_MEMBERSHIP"] = "mask"
    settings.update(overrides)
    return settings, workers, senders


def saved_profile(manifest_path, identity, runtime, context):
    old = json.loads(manifest_path.read_text())
    if identity["source_status"] or old.get("profile_build_identity", {}).get("source_status"):
        raise ValueError("profile reuse requires a clean source checkout")
    if old.get("profile_build_identity") != identity:
        raise ValueError("saved profile source/toolchain/CPU/flags/features mismatch")
    if old.get("runtime_settings") != runtime or old.get("training_context") != context:
        raise ValueError("saved profile runtime/workload context mismatch")
    if not old.get("training") or not all(row.get("accepted") is True for row in old["training"]):
        raise ValueError("saved profile lacks accepted training evidence")
    info = old["merged_profile"]
    profile = (manifest_path.parent / info["filename"]).resolve()
    if profile.parent != manifest_path.parent.resolve():
        raise ValueError("saved profile must be alongside its manifest")
    if (not profile.is_file() or not profile.stat().st_size or
            digest(profile) != info["sha256"]):
        raise ValueError("saved profile missing, empty or corrupted")
    return profile, old["training"]


def main():
    started = time.monotonic()
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--mode", choices=["auto", "off", "required"],
                   default=os.environ.get("TIDE_BUILD_PGO", "auto"))
    p.add_argument("--budget-secs", type=int, default=int_env("TIDE_PGO_BUDGET_SECS", 600))
    p.add_argument("--target-secs", type=int, default=int_env("TIDE_PGO_TARGET_SECS", 510))
    p.add_argument("--final-reserve-secs", type=int, default=int_env("TIDE_PGO_FINAL_RESERVE", 110))
    p.add_argument("--lto", choices=["thin", "fat", "off"],
                   default=os.environ.get("TIDE_PGO_LTO", "thin"))
    p.add_argument("--codegen-units", type=int, default=int_env("TIDE_PGO_CGU", 8))
    p.add_argument("--scope", choices=["server", "all"],
                   default=os.environ.get("TIDE_PGO_SCOPE", "server"),
                   help="server: shared dependency cache; all: standard whole-target instrumentation")
    p.add_argument("--features", default=os.environ.get("TIDE_PGO_FEATURES", FEATURES))
    p.add_argument("--profile", choices=[x for x in PROFILES if x.startswith("threshold")],
                   default=os.environ.get("TIDE_PGO_PROFILE", "threshold"))
    p.add_argument("--setting", type=runtime_setting, action="append", default=[])
    p.add_argument("--count", type=int, default=int_env("TIDE_PGO_TRAIN_COUNT", 1200))
    p.add_argument("--secs", type=int, default=int_env("TIDE_PGO_TRAIN_SECS", 65))
    p.add_argument("--dense-count", type=int, default=int_env("TIDE_PGO_DENSE_COUNT", 5600),
                   help="optional second population above 5000, or 0 to disable")
    p.add_argument("--dense-secs", type=int, default=int_env("TIDE_PGO_DENSE_SECS", 95))
    p.add_argument("--min-records", type=int, default=int_env("TIDE_PGO_MIN_RECORDS", 16))
    # Build-only route. The first three attempts start east of the map
    # midpoint, within reach of the new town, then exercise a full jump.
    p.add_argument("--seed", type=int, default=int_env("TIDE_PGO_TRAIN_SEED", 1011))
    p.add_argument("--bot-threads", type=int,
                   default=int_env("TIDE_PGO_BOT_THREADS", default_bot_threads()))
    p.add_argument("--attempts", type=int, default=int_env("TIDE_PGO_ATTEMPTS", 3))
    p.add_argument("--fresh", action="store_true", default=os.environ.get("TIDE_PGO_FRESH") == "1")
    p.add_argument("--saved-manifest", type=Path,
                   default=os.environ.get("TIDE_PGO_SAVED_MANIFEST"))
    p.add_argument("--output", type=Path, default=TARGET / "release/tide-server")
    a = p.parse_args()
    if not sys.platform.startswith("linux"):
        p.error("automatic PGO builder requires Linux/WSL")
    if (not 60 <= a.target_secs <= a.budget_secs or a.final_reserve_secs < 30
            or a.final_reserve_secs + 10 >= a.target_secs
            or not 1 <= a.codegen_units <= 256 or not 1 <= a.count <= 10000
            or (a.dense_count != 0 and not 5000 < a.dense_count <= 10000)
            or a.dense_secs < DENSE_MIN_HOLD
            or a.secs < MIN_HOLD or a.min_records < 0 or not 0 < a.seed < 2**64
            or a.bot_threads < 1 or not 1 <= a.attempts <= 5):
        p.error("invalid build deadline, reserve, compiler or training settings")
    if a.fresh and a.saved_manifest:
        p.error("--fresh and --saved-manifest are mutually exclusive")

    deadline = started + a.target_secs
    work_end = deadline - 8  # publication, manifest, terrain copy and cleanup
    root = TARGET / "auto-pgo"
    root.mkdir(parents=True, exist_ok=True)
    run = root / "runs" / (dt.datetime.now(dt.timezone.utc).strftime("%Y%m%dT%H%M%S.%fZ"))
    run.mkdir(parents=True, exist_ok=False)
    report = {"schema": 1, "args": vars(a), "status": "incomplete",
              "stages": [], "builds": {}, "training": [], "selected": None,
              "note": "Build-time training only; no scored result or measured speedup."}
    manifest = run / "manifest.json"
    owns_lock = False

    def save():
        report["elapsed_seconds"] = time.monotonic() - started
        report["within_target"] = report["elapsed_seconds"] <= a.target_secs
        report["within_budget"] = report["elapsed_seconds"] <= a.budget_secs
        atomic_json(manifest, report)
        # The last report is a pointer, not an executable or a score.
        if owns_lock:
            atomic_json(root / "latest.json", {"manifest": str(manifest),
                        "status": report["status"], "selected": report["selected"]})

    def stage(name, cmd, env, end, *, capture=False, check=True):
        item = {"name": name, "command": list(map(str, cmd)),
                "available_seconds": max(0, end - time.monotonic()), "status": "running"}
        report["stages"].append(item)
        save()
        begin = time.monotonic()
        try:
            print("+ " + shlex.join(item["command"]), flush=True)
            code, output = run_until(cmd, ENTRY, env, end,
                                     log=None if capture else run / (name + ".log"),
                                     check=check)
            item.update(status="completed", exit=code)
            if capture:
                (run / (name + ".log")).write_text(output)
            return code, output
        except ERRORS as exc:
            item.update(status="failed", error=str(exc))
            raise
        finally:
            item["wall_seconds"] = time.monotonic() - begin
            save()

    base = os.environ.copy()
    for key in list(base):
        if key.startswith("TIDE_") or key in ("LLVM_PROFILE_FILE", "LD_PRELOAD"):
            base.pop(key)
    lock = None
    try:
        lock = (root / "build.lock").open("a")
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        owns_lock = True
        env, compiler = build_env(base, root / "targets/control",
                                  ("native", a.lto, a.codegen_units, 3), None)
        # Release symbol/debug data is not needed for LLVM instrumentation
        # PGO. BOLT's relocatable debug build is a separate offline tool.
        env["CARGO_PROFILE_RELEASE_DEBUG"] = "0"
        env["CARGO_PROFILE_RELEASE_INCREMENTAL"] = "false"
        version = stage("rustc", ["rustc", "-vV"], env, work_end, capture=True)[1]
        host = next(line.split(": ", 1)[1] for line in version.splitlines()
                    if line.startswith("host: "))
        compiler.update(debug=0, incremental=False, scope=a.scope)
        flags = compiler["rustflags"]
        report.update(compiler=compiler, rustc=version.strip(), host=host, features=a.features)

        def compile_server(name, end, extra=()):
            # With server-only instrumentation, cargo rustc passes PGO
            # arguments to the final server crate. Reuse unchanged compiled
            # dependencies, but copy each resulting ELF immediately.
            # Full-target mode instead uses separate directories and
            # encoded flags for all target crates, per rustc's PGO guide.
            target = root / "targets" / ("shared" if a.scope == "server" else name)
            e = env.copy()
            e["CARGO_TARGET_DIR"] = str(target)
            e["CARGO_ENCODED_RUSTFLAGS"] = "\x1f".join(flags)
            cmd = ["cargo", "rustc" if a.scope == "server" else "build",
                   "--release", "--locked", "--target", host,
                   "-p", "tide-server", "--bin", "tide-server"]
            if a.features:
                cmd += ["--features", a.features]
            if a.scope == "server":
                if extra:
                    cmd += ["--", *extra]
            else:
                e["CARGO_ENCODED_RUSTFLAGS"] = "\x1f".join([*flags, *extra])
            stage("compile-" + name, cmd, e, end)
            source = target / host / "release/tide-server"
            if not source.is_file() or not source.stat().st_size:
                raise RuntimeError("Cargo did not produce a server binary")
            dest = run / name / "tide-server"
            publish(source, dest)
            report["builds"][name] = record_binary(dest)
            save()
            return dest

        def install(path, recipe):
            if time.monotonic() >= deadline:
                raise TimeoutError("publication deadline exceeded")
            publish(path, a.output.resolve())
            report["selected"] = {**record_binary(a.output.resolve()),
                                  "recipe": recipe, "source": str(path)}
            save()

        # Complete the control first, even when optional tools are missing.
        # A stale previous executable never counts as this build's fallback.
        begin = time.monotonic()
        control = compile_server("control", work_end)
        control_seconds = time.monotonic() - begin
        shutil.copyfile(ENTRY / "terrain.txt", ENTRY / "web/terrain.txt")
        install(control, "native-control")
        report["status"] = "control-ready"
        report["control_wall_seconds"] = control_seconds
        save()
        if a.mode == "off":
            report["status"] = "completed-control"
            return 0

        # A cold control is a planning estimate, not a guarantee. Server
        # scope avoids dependency rebuilds; whole-target mode does not.
        # Always reserve at least the configured minimum, then refine using
        # actual instrumentation build time before committing to a scene.
        factor = 1.20 if a.scope == "all" else .85
        final_reserve = max(a.final_reserve_secs, math.ceil(control_seconds * factor) + 10)
        train_end = work_end - final_reserve
        report["final_reserve_seconds"] = final_reserve
        if time.monotonic() >= train_end:
            raise TimeoutError("control consumed available training budget")

        def capture(cmd, e):
            return stage("identity-" + str(len(report["stages"])), cmd, e,
                         train_end, capture=True)[1].strip()

        sysroot = Path(capture(["rustc", "--print", "sysroot"], env))
        profdata = sysroot / "lib/rustlib" / host / "bin/llvm-profdata"
        if not profdata.is_file() or not os.access(profdata, os.X_OK):
            raise RuntimeError("matching llvm-profdata missing; install llvm-tools-preview")
        llvm_version = capture([profdata, "--version"], env)
        report["llvm_profdata"] = llvm_version
        identity = build_identity(capture, env, compiler, a.features, version.strip(), host)
        identity["llvm_profdata"] = llvm_version
        runtime, workers, senders = effective_runtime(a.profile, dict(a.setting))
        context = {"workers": workers, "senders": senders, "bot_threads": a.bot_threads,
                   "count": a.count, "requested_secs": a.secs, "seed": a.seed,
                   "min_records": a.min_records, "attempts": a.attempts,
                   "dense_count": a.dense_count, "dense_secs": a.dense_secs,
                   "policy": "moving-crowd-v4",
                   "terrain_sha256": digest(ENTRY / "terrain.txt"),
                   "allowed_cpus": sorted(os.sched_getaffinity(0))}
        report.update(profile_build_identity=identity, runtime_settings=runtime,
                      training_context=context)
        key = identity_key({"identity": identity, "runtime": runtime, "context": context})
        cache = root / "profiles" / key
        cached_manifest = cache / "profile.json"
        merged = None
        if not a.fresh and (a.saved_manifest or cached_manifest.is_file()):
            requested = a.saved_manifest.resolve() if a.saved_manifest else cached_manifest
            try:
                merged, training = saved_profile(requested, identity, runtime, context)
                report.update(training=training, saved_manifest=str(requested), cache_hit=True,
                              training_quality=training[0].get("workload_quality", "unknown"))
            except ERRORS as exc:
                if a.saved_manifest:
                    raise
                report["cache_rejected"] = str(exc)
                print("Cached profile rejected; collecting fresh evidence", flush=True)

        if merged is None:
            report["cache_hit"] = False
            if train_end - time.monotonic() < JOIN_AND_SHUTDOWN + MIN_HOLD + MERGE_RESERVE:
                raise TimeoutError("not enough time for a completed training scene")
            # One socket per client. The default Ubuntu soft limit may
            # be 1024 even when the hard limit allows many more.
            soft, hard = resource.getrlimit(resource.RLIMIT_NOFILE)
            wanted = training_limit(soft, hard, a.count, a.dense_count)
            if wanted != resource.RLIM_INFINITY and wanted < a.count + 64:
                raise RuntimeError("file descriptor hard limit too low for training population")
            resource.setrlimit(resource.RLIMIT_NOFILE, (wanted, hard))
            report["training_fd_limit"] = wanted
            # Build a local, ordinary UDP client from the pinned source
            # inside the entry. No dependency on the root competition bot.
            client_target = root / "targets" / ("shared" if a.scope == "server" else "control")
            e = env.copy()
            e["CARGO_TARGET_DIR"] = str(client_target)
            stage("compile-client", ["cargo", "build", "--release", "--locked",
                                     "--target", host, "-p", "tide-pgo-client"],
                  e, train_end - JOIN_AND_SHUTDOWN - MIN_HOLD - MERGE_RESERVE)
            client = client_target / host / "release/tide-pgo-client"
            if not client.is_file():
                raise RuntimeError("self-contained training client missing")
            raw = run / "raw"
            raw.mkdir()
            instrument_started = time.monotonic()
            instrumented = compile_server("instrumented",
                                          train_end - JOIN_AND_SHUTDOWN - MIN_HOLD - MERGE_RESERVE,
                                          ("-C", f"profile-generate={raw}"))
            instrument_seconds = time.monotonic() - instrument_started
            final_reserve = max(a.final_reserve_secs, math.ceil(instrument_seconds * 1.15) + 10)
            if a.scope == "all":
                final_reserve = max(final_reserve, math.ceil(control_seconds * 1.20) + 10)
            train_end = work_end - final_reserve
            report["final_reserve_seconds"] = final_reserve
            # Retry actual completed scenes, not truncated or void runs.
            # Keep the best valid profile when a more ambitious follow-up
            # cannot finish. Reserve time for merging before any retry.
            config = run / "training-config.json"
            atomic_json(config, {"settings": runtime, "workers": workers, "senders": senders})
            report.update(training_client_sha256=digest(client), training_attempts=[])
            count, threads = a.count, a.bot_threads
            chosen = extra = None
            moving = False
            for attempt in range(1, a.attempts + 1):
                seconds = min(a.secs, int(train_end - time.monotonic())
                              - JOIN_AND_SHUTDOWN - MERGE_RESERVE)
                if seconds < MIN_HOLD:
                    break
                if moving:
                    if wanted != resource.RLIM_INFINITY and wanted < a.dense_count + 64:
                        report["moving_scene"] = "insufficient client file descriptors"
                        break
                    scene = moving_scene(a.dense_count, a.dense_secs, a.min_records,
                                         train_end - time.monotonic())
                    if scene is None:
                        report["moving_scene"] = "disabled or insufficient budget"
                        break
                    count, seconds = scene["count"], scene["seconds"]
                else:
                    scene = dict(name=f"auto-pgo-{attempt}", count=count, seconds=seconds,
                                 warmup="instant", weight=1, min_periods=0,
                                 min_records_per_viewer=a.min_records)
                attempt_raw = raw / f"attempt-{attempt}"
                attempt_raw.mkdir()
                trial = run / f"training-{attempt}"
                # Separate seeds from one another and from the evaluation
                # seeds supplied to the owner-run A/B commands.
                seed = (a.seed + (attempt - 1) * 1009) % (2**64) or 1
                print(f"Training attempt {attempt}: {count} clients, {threads} shards, "
                      f"{seconds}s hold, seed={seed}", flush=True)
                try:
                    code, _ = stage(f"training-{attempt}", [
                        sys.executable, str(BENCH), "--bot", str(client),
                        "--server", str(instrumented), "--terrain", str(ENTRY / "terrain.txt"),
                        "--config", str(config), "--profiles", "default",
                        "--port", str(free_port_block()),
                        "--workers", str(workers), "--senders", str(senders),
                        "--bot-threads", str(threads), "--warmup", "instant",
                        "--count", str(count), "--secs", str(seconds), "--seeds", str(seed),
                        "--setting", "TIDE_FANOUT_COUNTERS=1", "--profile-dir", str(attempt_raw),
                        "--shutdown-timeout", "12", "--out", str(trial)],
                        env, train_end - MERGE_RESERVE - (DENSE_MERGE_RESERVE if moving else 0),
                        check=False)
                    item = evidence(trial / f"{seed}-default", scene, code, permit_light=not moving)
                except (TimeoutError, subprocess.TimeoutExpired) as exc:
                    item = dict(scene=scene, accepted=False, training_status="timeout",
                                reason=str(exc))
                profiles = sorted(attempt_raw.glob("*.profraw"))
                item.update(seed=seed, bot_threads=threads, profiles=profile_records(profiles),
                            instrumented_sha256=digest(instrumented))
                if item["accepted"] and (not profiles or any(not f.stat().st_size for f in profiles)):
                    item.update(accepted=False, reason="missing or empty raw execution profiles",
                                training_status="incomplete")
                report["training_attempts"].append(item)
                save()
                print(f"Training {attempt}: {item['training_status']}: {item['reason']}",
                      flush=True)
                if moving:
                    if item["accepted"]:
                        extra = (item, profiles)
                    elif item["training_status"] in ("semantic-failure", "non-timing-failure",
                                                      "server-failure"):
                        raise RuntimeError("training correctness rejected: " + item["reason"])
                    # A void, incomplete or timed-out extra workload contributes
                    # no counters. Keep the previously accepted baseline.
                    report["moving_scene"] = item["training_status"]
                    break
                if item["accepted"]:
                    # Rank only actual evidence, never the requested population.
                    quality = item.get("workload_quality")
                    peak = item.get("sampled_work", {}).get("max_records_per_sampled_viewer") or 0
                    rank = (quality == "dense", peak, count, seconds)
                    if chosen is None or rank > chosen[0]:
                        chosen = (rank, item, profiles)
                    if a.dense_count > count and attempt < a.attempts:
                        moving = True
                        continue
                    if quality == "dense" or a.min_records == 0:
                        break
                elif item["training_status"] == "generator-void":
                    # Reduce offered load as well as distributing the work
                    # across available shards. Never merge a void profile.
                    count = max(1, count * 2 // 3)
                    threads = min(max(threads, default_bot_threads()),
                                  len(os.sched_getaffinity(0)))
                    if len(os.sched_getaffinity(0)) > threads:
                        threads += 1
                elif item["training_status"] in ("semantic-failure", "non-timing-failure",
                                                 "server-failure"):
                    # Do not publish PGO after a real correctness failure.
                    raise RuntimeError("training correctness rejected: " + item["reason"])
                elif item["training_status"] == "timeout":
                    break
                elif item["training_status"] == "incomplete":
                    count = retry_population(count, item["reason"])
                else:
                    break
            if chosen is None:
                last = report["training_attempts"][-1]["reason"] if report["training_attempts"] else "no time for a complete scene"
                raise RuntimeError("no accepted training profile: " + last)
            _, item, profiles = chosen
            report["training"] = [item]
            report["training_quality"] = item["workload_quality"]
            report["training_scene"] = item["scene"]
            save()
            print(f"Selected {item['workload_quality']} training profile from seed {item['seed']}",
                  flush=True)
            merged = run / "merged.profdata"
            stage("merge", [profdata, "merge", "-o", merged, *profiles], env, train_end)
            if not merged.is_file() or not merged.stat().st_size:
                raise RuntimeError("merged LLVM profile empty")
            if extra and train_end - time.monotonic() >= DENSE_MERGE_RESERVE:
                # Keep the baseline file intact until LLVM has accepted the
                # combined profile. An optional merge cannot consume the
                # final validation or compiler reserve.
                dense, more = extra
                combined = run / "with-movement.profdata"
                optional_end = train_end - 4
                try:
                    stage("merge-moving", [profdata, "merge", "--failure-mode=any", "-o",
                                           combined, merged, *more], env, optional_end)
                    _, summary = stage("show-moving", [profdata, "show", combined],
                                       env, optional_end, capture=True)
                    if not (re.search(r"Total functions:\s*[1-9]\d*", summary)
                            and re.search(r"Maximum function count:\s*[1-9]\d*", summary)):
                        raise ValueError("empty combined profile")
                except ERRORS as exc:
                    report["moving_merge_rejected"] = str(exc)
                else:
                    merged = combined
                    report["training"].append(dense)
                    report["training_quality"] = "mixed"
                    print("Merged moving-crowd profile with accepted baseline", flush=True)

        _, show = stage("profile-show", [profdata, "show", merged], env, train_end,
                        capture=True)
        if not re.search(r"Total functions:\s*[1-9]\d*", show):
            raise RuntimeError("LLVM profile lacks a nonempty function summary")
        if not re.search(r"Maximum function count:\s*[1-9]\d*", show):
            raise RuntimeError("LLVM profile lacks executed function counts")
        # A clean, compatible, verified profile can be reused on the same
        # target host. Content-addressed paths invalidate changed profile
        # arguments. A partial or malformed profile is never cached.
        if not report["cache_hit"] and not identity["source_status"]:
            cache.mkdir(parents=True, exist_ok=True)
            filename = digest(merged) + ".profdata"
            stored = cache / filename
            publish(merged, stored)
            atomic_json(cached_manifest, {
                "profile_build_identity": identity, "runtime_settings": runtime,
                "training_context": context, "training": report["training"],
                "merged_profile": {"filename": filename, "sha256": digest(stored)},
            })
            merged = stored
            report["saved_manifest"] = str(cached_manifest)
        report["merged_profile"] = record_binary(merged)
        save()
        profile_hash = digest(merged)
        candidate = compile_server("optimized", work_end,
                                   ("-C", f"profile-use={merged}"))
        if digest(merged) != profile_hash:
            raise RuntimeError("merged profile changed during optimization")
        build_log = (run / "compile-optimized.log").read_text(errors="replace")
        if re.search(r"profile.{0,150}(?:hash mismatch|out of date|malformed|unsupported)",
                     build_log, flags=re.IGNORECASE):
            raise RuntimeError("LLVM reported incompatible execution profile")
        install(candidate, "llvm-pgo")
        report["status"] = "completed-pgo"
        return 0
    except ERRORS as exc:
        report["error"] = str(exc)
        report["status"] = "fallback-control" if report["selected"] else "incomplete"
        print(f"{report['status']}: {exc}", file=sys.stderr, flush=True)
        return 0 if report["selected"] and a.mode != "required" else 1
    finally:
        try:
            save()
        finally:
            if lock is not None:
                lock.close()
        print(f"PGO BUILD {report['status']} {report['elapsed_seconds']:.1f}s; {manifest}",
              flush=True)


if __name__ == "__main__":
    sys.exit(main())
