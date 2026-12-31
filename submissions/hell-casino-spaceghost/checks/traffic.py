"""Cross-check the replay archive, queue model, live holds and optional visibility census."""
import csv
import gzip
import hashlib
import json
from pathlib import Path
import struct
import subprocess
import sys
import tempfile

scaling = Path(__file__).resolve().parents[1] / "research/scaling"
sys.path.insert(0, str(scaling))
import cost  # noqa: E402
import traffic  # noqa: E402
import quays  # noqa: E402


def check_archive():
    # At 40 Gbit/s exactly 250 MB fit in one tick.
    assert list(traffic.queue([500_000_000, 125_000_000, 1], 40)) == [50, 25, 0]
    with gzip.open(scaling / "load.json.gz", "rt") as source:
        runs = json.load(source)
    assert len(runs) == 4 * len(traffic.ROUTES)
    for _, seed in traffic.ROUTES:
        for mode, start in [("fixed", 2400), ("gradual", 32720)]:
            for build in ("before", "after"):
                run = runs[f"{seed}-{mode}-{build}"]
                assert run["first"] == start
                data = traffic.ipv4(run)
                peak = max(sum(data[i:i+20]) for i in range(len(data) - 19))
                assert max(v for _, v in traffic.series(data)) == peak * 8e-9
                assert traffic.timing(run)[-1] == sum(t[0] > 50_000_000 for t in run["nanoseconds"])
    with tempfile.TemporaryDirectory() as tmp:
        plot = Path(tmp) / "load.svg"
        subprocess.run([sys.executable, "-B", scaling / "traffic.py",
                        "--archive", scaling / "load.json.gz", plot],
                       check=True, stdout=subprocess.DEVNULL)
        assert plot.read_bytes() == (scaling / "load.svg").read_bytes()
    print("All 16 traces reproduced the committed traffic chart.")


def check_pacing(run):
    report = run["report"]
    data = traffic.ipv4(run)
    assert round(max(v for _, v in traffic.series(data)), 3) == report["peak_ipv4_gbps"]
    assert round(sum(data)*8e-9/300, 3) == report["mean_ipv4_gbps"]
    cpu, p95, p99, slow = traffic.timing(run)
    assert round(cpu, 3) == report["server_cpu_ms_per_tick"]
    assert round(p95, 3) == report["work_p95_ms"] and round(p99, 3) == report["work_p99_ms"]
    ends = run["completion_ns"]
    # The start time is measured on the host. A tick cannot start before
    # its scheduled release or before the preceding tick has finished.
    last = 0
    for finish, (elapsed, *_) in zip(ends, run["nanoseconds"], strict=True):
        assert 0 < elapsed <= finish
        assert finish - elapsed >= last - 50_000_000
        last = finish
    assert abs(5999/20 + ends[-1]*1e-9 - report["wall_seconds"]) <= .00051
    assert slow == report["over_50ms"] <= report["missed_deadlines"]
    assert sum(t > 50_000_000 for t in ends) == report["missed_deadlines"]
    ordered = sorted(ends)
    for idx, field in ((5699, "p95"), (5939, "p99"), (5999, "max")):
        assert abs(ordered[idx]*1e-6 - report[f"completion_{field}_ms"]) <= .00051


def check_udp_paced():
    with gzip.open(scaling / "udp-paced.json.gz", "rt") as source:
        data = json.load(source)
    assert data["hotspot_seed"] == 718494030 and data["names"] == "varied"
    assert data["builds"]["after"]["revision"].startswith("7e4e028")
    runs = data["runs"]
    order = [(r["report"]["players"], r["report"]["server_cpus"]) for r in runs]
    assert data["builds"]["before"]["revision"].startswith("f71818a")
    assert order == [(6000, 2), (7500, 2), (6000, 3), (7500, 3), (9000, 3),
                     (7500, 3), (7500, 2)] + [(6000, 3)] * 4
    assert [r["build"] for r in runs] == 7*["after"] + ["before", "after", "after", "before"]
    repeated = {}
    total = 0
    for run in runs:
        report = run["report"]
        n = report["players"]
        assert report["transport"] == "memory+loopback"
        assert report["server_cpus"] + report["receiver_cpus"] == 4
        assert report["online"] == report["player_sockets"] == n
        assert report["warm_ticks"] == run["first"] == 2400
        assert report["sample_ticks"] == 6000
        assert report["bad_streams"] == report["mismatched_players"] == 0
        assert report["tick_gaps"] == report["errors"] == report["incomplete"] == 0
        assert report["state_records"] == report["received_state_records"] > 0
        ticks = report["received_tick_ends"]
        assert ticks == report["tick_ends"] == n * 6000
        total += ticks
        assert report["received_datagrams"] == sum(d for _, d in run["traffic"])
        assert report["received_datagrams"] >= report["gro_messages"] >= ticks
        size = sum(b for b, _ in run["traffic"])
        assert size == report["sent_payload_bytes"] == report["received_payload_bytes"]
        assert abs(8e-9 * size/report["wall_seconds"] - report["loopback_payload_gbps"]) <= .00051
        arriving = {6000: 2426, 7500: 3040, 9000: 3616}[n]
        assert run["arrivals"] == [[3579 + 1200*i, arriving, arriving] for i in range(5)]
        check_pacing(run)

        # Receiver shards share a single population histogram. Recover
        # ranks from the upper bucket edges, including the overflow bin.
        hist = sorted((int(k), v) for k, v in report["delivery_histogram_ms"].items())
        assert all(1 <= k <= 2001 and v > 0 for k, v in hist)
        assert sum(v for _, v in hist) == ticks
        for rank in (50, 95, 99):
            edge = report[f"delivery_p{rank}_ms"]
            less = sum(v for k, v in hist if k < edge)
            assert less * 100 < ticks * rank <= (less + dict(hist)[edge]) * 100
        content = (run["traffic"], report["state_records"])
        assert repeated.setdefault((run["build"], n), content) == content
    print(f"Verified {total:,} delivered ticks, socket histograms and sender deadlines.")


