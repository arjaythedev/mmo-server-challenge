"""Run after build.sh and research/scaling/build_nav.py on Linux."""

import csv
import json
import os
import struct
import subprocess
import tempfile
from pathlib import Path


entry = Path(__file__).resolve().parents[1]
driver = (entry / "build/stock-nav/quays.so").resolve(strict=True)


def check_journeys():
    # Verify arrivals on the restricted map and include reflected edge jumps.
    result = subprocess.run(
        [driver.with_name("routes"), "8", "4", "7719395517820", "terrain.txt"],
        cwd=entry, stdout=subprocess.PIPE, text=True, check=True,
    )
    legs = list(csv.DictReader(result.stdout.splitlines()))
    assert len(legs) == 32
    assert all(int(r["arrived"]) == int(r["sampled"]) == 256 for r in legs)
    distances = [float(r["travel"]) for r in legs]
    assert min(distances) >= 2999.999 and max(distances) <= 3000.001
    print(f"All chasers arrived on {len(legs)} legs. Shortest jump {min(distances):.2f}.")


def check_walks():
    import sys
    sys.path.insert(0, str(entry / "research/scaling"))
    from footfall import Crossing, rails_for
    from quays import SITES, SPACING, terrain

    for earlier in (False, True):
        floor = terrain(earlier=earlier).splitlines()[2:]
        routes = 0
        for start in SITES:
            for end in SITES:
                dx, dy = end[0]-start[0], end[1]-start[1]
                if abs(dx) != SPACING or abs(dy) != SPACING:
                    continue
                crossing = Crossing(start, end, 15, rails_for(earlier))
                # Five distinct counts expose an accidental reflection. Step
                # through the centre of each opening, then cross it again.
                a, b = [0]*5, [0]*5
                for n, (x, y) in enumerate(crossing.gates(), 1):
                    assert floor[y//2][x//2] == ord("5")
                    for _ in range(n):
                        a.extend((12.5*x-dx/10, 12.5*y-dy/10))
                        b.extend((12.5*x+dx/10, 12.5*y+dy/10))
                crossing.sample(a, b, 12)
                crossing.sample(a, b, 14)
                assert crossing.bins[12] == [1, 2, 3, 4, 5]
                assert not crossing.unseen and sum(map(sum, crossing.bins)) == 15
                routes += 1
        assert routes == 32
    print("Checked first crossings on all 32 directed trips on both layouts.")


def check_chart(directory):
    report = directory / "walk.csv"
    raw = directory / "positions.f32"
    results = []
    for workers in (1, 4):
        results.append(trial(directory, 1025, 41, workers, positions=raw, chart=report))
        with report.open() as file:
            rows = csv.reader(file)
            names = next(rows)
            assert names[:5] == ["tick", "cart_x", "cart_y", "inside", "chasers"]
            indices = [int(n[1:]) for n in names[5::2]]
            assert indices == sorted(set(indices)) and len(indices) == 256
            assert names[6::2] == [f"y{i}" for i in indices]
            records = list(rows)
        assert [int(r[0]) for r in records] == [1520, 1530, 1540, 1550, 1560]
        data = raw.read_bytes()
        assert len(data) == 1025 * 41 * 8
        for r in records:
            assert len(r) == len(names) and 0 <= int(r[3]) <= int(r[4]) <= 1025
            assert 0 < float(r[1]) < 10000 and 0 < float(r[2]) < 10000
            for j, index in enumerate(indices):
                offset = ((int(r[0]) - 1520) * 1025 + index) * 8
                xy = struct.pack("ff", float(r[5 + 2*j]), float(r[6 + 2*j]))
                assert xy == data[offset:offset+8]
        results.append(report.read_bytes())
    assert results[:2] == results[2:]
    assert results[0] == trial(directory, 1025, 41, 4, positions=raw)
    same = trial(directory, 1025, 41, 4, chart=report, all_chasers=True)
    assert same == results[0]
    with report.open() as file:
        all_rows = list(csv.reader(file))
    labels = all_rows[0][5::2]
    assert int(all_rows[1][4]) == len(labels) > 256
    assert len(labels) == len(set(labels))
    take = [5 + 2 * (i * len(labels) // 256) + offset for i in range(256) for offset in range(2)]
    for small, full in zip([names, *records], all_rows, strict=True):
        assert small == full[:5] + [full[n] for n in take]
    print("One and four workers agree on 256 markers and the full trace delivers the same ticks.")


def trial(directory, count, ticks, workers, single_port=None, *, paced=False, positions=None, chart=None, all_chasers=False):
    trace = directory / "ticks.csv"
    viewers = count if count <= 512 else 32
    result = subprocess.run(
        [entry / "build/hellcasino"],
        cwd=entry,
        env={
            "BIND_ADDRESS": "127.0.0.1",
            "PORT": os.getenv("PORT", "28848"),
            "HOTSPOT_SEED": "718494030",
            "REPLAY_CLOCK": "1",
            **({"CROWD_PACE": "1", "FANOUT_ADVANCE_US": "10500"} if paced else {}),
            "CROWD": str(count),
            "SAMPLE_TICKS": str(ticks),
            "FANOUT_WORKERS": str(workers),
            **({"SINGLE_PORT": str(single_port)} if single_port is not None else {}),
            "CASINO_REFERENCE_MAP": str(entry / "terrain.txt"),
            "LD_PRELOAD": str(driver),
            **({"CROWD_POSITION_TRACE": str(positions)} if positions else {}),
            **({"CROWD_CHART_TRACE": str(chart)} if chart else {}),
            "CROWD_CHART_ALL": str(int(all_chasers)),
            "CROWD_TICK_TRACE": str(trace),
            "TRACK_ORDER": "1",
            "AUDIT": "1" if count <= 512 else "0",
            "AUDIT_VIEWERS": str(viewers),
            "CROWD_NAMES": "1",
        },
        stdout=subprocess.PIPE,
        check=True,
        timeout=240,
    )
    stats = json.loads(result.stdout)
    assert stats["online"] == count and stats["tick_ends"] == count * ticks
    assert stats["incomplete"] == stats["tick_gaps"] == stats["errors"] == 0
    assert stats["audit_errors"] == 0 and stats["observers"] == viewers
    assert stats["pair_checks"] >= viewers * (count - 1) * ticks
    if count > 512:
        assert 0 < stats["observing_chasers"] < viewers
        assert 0 < stats["near_checks"] < stats["pair_checks"]
        assert 0 < stats["far_checks"] < stats["pair_checks"]
    warm = 320 + ((count - 1) // 1000) * 1200
    assert stats["warm_ticks"] == warm
    # The first HELLO follows three seconds of setup. The handshake takes
    # two more ticks. Each subsequent group of forty adds one tick of delay.
    slots = sum(warm + ticks - 62 - (i // 1000) * 1200 - (i % 1000) // 40
                for i in range(count))
    assert stats["ramp_and_hold_slots"] == slots
    rate = 20 * stats["ramp_and_hold_bytes"] / slots
    assert abs(rate - stats["ramp_and_hold_bytes_per_player_s"]) <= 0.051
    with trace.open() as stream:
        rows = list(csv.DictReader(stream))
    assert [int(r["tick"]) for r in rows] == list(range(warm, warm + ticks))
    if paced:
        ends = [int(r["completion_ns"]) for r in rows]
        assert all(finish >= int(r["elapsed_ns"]) for finish, r in zip(ends, rows))
        assert all(b + 50_000_000 >= a for a, b in zip(ends, ends[1:]))
        elapsed = (ticks - 1) * 0.05 + ends[-1] / 1e9
        assert abs(elapsed - stats["wall_seconds"]) <= 0.00051
        assert stats["missed_deadlines"] == sum(t > 50_000_000 for t in ends)
        ends.sort()
        for key, i in [("p95", 95), ("p99", 99), ("max", 100)]:
            assert abs(ends[(ticks - 1) * i // 100] / 1e6 - stats[f"completion_{key}_ms"]) <= 0.00051
    else:
        assert "completion_ns" not in rows[0] and "missed_deadlines" not in stats
    traffic = [(int(r["payload_bytes"]), int(r["datagrams"])) for r in rows]
    hold = 20 * sum(b for b, _ in traffic) / (count * ticks)
    assert abs(hold - stats["bytes_per_player_s"]) <= 0.051
    wire = [b + 28 * n for b, n in traffic]
    if single_port is not None:
        assert stats["peak_port_ipv4_bytes_per_tick"] == max(wire)
    peak = max(sum(wire[i - 20:i]) for i in range(20, ticks + 1))
    assert abs(peak * 8e-9 - stats["peak_ipv4_gbps"]) <= 0.00051
    for key in ("input", "decode"):
        cpu = sum(int(r[key + "_ns"]) for r in rows) / (ticks * 1e6)
        assert abs(cpu - stats[key + "_cpu_ms_per_tick"]) <= 0.00051
    server = sum(int(r["process_ns"]) - int(r["input_ns"]) - int(r["decode_ns"])
                 for r in rows) / (ticks * 1e6)
    assert abs(server - stats["server_cpu_ms_per_tick"]) <= 0.00051
    assert stats["order_samples"] == count * ticks
    order = tuple(stats[f"order_p{p}_pct"] for p in (50, 95, 99))
    assert 0 <= order[0] <= order[1] <= order[2] <= 100
    if count == 1:
        assert order == (0, 0, 0)
    elif count > 1000:
        assert order[2] > 0
    return (traffic, order, stats["state_records"], stats["ramp_and_hold_bytes"],
            stats["pair_checks"], stats["near_checks"], stats["far_checks"])


if __name__ == "__main__":
    check_journeys()
    check_walks()
    with tempfile.TemporaryDirectory() as tmp:
        check_chart(Path(tmp))
        for n, duration in [(1, 20), (241, 1500), (1000, 75), (1001, 125), (2678, 1260)]:
            serial = trial(Path(tmp), n, duration, 1)
            parallel = trial(Path(tmp), n, duration, 4)
            assert serial == parallel, f"Delivery diverged at {n} players"
            print(f"Population {n:,}. One and four workers agree on every tick.")
        regular = trial(Path(tmp), 1025, 20, 4)
        assert regular == trial(Path(tmp), 1025, 20, 4, paced=True)
        print("Pacing preserves all ticks, traffic, send order and visibility checks.")
        # The last index in a turn can also be the last index on the socket.
        # Keep all preceding or following ranges empty and check both sides
        # of the 128-recipient boundary.
        for port, n in [(0, 127), (7, 128), (15, 129), (15, 385)]:
            serial = trial(Path(tmp), n, 120, 1, port)
            parallel = trial(Path(tmp), n, 120, 4, port)
            assert serial == parallel, f"Delivery diverged on socket {port}"
            print(f"All {n} clients on socket {port} received every tick.")
