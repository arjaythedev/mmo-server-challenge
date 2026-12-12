"""Evidence for real-bot compiler training, independent of scored evaluation.

Read the existing runner's reports and sampled server logs. A completed
timing-only miss may train a binary; a semantic failure, missing workload,
generator void, or failed shutdown may not. Never rewrite referee results.
"""
import argparse
import json
from pathlib import Path
import re
import statistics

from bench import digest


def scene_arg(value):
    # NAME:COUNT:SECONDS:WARMUP:WEIGHT:MIN_PERIODS:MIN_RECORDS_PER_VIEWER
    parts = value.split(":")
    if len(parts) != 7 or not re.fullmatch(r"[a-zA-Z0-9_-]+", parts[0]):
        raise argparse.ArgumentTypeError(
            "scene is NAME:COUNT:SECONDS:instant|ramp:WEIGHT:MIN_PERIODS:MIN_RECORDS")
    try:
        count, seconds, weight, periods, records = map(int, (parts[1], parts[2], *parts[4:]))
    except ValueError as exc:
        raise argparse.ArgumentTypeError("scene counts must be integers") from exc
    if min(count, seconds, weight) < 1 or min(periods, records) < 0 or parts[3] not in ("instant", "ramp"):
        raise argparse.ArgumentTypeError("invalid scene count, duration, warmup, weight or minimum")
    return dict(name=parts[0], count=count, seconds=seconds, warmup=parts[3],
                weight=weight, min_periods=periods, min_records_per_viewer=records)


def scenes_for(args):
    if args.train_scene:
        scenes = args.train_scene
    elif args.mix == "hotspot":
        # These are requests to the ordinary upstream bot, not synthetic
        # claims about crowd density. The evidence gate checks actual work.
        scenes = [scene_arg(s) for s in (
            "sparse:500:60:instant:1:0:0",
            "dense:4000:130:instant:2:1:32",
            "redistribution:6000:190:ramp:2:2:32",
        )]
    else:
        scenes = [scene_arg(f"smoke:{args.train_count}:{args.train_secs}:instant:1:0:0")]
    if len({s["name"] for s in scenes}) != len(scenes):
        raise ValueError("training scene names must be unique")
    return scenes


def samples(log, name):
    for match in re.finditer(r"\b" + re.escape(name) + r" ([^\r\n]+)", log):
        yield {key: int(value) for key, value in re.findall(r"(\w+)=(\d+)", match.group(1))}