def check_paced():
    path = scaling / "paced.json.gz"
    runs = traffic.read_paced(path)
    assert len(runs) == 4
    for key, run in runs.items():
        report = run["report"]
        assert report["transport"] == "memory"
        assert report["online"] == report["players"] == 30000
        assert report["sample_ticks"] == 6000 and report["tick_ends"] == 180_000_000
        assert report["tick_gaps"] == report["errors"] == report["incomplete"] == 0
        assert run["first"] == report["warm_ticks"] == 2400
        assert run["arrivals"] == [[3579 + 1200*i, 11997, 11997] for i in range(5)]
        check_pacing(run)
        if "clock2" in key:
            first = runs[key.replace("clock2", "clock1")]
            assert first["traffic"] == run["traffic"]
            assert first["report"]["state_records"] == report["state_records"]
    with gzip.open(scaling / "load.json.gz", "rt") as src:
        original = json.load(src)
    page = traffic.interactive(original, scaling / "admission.json.gz", path)
    for key, run in runs.items():
        elapsed = [r[0] for r in run["nanoseconds"]]
        payload = [run["first"], traffic.ipv4(run), traffic.server_ns(run), [elapsed, run["completion_ns"]]]
        assert f'"{key}":' + json.dumps(payload, separators=(",", ":")) in page
    assert len(original) == 16
    print("Verified 24,000 paced ticks, their scheduled starts and both pairs in the HTML.")


def check_openwater():
    with gzip.open(scaling / "openwater.json.gz", "rt") as source:
        runs = json.load(source)
    # Last column counts ticks with more than a full tick of work left
    # in the IPv4 queue after transmission at a constant 40 Gbit/s.
    for label, overdue in (("28000-f71818a", 16), ("28000-452b788", 68),
                           ("27000-452b788", 0), ("26000-452b788", 0)):
        run = runs[label]
        check_ramp(run, int(label.split("-")[0]))
        assert sum(q > 50 for q in traffic.queue(traffic.ipv4(run), 40)) == overdue
    check_openwater_peak(runs["28000-452b788"])
    print("Verified the three load levels and the original 28,000-player run on the Openwater route.")