def evidence(case, scene, runner_exit):
    case = Path(case)
    record = {"case": str(case), "runner_exit": runner_exit, "scene": scene,
              "accepted": False}

    def finish(status, reason):
        record.update(training_status=status, reason=reason,
                      accepted=status in ("pass", "timing-miss", "odds-inconclusive",
                                          "timing-miss-odds-inconclusive"))
        return record

    try:
        summary = json.loads((case / "summary.json").read_text())
        record["summary"] = summary
        record["config_sha256"] = digest(case / "config.json")
    except (OSError, ValueError) as exc:
        return finish("incomplete", f"missing or malformed summary/config: {exc}")
    if summary.get("server_exit") != 0:
        return finish("server-failure", "server did not exit normally")
    if summary.get("status") in ("startup-failed", "timeout", "profile-missing",
                                 "profile-shutdown-failed", "bad-report", "no-report"):
        return finish("incomplete", summary["status"])
    try:
        report = json.loads((case / "referee.json").read_text())
        step, = report["steps"]
        counters = step["counters"]
        log = (case / "server.log").read_text(errors="replace")
        bot_log = (case / "bot.log").read_text(errors="replace")
    except (OSError, ValueError, KeyError, TypeError) as exc:
        return finish("incomplete", f"missing or malformed hold evidence: {exc}")
    record.update(referee_sha256=digest(case / "referee.json"),
                  server_log_sha256=digest(case / "server.log"),
                  bot_log_sha256=digest(case / "bot.log"),
                  referee_valid=report.get("valid"), referee_score=report.get("score"),
                  odds_conclusive=report.get("odds_conclusive"), counters=counters)
    if report.get("void") or step.get("verdict") == "void" or summary.get("bot_exit") == 3:
        return finish("generator-void", "load generator overloaded")
    if report.get("odds_pass") is not True:
        return finish("semantic-failure", "USE odds failed or are unavailable")
    if summary.get("bot_exit") not in (0, 2) or runner_exit not in (0, 1):
        return finish("incomplete", "unexpected process exit")
    if report.get("mode") != "hold" or step.get("players") != scene["count"]:
        return finish("incomplete", "wrong workload or population")
    # The referee judges coverage over wall time. Reject incomplete holds,
    # instead of training on an almost empty world that happened to exit.
    if counters.get("tick_slots", 0) < .85 * scene["count"] * scene["seconds"] * 20:
        return finish("incomplete", "insufficient tick coverage")
    if not counters.get("ticks") or counters.get("proto_violations"):
        return finish("semantic-failure", "no delivered ticks or protocol violations")
    failures = step.get("failures", [])
    if not isinstance(failures, list) or not all(isinstance(f, str) for f in failures):
        return finish("incomplete", "malformed failure list")
    timing = ("tick p95 ", "tick p99 ", "input latency p95 ", "input latency p99 ")
    non_timing = [f for f in failures if not f.startswith(timing)]
    record["timing_failures"] = [f for f in failures if f.startswith(timing)]
    record["other_failures"] = non_timing
    if non_timing:
        return finish("non-timing-failure", "; ".join(non_timing))
    # The hold controller can add chase failure AFTER the JSON step has
    # been formed. Read the counters rather than trusting that step alone.
    chase_n = counters.get("chase_n", 0)
    chase_near = counters.get("chase_near", 0)
    periods = re.findall(r"hotspot period: (\d+) of (\d+) chasers inside the radius .*?, (\d+) within 1\.5 radii", bot_log)
    record["hotspot_periods"] = [dict(inside=int(i), chasers=int(n), near=int(near))
                                 for i, n, near in periods]
    record["chase_near_ratio"] = chase_near / chase_n if chase_n else None
    if chase_n and chase_near * 2 < chase_n:
        return finish("incomplete", "chasing crowd did not form")
    if len(periods) < scene["min_periods"] or (scene["min_periods"] and not chase_n):
        return finish("incomplete", "requested hotspot periods not observed")

    fan = list(samples(log, "fanout_sample"))
    fan = [s for s in fan if s.get("viewers", 0) > 0]
    pack = list(samples(log, "udp_pack_sample"))
    plan = list(samples(log, "udp_plan_sample"))
    send = list(samples(log, "udp_send_sample"))
    ring = list(samples(log, "udp_ring_sample"))
    ratios = [s.get("state_records", 0) / s["viewers"] for s in fan]
    sums = lambda rows, keys: {k: sum(s.get(k, 0) for s in rows) for k in keys}
    record["sampled_work"] = {
        "fanout_samples": len(fan),
        "max_records_per_sampled_viewer": max(ratios, default=None),
        "median_records_per_sampled_viewer": statistics.median(ratios) if ratios else None,
        "fanout": sums(fan, ("viewers", "candidates", "state_records", "near_records",
                              "far_only_records", "runs", "tile_direct_exact_lanes",
                              "partial_hit_lanes", "partial_miss_lanes")),
        "plan_samples": len(plan),
        "plan": sums(plan, ("resident_blocks", "inspected_blocks")),
        "pack_samples": len(pack),
        "pack": sums(pack, ("datagrams", "contiguous_bytes_written")),
        "send_samples": len(send),
        "send": sums(send, ("descriptors", "service_batches", "service_drops")),
        "sender_max_queue_wait_us": max((s.get("dispatch_to_service_us", 0) for s in send), default=None),
        "ring_samples": len(ring),
        "sender_queue_high_water_batches": max((s.get("observed_queue_high_water_batches", 0)
                                                for s in ring), default=None),
        "note": "Sampled cohorts across the full run; sums are not total server counts.",
    }
    if scene["min_records_per_viewer"]:
        if (max(ratios, default=0) < scene["min_records_per_viewer"]
                or not any(s.get("state_records", 0) for s in fan) or not pack or not send):
            return finish("incomplete", "dense STATE/sender work not observed in diagnostic samples")
    if report.get("valid") is True:
        if report.get("score") != scene["count"] and not failures:
            return finish("non-timing-failure", "unexplained referee score miss")
    elif report.get("odds_conclusive") is not False:
        return finish("non-timing-failure", "invalid referee result")
    inconclusive = report.get("odds_conclusive") is False
    status = ("timing-miss-odds-inconclusive" if inconclusive else "timing-miss") if failures else (
        "odds-inconclusive" if inconclusive else "pass")
    return finish(status, "completed workload; not a capacity verdict")


def profile_records(paths):
    return [{"path": str(p), "bytes": p.stat().st_size, "sha256": digest(p)} for p in paths]