def check_ramp(run, players):
    report = run["report"]
    assert players == report["players"] == report["online"]
    assert run["first"] == report["warm_ticks"] == (players // 1000 - 1)*1200 + 320
    assert report["sample_ticks"] == 6000
    assert report["order_samples"] == report["tick_ends"] == players * 6000
    assert report["tick_gaps"] == report["errors"] == report["incomplete"] == 0
    arrivals = run["arrivals"]
    assert len(arrivals) == 5
    for i, (tick, arrived, expected) in enumerate(arrivals):
        assert tick == run["first"] + 859 + 1200*i
        assert arrived == expected > 0
    data = traffic.ipv4(run)
    assert round(max(v for _, v in traffic.series(data)), 3) == report["peak_ipv4_gbps"]
    assert round(sum(data)*8e-9/300, 3) == report["mean_ipv4_gbps"]
    assert round(sum(b for b, _ in run["traffic"])/(300*players), 1) == report["bytes_per_player_s"]
    assert round(20*report["ramp_and_hold_bytes"]/report["ramp_and_hold_slots"], 1) == report["ramp_and_hold_bytes_per_player_s"]
    cpu, p95, p99, slow = traffic.timing(run)
    assert round(cpu, 3) == report["server_cpu_ms_per_tick"]
    assert (round(p95, 3), round(p99, 3), slow) == (report["work_p95_ms"], report["work_p99_ms"], report["over_50ms"])
    slots = sum(run["first"] + 6000 - 62 - 1200*(i//1000) - i%1000//40 for i in range(players))
    assert slots == report["ramp_and_hold_slots"]


def check_admission():
    path = scaling / "admission.json.gz"
    with gzip.open(path, "rt") as src:
        runs = json.load(src)
    for players, routes in traffic.ADMISSION.items():
        for _, seed, revision in routes:
            assert len(revision) == 7 and int(revision, 16)
            for build in ("before", "after"):
                check_ramp(runs[f"{seed}-ramp{players}-{build}"], players)
    with gzip.open(scaling / "load.json.gz", "rt") as src:
        original = json.load(src)
    html = traffic.interactive(original, path)
    assert "@TICKS@" not in html and "@MODES@" not in html
    assert len(original) == 16 and len(runs) == 10
    for routes in traffic.ADMISSION.values():
        assert json.dumps(routes) in html
    for name, run in runs.items():
        first, ns = run["first"], traffic.server_ns(run)
        payload = json.dumps([first, traffic.ipv4(run), ns], separators=(",", ":"))
        assert f'"{name}":{payload}' in html
    print("Verified CPU, payload, arrivals and all ten varied-name replays in the HTML.")


def check_openwater_peak(run):
    audit = json.loads((scaling / "open-audit.json").read_text())
    for key in ("players", "warm_ticks", "sample_ticks", "state_records", "tick_ends",
                "incomplete", "errors", "tick_gaps"):
        assert run["report"][key] == audit[key]
    assert audit["observers"] == 32 and audit["pair_checks"] > 15_000_000_000
    assert audit["near_checks"] and audit["far_checks"] and audit["audit_errors"] == 0
    data = traffic.ipv4(run)
    peak = max(range(len(data)-19), key=lambda i: sum(data[i:i+20]))
    start = run["first"] + peak - audit["first"]
    assert start >= 8 and start+20 <= audit["frames"] and start % 4 == 0
    with (scaling / "open-census.csv").open() as source:
        rows = [list(map(int, row)) for row in list(csv.reader(source))[1:]]
    assert [r[0] for r in rows] == list(range(8, audit["frames"], 4))
    floor = survey = required = near = chasers = 0
    for offset, a, b, c, d, far, count, close, chasing in rows:
        records = a+b+c+d+far
        assert a+b+c+d <= close <= count and chasing <= count and records <= count
        if start <= offset < start+20:
            # Pool recipients for a conservative header and packet floor.
            frames = (records+104)//105
            markers = 4*audit["players"]
            floor += 13*records + 9*frames + 49*max(frames, markers) + 21*markers
            required += records
            survey += count
            near += close
            chasers += chasing
    assert run["first"] + peak == 36558
    assert (required, survey) == (353507972, 374442497)
    assert (near, chasers) == (173225384, 368587406)
    assert floor < sum(data[peak:peak+20]) and round(floor*8e-9, 2) == 38.42


def check_cpu():
    with tempfile.TemporaryDirectory() as tmp:
        a, b = (Path(tmp) / f"{name}.json" for name in ("a", "b"))
        report = dict(transport="memory", players=1000, online=1000, warm_ticks=2400,
                      sample_ticks=6000, tick_ends=6000000, tick_gaps=0, errors=0,
                      incomplete=0, state_records=15000000, use_results=110,
                      peak_ipv4_gbps=0.016, work_p99_ms=0.0005)
        for path, base in ((a, 200), (b, 100)):
            report["server_cpu_ms_per_tick"] = (base + 10/300) * 1e-6
            path.write_text(json.dumps(report))
            with path.with_suffix(".csv").open("w") as f:
                f.write("tick,payload_bytes,datagrams,elapsed_ns,process_ns,decode_ns,input_ns\n")
                for i in range(6000):
                    # The last possible window has the largest IPv4 total.
                    tail = i >= 5980
                    packets = 2000 if tail else 1000
                    cpu = base + 30 + 10 * tail
                    f.write(f"{2400+i},44000,{packets},500,{cpu},20,10\n")
        start, peak, old, new = cost.compare(a, b)
        assert start == 8380 and peak == 0.016
        assert old[1:] == (200, 210, 500) and new[1:] == (100, 110, 500)
        assert abs(old[0] - (200 + 10/300)) < 1e-10
        for field in ("server_cpu_ms_per_tick", "work_p99_ms", "warm_ticks"):
            b.write_text(json.dumps(dict(report, **{field: report[field] + 1})))
            try:
                cost.compare(a, b)
            except ValueError as e:
                assert "disagree" in str(e)
            else:
                raise AssertionError(f"Accepted a mismatched {field}")
        b.write_text(json.dumps(report))
        path = b.with_suffix(".csv")
        path.write_text(path.read_text().replace("44000,1000", "44028,999", 1))
        try:
            cost.compare(a, b)
        except ValueError as e:
            assert "tick 2400" in str(e)
        else:
            raise AssertionError("An equal-sized IPv4 tick can have a different packet count")
    print("Matched CPU costs and caught timing, payload and packet count mismatches.")


def check_step(step):
    c = step["counters"]
    assert c["vis_near"] and c["vis_far"] and step["visibility"] == 1
    assert c["vis_near_fail"] == c["vis_far_fail"] == step["drops"] == 0
    assert c["move_checks"] == c["move_acks"] == c["ticks"] - c["logins"]
    assert c["move_fail"] == c["proto_violations"] == 0
    slots = c["tick_slots"]
    missed = max(c["missed_ticks"], slots - c["ticks"]) / slots
    assert abs(step["missed"] - missed) < 1e-12
    assert step["bytes_per_player_s"] == round(c["bytes_in"] * 20 / slots)
    assert step["bytes_per_player_s"] < 100_000 and c["dgrams_in"] * 20 < slots * 100
    # The referee voids a slow generator while the servers are under budget.
    void = 100 * c["loop_slow"] > c["loop_iters"]
    timing = (step["tick_p95"] < 50 and step["tick_p99"] < 100 and
              step["input_p95"] < 100 and step["input_p99"] < 150)
    # Timing and missed ticks are the only failing thresholds in this archive.
    passed = not void and timing and missed < 0.005
    verdict = "void" if void else "pass" if passed else "fail"
    assert step["verdict"] == verdict and bool(step["failures"]) != passed
    return verdict


def check_holds():
    data = json.loads((scaling / "local-holds.json").read_text())
    assert data["warmup"] == "instant" and data["seconds"] == 300
    outcomes = set()
    for trial in data["trials"]:
        report = trial["report"]
        assert report["mode"] == "hold" and report["valid"]
        assert report["odds_conclusive"] and report["odds_pass"]
        step, = report["steps"]
        verdict = check_step(step)
        assert step["counters"]["move_ack_fail"] == 0
        assert report["void"] == (verdict == "void")
        assert report["score"] == (step["players"] if verdict == "pass" else 0)
        outcomes.add((step["players"], verdict))
    assert {(5000, "pass"), (5000, "fail"), (5000, "void"), (5500, "fail")} <= outcomes
    print(f"Verified {len(data['trials'])} live holds including failures and void runs.")


def check_referee():
    data = json.loads((scaling / "referee.json").read_text())
    assert data["hotspot_seed"] == 42 and data["bot_seed"] == 713921
    assert data["hold_seconds"] == 300 and data["receiver_threads"] == 0
    outcomes = set()
    ack_errors = 0
    for trial in data["trials"]:
        report = trial["report"]
        assert report["valid"] and report["odds_conclusive"] and report["odds_pass"]
        steps = report["steps"]
        if report["mode"] == "ramp":
            assert [s["players"] for s in steps] == [1000, 2000, 3000, 4000, 5000, 4500]
            assert report["score"] == 4500
        else:
            assert report["mode"] == "hold" and len(steps) == 1
            assert trial["warmup"] in ("instant", "ramp")
        best = 0
        for step in steps:
            verdict = check_step(step)
            outcomes.add((report["mode"], trial.get("warmup"), step["players"], verdict))
            c = step["counters"]
            ack_errors += c["move_ack_fail"]
            assert c["move_ack_fail"] <= c["move_acks"] * 0.002
            if c["move_ack_fail"]:
                assert step["players"] == 5500 and verdict == "fail"
            assert c["use_late"] <= c["uses"] * 0.002
            assert c["over_fail"] == c["pos_fail"] == c["terrain_fail"] == 0
            assert c["hotspot_fail"] == c["hotspot_missing"] == c["layer_fail"] == 0
            if verdict == "pass":
                best = max(best, step["players"])
        assert report["score"] == best
        assert report["void"] == any(s["verdict"] == "void" for s in steps)
        assert trial["tx_unsent"] == 0
    assert ack_errors == 7
    assert {("hold", "instant", 5000, "pass"), ("hold", "instant", 5250, "fail"),
            ("hold", "instant", 5500, "fail"), ("ramp", None, 4500, "pass"),
            ("ramp", None, 5000, "fail")} <= outcomes
    assert {("hold", "ramp", 3500, "pass"), ("hold", "ramp", 4500, "fail")} <= outcomes
    assert ("hold", "ramp", 5000, "fail") in outcomes
    assert {t["workers"] for t in data["trials"] if t["report"]["steps"][0]["players"] == 5250} == {2, 3}
    print(f"Verified {len(data['trials'])} live runs with ramp and instant admission.")

    comparison = data["comparison"]
    original, updated = comparison["baseline"], data["server"]
    assert original.startswith("f71818a") and updated.startswith("f6f85a5")
    assert comparison["cpus"] == [0, 1, 2, 3] and comparison["warmup"] == "instant"
    assert comparison["workers"] == data["bot_threads"] == 3 and not comparison["sender_threads"]
    check_pairs(data, 5000, 19439, 18058, late=0)


def check_pairs(data, count, old_rate, new_rate, late):
    comparison = data["comparison"]
    original, updated = comparison["baseline"], data["server"]
    assert comparison["warmup"] == "instant" and original.startswith("f71818a")
    trials = comparison["trials"]
    assert [t["server"] for t in trials] == [original, updated, updated, original]
    rates = {original: [], updated: []}
    for trial in trials:
        report = trial["report"]
        assert report["mode"] == "hold" and report["valid"] and not report["void"]
        assert report["odds_pass"] and report["odds_conclusive"]
        step, = report["steps"]
        assert step["players"] == count and step["missed"] == 0
        c = step["counters"]
        rates[trial["server"]].append(step["bytes_per_player_s"])
        assert c["move_ack_fail"] == c["use_noreply"] == c["pos_fail"] == c["terrain_fail"] == 0
        assert c["use_late"] == (late if trial is trials[0] else 0)
        assert report["score"] == (count if check_step(step) == "pass" else 0)
    assert sum(rates[original]) == 2 * old_rate and sum(rates[updated]) == 2 * new_rate
    assert [t["report"]["score"] for t in trials] == [0, count, count, count]
    print(f"Verified four five-minute holds at {count:,} in both build orders.")


def check_confirmation():
    data = json.loads((scaling / "confirmation.json").read_text())
    prior = json.loads((scaling / "scheduling.json").read_text())
    for name in ("server", "server_sha256", "hotspot_seed", "bot_seed", "tick_end_skip"):
        assert data[name] == prior[name]
    assert data["workers"] == data["bot_threads"] == 3
    assert data["receiver_threads"] == data["sender_threads"] == 0 and data["gather"]
    assert data["hold_seconds"] == 300 and data["cpus"] == [0, 1, 2, 3]
    instant, higher, ramp, hold = data["trials"]
    assert instant["warmup"] == higher["warmup"] == "instant"
    assert hold["warmup"] == "ramp"
    for trial in data["trials"]:
        report = trial["report"]
        assert report["valid"] and not report["void"] and trial["tx_unsent"] == 0
        assert report["odds_conclusive"] and report["odds_pass"]
        steps = report["steps"]
        if trial is ramp:
            assert report["mode"] == "ramp"
            assert [s["players"] for s in steps] == [1000, 2000, 3000, 4000, 5000, 6000, 5500]
        else:
            assert report["mode"] == "hold" and len(steps) == 1
        best = 0
        for step in steps:
            c = step["counters"]
            assert step["missed"] == c["move_ack_fail"] == c["use_noreply"] == 0
            assert c["over_fail"] == c["pos_fail"] == c["terrain_fail"] == c["layer_fail"] == 0
            assert c["hotspot_missing"] == c["hotspot_fail"] == c["ledger_fail"] == 0
            if check_step(step) == "pass":
                best = max(step["players"], best)
                assert c["use_late"] == 0
        assert report["score"] == best
    assert instant["report"]["score"] == 5100
    assert higher["report"]["steps"][0]["players"] == 5250 and higher["report"]["score"] == 0
    assert ramp["report"]["score"] == hold["report"]["score"] == 5000
    step, = hold["report"]["steps"]
    assert (step["tick_p95"], step["tick_p99"]) == (34, 66)
    assert step["counters"]["vis_near"] + step["counters"]["vis_far"] == 26067805
    print("Verified the local ramp, five-minute confirmation and two instant holds.")
    check_pairs(data, 5100, 20491, 19266, late=1)


def check_receive():
    data = json.loads((scaling / "receive.json").read_text())
    prior = json.loads((scaling / "confirmation.json").read_text())
    assert data["baseline"] == prior["server"]
    assert data["baseline_sha256"] == prior["server_sha256"]
    assert data["referee_sha256"] == prior["comparison"]["referee_sha256"]
    assert data["map_sha256"] == prior["comparison"]["server_map_sha256"]
    for k in ("workers", "sender_threads", "receiver_threads", "gather", "bot_threads",
              "cpus", "hotspot_seed", "bot_seed", "tick_end_skip"):
        assert data[k] == prior[k]
    trials = data["trials"]
    assert [t["advance_us"] for t in trials[:6]] == [0, 0, 10500, 18500, 5500, 10500]
    assert [t["advance_us"] for t in trials[7:11]] == [0, 10500, 10500, 0]
    for i, trial in enumerate(trials):
        assert trial["server"] == ("baseline" if i == 0 else "candidate")
        short = 1 <= i <= 4
        assert trial["warmup"] == ("instant" if short or 7 <= i <= 10 else "ramp")
        assert trial["seconds"] == (120 if short else 300)
        report = trial["report"]
        assert report["mode"] == "hold" and report["valid"]
        assert report["odds_pass"] and report["odds_conclusive"]
        step, = report["steps"]
        c = step["counters"]
        assert trial["tx_unsent"] == trial["rx_budget_hits"] == 0
        assert c["move_ack_fail"] == c["ledger_fail"] == c["hotspot_missing"] == 0
        assert c["pos_fail"] == c["over_fail"] == c["layer_fail"] == c["terrain_fail"] == 0
        result = check_step(step)
        assert report["score"] == (step["players"] if result == "pass" else 0)
        assert report["void"] == (result == "void")
        if i < 6:
            assert step["players"] == 5500
            assert result == ("pass" if i in (2, 3, 5) else "fail")
            assert step["missed"] == c["use_late"] == c["use_noreply"] == 0
        if 7 <= i <= 10:
            assert step["players"] == 5500 and c["use_noreply"] == step["missed"] == 0
    repeats = [t["report"]["steps"][0] for t in trials[7:11]]
    assert [(s["tick_p95"], s["tick_p99"], s["verdict"]) for s in repeats] == [
        (47, 98, "pass"), (48, 104, "fail"), (56, 99, "fail"), (65, 123, "fail")]
    assert sum(s["counters"]["use_late"] for s in repeats) == 1
    assert sum(s["counters"][k] for s in repeats for k in ("vis_near", "vis_far")) == 115273683
    upper, = trials[6]["report"]["steps"]
    assert trials[6]["advance_us"] == 10500 and upper["players"] == 5750
    assert (upper["tick_p95"], upper["tick_p99"], upper["verdict"]) == (123, 528, "fail")
    assert upper["counters"]["use_late"] == 5 and upper["counters"]["unexpected_rejects"] == 15
    held, = trials[5]["report"]["steps"]
    assert (held["tick_p95"], held["tick_p99"], held["bytes_per_player_s"]) == (42, 87, 21405)
    c = held["counters"]
    assert (c["vis_near"] + c["vis_far"], c["move_checks"], c["uses"]) == (29188816, 32973159, 233055)
    print("Verified early receive, the 5,500-player hold and four repeats.")


def current_trials(name):
    data = json.loads((scaling / name).read_text())
    prior = json.loads((scaling / "receive.json").read_text())
    for key in ("map_sha256", "referee_sha256", "sender_threads", "receiver_threads",
                "gather", "bot_seed", "cpus", "tick_end_skip"):
        assert data[key] == prior[key]
    if name == "holds-queues.json":
        assert data["server"] == "ff8fa875ac06caa0a39914cd613e9efbe3db9180"
        assert data["server_sha256"] == "5a30f6c8511633e9c5c0a7ffcf0663b151c2e288872e5b363101885c5fe0dbc4"
    else:
        assert data["server"] == "7e4e028210e9c4f32b4934ab3102ad9a7d982284"
        assert data["server_sha256"] == "60856e5996601f77372cc943a7897c200fc6652605850eb7867207a80a77a104"
    return data["trials"]


def thread_stats(trial, seconds=300, senders=0, *, floor=None):
    result = []
    for role, count in [("game", trial["workers"] + senders), ("bot", trial["bot_threads"])]:
        threads = trial["threads"][role]
        assert len(threads) == count
        if floor is None:
            floor = 117.9 if seconds == 120 else 298
        assert all(floor * 1e9 < t["ns"] <= seconds * 1e9 for t in threads)
        assert all(0 <= t["run_ns"] <= t["ns"] and 0 <= t["runnable_ns"] <= t["ns"] for t in threads)
        cores = sum(t["run_ns"] / t["ns"] for t in threads)
        wait = sum(t["runnable_ns"] / t["ns"] for t in threads) / count
        result.extend([round(cores, 3), round(100 * wait, 1)])
    return result


def check_batch():
    name = "holds-batch.json"
    seeds = (42, 188726638, 718494030)
    schedule = [(120, "instant", 42, 3, 3)] * 8 + [(300, "ramp", seed, 3, 3) for seed in seeds]
    assert check_routes(name, 5750, schedule) == [
        (86, 226, "fail"), (38, 71, "pass"), (38, 221, "fail"), (78, 187, "fail"),
        (31, 208, "fail"), (27, 52, "pass"), (51, 86, "fail"), (44, 77, "pass"),
        (80, 222, "fail"), (34, 58, "pass"), (68, 102, "fail")]
    trials = current_trials(name)
    policies = [(False, False), (True, False), (False, True), (True, True)]
    assert [(t["batch_server"], t["batch_bot"]) for t in trials] == (
        policies + policies[::-1] + [(True, False)] * 3)
    holds = []
    for trial in trials:
        step, = trial["report"]["steps"]
        c = step["counters"]
        assert step["missed"] == c["udp_gap"] == c["unexpected_rejects"] == c["use_noreply"] == 0
        if trial["seconds"] == 300:
            holds.append((step["input_p95"], step["input_p99"], c["vis_near"] + c["vis_far"], c["use_late"]))
            if step["verdict"] == "pass":
                assert (c["ticks"], step["bytes_per_player_s"], c["uses"]) == (34465650, 21822, 248670)
    assert holds == [(82, 110, 30251786, 5), (75, 87, 29820705, 0), (81, 104, 31284120, 9)]
    print("Verified the 5,750-player scheduling sweep and three gradual holds.")


def check_quay_holds():
    common = json.loads((scaling / "holds-queues.json").read_text())
    routes = [(5850, 188726638), (6000, 188726638), (6000, 718494030)]
    more = [(6000, 42), (6000, 321857849), (6250, 188726638), (6250, 718494030)]
    for pilot in (True, False):
        name = "holds-pilot.json" if pilot else "holds-quays.json"
        data = json.loads((scaling / name).read_text())
        for key in ("referee_sha256", "gather", "sender_threads", "receiver_threads",
                    "cpus", "tick_end_skip", "bot_seed"):
            assert data[key] == common[key], key
        assert data["map_sha256"] == hashlib.sha256(quays.terrain(pilot=pilot, earlier=True)).hexdigest()
        assert data["server"] == "526e95f25800e924302bbd6c754c1268257cc9cc"
        assert data["server_sha256"] == "25ac9707e58e50357f3b834148ee96c5f3c912e5e27f6a416e025ac3c102222e"
        assert data["batch_server"] and not data["batch_bot"]
        passes = []
        for (players, seed), trial in zip(routes if pilot else routes + more, data["trials"], strict=True):
            assert trial["seconds"] == trial["sample_seconds"] == 300 and trial["warmup"] == "ramp"
            assert trial["workers"] == trial["bot_threads"] == 3 and trial["tx_queues"] == 0
            assert trial["advance_us"] == 10500 and trial["hotspot_seed"] == seed
            thread_stats(trial)
            report = trial["report"]
            assert report["valid"] and report["mode"] == "hold"
            step, = report["steps"]
            assert step["players"] == players
            verdict = check_step(step)
            assert report["void"] == (verdict == "void")
            assert report["score"] == (players if verdict == "pass" else 0)
            c = step["counters"]
            assert c["lock_probes"] > 0 and c["lock_fail"] == c["move_ack_fail"] == 0
            if verdict == "pass":
                passes.append((players, seed, step["tick_p95"], step["tick_p99"], c["ticks"],
                               c["vis_near"] + c["vis_far"], c["lock_probes"]))
        assert passes == ([(5850, 188726638, 25, 40, 35064651, 24797890, 10733)] if pilot else [])
        print(f"Verified {len(data['trials'])} gradual holds in {name}.")


def check_slices():
    data = json.loads((scaling / "holds-slices.json").read_text())
    previous = json.loads((scaling / "holds-quays.json").read_text())
    for key in ("referee_sha256", "gather", "receiver_threads", "map_sha256",
                "cpus", "tick_end_skip", "bot_seed"):
        assert data[key] == previous[key], key
    assert data["server"] == "225bb0f24dd484a0c67e8aec49f6fde891d4df18"
    assert data["server_sha256"] == "70935a1a62caec41e4365e6c5e9a98ba98c356e7d6f47160f695d79837a251a8"
    assert data["warmup"] == "instant" and data["tx_queues"] == 0 and data["bot_policy"] == "OTHER"
    # Requested time slices in microseconds, with one builder and two
    # senders in the last two experiments before the repeated control.
    settings = [(2800, 2800), (500, 2800), (500, 500), (500, 500), (500, 2800), (100, 100),
                (100, 100), (1200, 1200), (6000, 6000), (2800, 2800), (500, 500), (2800, 2800)]
    ticks = checks = uses = late = locks = 0
    passes = []
    for i, (trial, slices) in enumerate(zip(data["trials"], settings, strict=True)):
        assert (trial["server_slice_us"], trial["bot_slice_us"]) == slices
        assert trial["server_policy"] == ("OTHER" if i in (3, 4, 6, 8) else "BATCH")
        assert trial["sample_seconds"] == 120 and trial["hotspot_seed"] == 188726638
        assert trial["bot_threads"] == 3 and trial["advance_us"] == 10500
        assert (trial["workers"], trial["sender_threads"]) == ((1, 2) if i in (9, 10) else (3, 0))
        thread_stats(trial, seconds=120, senders=trial["sender_threads"])
        report = trial["report"]
        assert report["valid"] and report["mode"] == "hold"
        step, = report["steps"]
        assert step["players"] == 6000
        verdict = check_step(step)
        assert report["void"] == (verdict == "void") == (i == 8)
        assert report["score"] == (6000 if verdict == "pass" else 0)
        c = step["counters"]
        assert step["missed"] == c["udp_gap"] == c["use_noreply"] == c["lock_fail"] == 0
        assert c["unexpected_rejects"] == c["move_ack_fail"] == trial["tx_unsent"] == 0
        ticks += c["ticks"]
        checks += c["vis_near"] + c["vis_far"]
        uses += c["uses"]
        late += c["use_late"]
        locks += c["lock_probes"]
        if verdict == "pass":
            passes.append((i, step["tick_p95"], step["tick_p99"], step["input_p95"], step["input_p99"],
                           c["vis_near"] + c["vis_far"], c["use_late"]))
    assert passes == [(4, 31, 55, 78, 94, 9507737, 0), (7, 33, 45, 76, 88, 9217993, 0)]
    assert (ticks, checks, uses, late, locks) == (173319976, 112524824, 1231915, 238, 55094)
    print("Verified all twelve two-minute 6,000-player time slice trials.")


def check_crossings():
    data = json.loads((scaling / "holds-crossings.json").read_text())
    previous = json.loads((scaling / "holds-slices.json").read_text())
    for key in ("server", "server_sha256", "referee_sha256", "gather", "receiver_threads",
                "cpus", "tick_end_skip", "bot_seed", "bot_policy"):
        assert data[key] == previous[key], key
    assert data["sender_threads"] == 0
    first = hashlib.sha256(quays.terrain(earlier=True)).hexdigest()
    revised = hashlib.sha256(quays.terrain()).hexdigest()
    assert first == previous["map_sha256"] != revised
    gradual = [6000, 6000, 6000, 6250, 5850] * 2
    # First two sets reproduce the same five gradual holds. Next come the
    # eight CPU placements in reverse pairs, six longer two-worker tests
    # and four single-worker trials.
    players = gradual + [6000]*8 + [6000, 6000, 6250, 6250, 6000, 6000] + [6000]*4
    group = data["cpus"]
    placements = [(group, group), ([0, 1], [2, 3]), ([0, 1, 2], [1, 2, 3]), (group, group)]
    totals = {120: [0]*5, 300: [0]*5}
    passes, voids, shortfalls = [], [], {}
    for i, (trial, count) in enumerate(zip(data["trials"], players, strict=True)):
        seconds = 300 if i < 10 or 18 <= i < 24 else 120
        batch = 5 <= i < 10 or i in (25, 26)
        instant = seconds == 120 or i in (18, 20, 23)
        cpus = placements[min(i-10, 17-i)] if 10 <= i < 18 else (group, group)
        workers = 3 if i < 10 or i in (10, 12, 15, 17) else 2 if i < 24 else 1
        bots = workers if i < 24 else 2 + i % 2
        assert trial["sample_seconds"] == seconds
        assert trial["warmup"] == ("instant" if instant else "ramp")
        assert trial["map_sha256"] == (first if i in (0, 5) else revised)
        assert trial["hotspot_seed"] == (718494030 if i in (2, 7, 22, 23) else 188726638)
        assert trial["advance_us"] == 10500 and trial["tx_queues"] == 0
        assert (trial["server_cpus"], trial["bot_cpus"]) == cpus
        assert (trial["workers"], trial["bot_threads"]) == (workers, bots)
        assert trial["server_policy"] == ("BATCH" if batch else "OTHER")
        assert (trial["server_slice_us"], trial["bot_slice_us"]) == ((1200, 1200) if batch else (500, 2800))
        # The independent schedstat sampler missed up to four seconds.
        thread_stats(trial, seconds, floor=seconds-5)
        report = trial["report"]
        assert report["mode"] == "hold" and report["valid"]
        step, = report["steps"]
        assert step["players"] == count
        verdict = check_step(step)
        assert report["void"] == (verdict == "void")
        assert report["score"] == (count if verdict == "pass" else 0)
        c = step["counters"]
        if workers == 1:
            # Even with consecutive packets, finishing too few ticks in
            # the wall-clock window counts against coverage.
            assert .28 < step["missed"] < .31 and c["missed_ticks"] == 0
        elif step["missed"]:
            shortfalls[i] = c["tick_slots"] - c["ticks"]
        assert c["missed_ticks"] == c["udp_gap"] == c["use_noreply"] == trial["tx_unsent"] == 0
        assert c["lock_fail"] == c["move_ack_fail"] == c["terrain_fail"] == c["layer_fail"] == 0
        assert c["over_fail"] == c["pos_fail"] == c["ledger_fail"] == 0
        if verdict == "void":
            voids.append(i)
        if verdict == "pass":
            passes.append((i, step["tick_p95"], step["tick_p99"], step["input_p95"], step["input_p99"]))
        values = (c["ticks"], c["vis_near"] + c["vis_far"], c["uses"], c["use_late"], c["unexpected_rejects"])
        for j, value in enumerate(values):
            totals[seconds][j] += value
    assert totals[120] == [156174944, 92913680, 1228053, 68, 395]
    assert totals[300] == [579924999, 379980917, 4147853, 1089, 23]
    assert passes == [(13, 47, 64, 87, 99)]
    assert voids == [7, 9]
    assert shortfalls == {7: 125111, 9: 120980}
    print("Verified all 28 five-minute and two-minute holds on both quay layouts.")


def check_queues():
    name = "holds-queues.json"
    data = json.loads((scaling / name).read_text())
    assert data["batch_server"] and not data["batch_bot"]
    runs = [(5850, 0, 188726638), (5850, 4, 188726638), (6000, 0, 188726638), (6000, 4, 718494030)]
    results = []
    ticks = checks = 0
    for config, trial in zip(runs, current_trials(name), strict=True):
        players, queues, seed = config
        assert (trial["seconds"], trial["warmup"], trial["hotspot_seed"]) == (300, "ramp", seed)
        assert (trial["workers"], trial["bot_threads"], trial["advance_us"]) == (3, 3, 10500)
        thread_stats(trial)
        assert trial["tx_queues"] == queues
        assert trial["assignment"] == (["UDP TX queues=4 CPU/queue 0/0 1/1 2/2"] if queues else [])
        assert trial["rx_budget_hits"] == trial["tx_unsent"] == 0
        report = trial["report"]
        assert report["mode"] == "hold" and report["valid"] and report["score"] == 0
        step, = report["steps"]
        assert step["players"] == players
        verdict = check_step(step)
        assert report["void"] == (verdict == "void")
        c = step["counters"]
        assert step["missed"] == c["udp_gap"] == c["unexpected_rejects"] == c["use_noreply"] == 0
        assert c["move_ack_fail"] == c["pos_fail"] == c["over_fail"] == c["ledger_fail"] == 0
        assert c["layer_fail"] == c["terrain_fail"] == c["layer_reason_fail"] == 0
        visibility = c["vis_near"] + c["vis_far"]
        ticks += c["ticks"]
        checks += visibility
        results.append((verdict, step["tick_p95"], step["tick_p99"], step["input_p95"],
                        step["input_p99"], visibility, c["use_late"]))
    assert results == [
        ("fail", 77, 196, 84, 114, 29944731, 7), ("fail", 100, 160, 79, 113, 29429794, 150),
        ("fail", 90, 162, 89, 125, 30700033, 18), ("void", 82, 119, 82, 108, 31270076, 40)]
    assert ticks == 142234793 and checks == 121344634
    print("Verified four transmit queue holds at 5,850 and 6,000.")


def check_live_ramp():
    trials = current_trials("live-ramp.json")
    ramp, *holds = trials
    assert ramp["report"]["mode"] == "ramp"
    assert [s["players"] for s in ramp["report"]["steps"]] == [
        1000, 2000, 3000, 4000, 5000, 6000, 7000, 6500]
    assert [t["report"]["score"] for t in trials] == [6500, 0, 0, 4500]
    for trial in trials:
        assert (trial["workers"], trial["bot_threads"], trial["advance_us"]) == (4, 6, 10500)
        assert trial["rx_budget_hits"] == trial["tx_unsent"] == 0
        assert trial["hotspot_seed"] == 42
        report = trial["report"]
        assert report["valid"] and not report["void"] and report["odds_pass"]
        best = 0
        for step in report["steps"]:
            if check_step(step) == "pass":
                best = max(best, step["players"])
            c = step["counters"]
            assert step["missed"] == c["move_ack_fail"] == c["use_noreply"] == 0
            assert c["over_fail"] == c["pos_fail"] == c["terrain_fail"] == c["layer_fail"] == 0
            assert c["hotspot_fail"] == c["hotspot_missing"] == c["ledger_fail"] == 0
            assert 2*c["chase_near"] >= c["chase_n"] > 0
        assert report["score"] == best

    measured = []
    for trial in holds:
        assert trial["report"]["mode"] == "hold" and trial["sample_seconds"] == 300
        step, = trial["report"]["steps"]
        c = step["counters"]
        row = [step["players"], step["tick_p95"], step["tick_p99"], c["vis_near"] + c["vis_far"]]
        assert all(t["majflt"] == 0 for threads in trial["threads"].values() for t in threads)
        row.extend(thread_stats(trial))
        measured.append(row)
    assert measured == [
        [6500, 556, 1003, 34558719, .704, 41.5, .909, 62.6],
        [5500, 96, 851, 28487707, .581, 33.1, .719, 51.6],
        [4500, 20, 31, 22750250, .464, 23.7, .549, 38.9]]
    print("Verified the 6,500-player ramp, three confirmations and ten threads per hold.")


def check_routes(name, players, schedule):
    results = []
    for config, trial in zip(schedule, current_trials(name), strict=True):
        assert (trial["seconds"], trial["warmup"], trial["hotspot_seed"],
                trial["workers"], trial["bot_threads"]) == config
        assert trial["advance_us"] == 10500
        assert trial["rx_budget_hits"] == trial["tx_unsent"] == 0
        report = trial["report"]
        assert report["mode"] == "hold" and report["valid"]
        step, = report["steps"]
        assert step["players"] == players
        verdict = check_step(step)
        assert report["void"] == (verdict == "void")
        assert report["score"] == (players if verdict == "pass" else 0)
        c = step["counters"]
        assert c["move_ack_fail"] == c["ledger_fail"] == 0
        assert c["pos_fail"] == c["over_fail"] == c["layer_fail"] == c["terrain_fail"] == 0
        results.append((step["tick_p95"], step["tick_p99"], verdict))
    return results


def check_5600():
    short = [(3, 3), (4, 4), (4, 3), (3, 4), (5, 4), (4, 5), (6, 4), (4, 6), (4, 4), (3, 3)]
    routes = [42, 718494030, 371462461, 188726638]
    schedule = [(120, "instant", 42, *pair) for pair in short]
    schedule += [(300, "ramp", seed, *pair) for pair in [(3, 3), (4, 6)] for seed in routes]
    results = check_routes("holds-5600.json", 5600, schedule)
    assert [(i, v[:2]) for i, v in enumerate(results[:10]) if v[2] == "pass"] == [
        (7, (33, 66)), (9, (45, 74))]
    assert sum(v[2] == "void" for v in results[:10]) == 5
    assert results[10:] == [
        (74, 708, "fail"), (44, 105, "fail"), (48, 83, "pass"),
        (57, 202, "fail"), (29, 61, "pass"), (46, 302, "fail"),
        (42, 194, "fail"), (19, 28, "pass")]
    print("Verified 10 short holds and both five-minute configurations on four routes at 5,600.")


def check_5750():
    seeds = [42, 371462461, 321857849, 188726638, 718494030]
    schedule = [(300, "ramp", seed, *pair) for pair in [(3, 3), (4, 6)] for seed in seeds]
    results = check_routes("holds-5750.json", 5750, schedule)
    checks = ticks = late = unexpected = faults = 0
    observed = []
    for trial, timing in zip(current_trials("holds-5750.json"), results, strict=True):
        assert trial["sample_seconds"] == 300
        report = trial["report"]
        assert report["odds_pass"]
        step, = report["steps"]
        c = step["counters"]
        assert step["missed"] == c["missed_ticks"] == c["use_noreply"] == 0
        assert c["hotspot_fail"] == c["hotspot_missing"] == 0
        assert c["probe_fail"] == c["layer_probe_fail"] == c["layer_reason_fail"] == 0
        assert 2*c["chase_near"] >= c["chase_n"] > 0
        checks += c["vis_near"] + c["vis_far"]
        ticks += c["ticks"]
        if trial["workers"] == 4:
            assert c["use_late"] == 0
        late += c["use_late"]
        unexpected += c["unexpected_rejects"]
        faults += sum(t["majflt"] for threads in trial["threads"].values() for t in threads)
        observed.append((*timing, *thread_stats(trial)))
    assert (checks, ticks, late, unexpected, faults) == (299333306, 344878576, 286, 8, 0)
    # Jitter, verdict, server cores and runnable wait %, then referee cores and wait %.
    assert observed == [
        (85, 241, "fail", 0.604, 26.1, 0.825, 45.1),
        (71, 127, "fail", 0.6, 24.1, 0.8, 43.1),
        (124, 327, "fail", 0.601, 25.6, 0.793, 44.7),
        (330, 701, "void", 0.608, 31.1, 0.826, 50.6),
        (94, 273, "fail", 0.604, 25.4, 0.816, 44),
        (47, 123, "fail", 0.609, 34.8, 0.76, 54.4),
        (66, 438, "fail", 0.607, 33, 0.749, 52.5),
        (61, 299, "fail", 0.607, 33.5, 0.752, 53.2),
        (219, 906, "fail", 0.606, 35.9, 0.752, 55.1),
        (175, 537, "fail", 0.609, 35.1, 0.756, 54.5),
    ]
    print("Verified five routes at 5,750 players with both thread configurations.")


def check_headroom():
    with gzip.open(scaling / "headroom.json.gz", "rt") as src:
        data = json.load(src)
    assert data["server"].startswith("7e4e028") and data["hotspot_seed"] == 718494030
    assert data["gather"] and data["workers"] == 4 and data["names"] == "varied"
    assert data["receiver_threads"] == data["sender_threads"] == data["tick_end_skip"] == 0
    sizes = [32000, 36000, 40000, 44000]
    chasers = [12810, 14395, 16026, 17649]
    total = 0
    for size, count, run in zip(sizes, chasers, data["runs"], strict=True):
        r = run["report"]
        assert r["transport"] == "memory" and r["online"] == r["players"] == size
        assert r["tick_gaps"] == r["errors"] == r["incomplete"] == 0
        assert run["first"] == r["warm_ticks"] == 2400
        assert r["sample_ticks"] == len(run["traffic"]) == len(run["completion_ns"]) == 6000
        assert r["tick_ends"] == 6000 * size
        assert run["arrivals"] == [[3579 + 1200*i, count, count] for i in range(5)]
        check_pacing(run)
        total += r["tick_ends"]
        if size != sizes[-1]:
            assert r["missed_deadlines"] <= 600
    assert sizes[-1] == 44000 or r["missed_deadlines"] > 600
    # The tabulated link rates bound residual queue time alone. Pin the
    # last decimal independently of the chart's slider or a search step.
    with gzip.open(scaling / "paced.json.gz", "rt") as src:
        baseline = json.load(src)["runs"][2]
    assert baseline["build"] == "after"
    tests = [(38.674, .1), (44.139, 1002.1), (55.725, 6133.1), (69.121, 61651.8), (83.929, 138681.3)]
    for run, (rate, lag) in zip([baseline] + data["runs"], tests, strict=True):
        sizes = traffic.ipv4(run)
        assert round(max(traffic.queue(sizes, 40)), 1) == lag
        assert max(traffic.queue(sizes, rate - .0005)) > 50
        assert max(traffic.queue(sizes, rate + .0005)) <= 50
    assert total == 912_000_000
    assert sum(run["report"]["state_records"] for run in data["runs"]) == 481_552_452_066
    print(f"Verified {total:,} in-memory player ticks and all five stops at each population.")


def check_census(program):
    # Exhaust every ordered pair. Include the exact radii, map corners, a
    # stationary crowd and a far pair that ends outside the 150-unit circle.
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / "positions.f32"
        frames = [[(0, 0), (49, 0), (50, 0), (150, 0), (149, 0), (151, 0),
                   (10_000, 10_000), (110 + 5*t, 0)] +
                  [(800 + 23*i, 502 + (t if i % 2 else 0)) for i in range(36)]
                  for t in range(28)]
        n = len(frames[0])
        path.write_bytes(b"".join(struct.pack("ff", *p) for frame in frames for p in frame))

        def census(*args):
            out = subprocess.check_output([program, str(n), path, "0", "5", *args], text=True)
            return [list(map(int, row)) for row in list(csv.reader(out.splitlines()))[1:]]

        legacy = census()
        assert len(legacy) == 5
        for start in range(4):
            measured = census(str(start))
            assert [r[:6] for r in measured] == legacy
            for t, *row in measured:
                near, far, total, close = [0] * 4, 0, 0, 0
                for i in range(n):
                    for j in range(n):
                        if i == j:
                            continue
                        ds = [sum((a-b)**2 for a, b in zip(f[i], f[j])) for f in frames[t-4:t+4]]
                        far += max(ds) <= 149.999**2 and min(ds[4:]) > 50.001**2
                        for k, d in enumerate(ds[4:]):
                            near[k] += d <= 49.999**2
                            close += d <= 50**2
                            radius = 50 if (i // 16 + i % 16 + k + start) % 4 else 150
                            total += d <= radius**2
                assert row[:7] == near + [far, total, close]
                assert 0 < row[7] < total
    print("The lower bound and all four survey phases match the exhaustive counts.")


if __name__ == "__main__":
    check_archive()
    check_openwater()
    check_admission()
    check_paced()
    check_headroom()
    check_udp_paced()
    check_holds()
    check_referee()
    check_confirmation()
    check_receive()
    check_5600()
    check_5750()
    check_batch()
    check_queues()
    check_quay_holds()
    check_slices()
    check_crossings()
    check_live_ramp()
    check_cpu()
    if len(sys.argv) > 1:
        check_census(sys.argv[1])
