"""Exercise both UDP receive layouts on Linux after building the stock-nav tools."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

entry = Path(__file__).resolve().parents[1]


def check_histograms():
    sys.path.insert(0, str(entry / "research/scaling"))
    from forward import delivery

    # Split the observations unevenly. The first case has an empty shard.
    # Include an exact boundary at each rank and the open-ended final bucket.
    for hist, expected in [
        ({0: 1}, [1, 1, 1]),
        ({0: 50, 127: 45, 548: 4, 2000: 1}, [1, 128, 549]),
        ({1: 49, 432: 45, 633: 4, 2000: 2}, [433, 634, 2001]),
    ]:
        queues = [{"jitter": [0] * 2001} for _ in range(2)]
        for bucket, n in hist.items():
            queues[0]["jitter"][bucket] = n // 2
            queues[1]["jitter"][bucket] = n - n // 2
        result = {"received_tick_ends": sum(hist.values())}
        delivery(result, queues)
        assert [result[f"delivery_p{x}_ms"] for x in (50, 95, 99)] == expected
        result["received_tick_ends"] += 1
        try:
            delivery(result, queues)
        except SystemExit:
            pass
        else:
            raise AssertionError("Accepted a missing delivery")


def receive(count, *options):
    run = subprocess.run(
        [sys.executable, "-B", "research/scaling/forward.py", *options],
        cwd=entry, check=True, stdout=subprocess.PIPE, timeout=180,
        env={
            "PATH": os.environ["PATH"], "PORT": os.getenv("PORT", "28400"),
            "CROWD": str(count), "WARM_TICKS": "65", "SAMPLE_TICKS": "25",
        },
    )
    result = json.loads(run.stdout)
    assert result["online"] == count
    assert result["tick_ends"] == count * 25
    assert result["errors"] == result["incomplete"] == result["tick_gaps"] == 0
    assert result["sent_payload_bytes"] == result["received_payload_bytes"] > 0
    if "--paced" in options:
        assert 1 <= result["delivery_p50_ms"] <= result["delivery_p95_ms"] <= result["delivery_p99_ms"] <= 2001
        assert sum(result["delivery_histogram_ms"].values()) == count * 25
        assert 0 <= result["missed_deadlines"] <= 25
    else:
        assert "delivery_histogram_ms" not in result
    if "--verify-ticks" in options or "--paced" in options:
        assert result["received_datagrams"] >= result["gro_messages"] > 0
        assert result["received_tick_ends"] == count * 25
        assert result["bad_streams"] == 0
        assert result["received_state_records"] == result["state_records"]
    if "--server-cpus" in options:
        assert result["server_cpus"] == int(options[options.index("--server-cpus") + 1])
    assert result["receiver_cpus"] in (1, 2)
    if set(options).intersection({"--per-player", "--verify-ticks", "--paced"}):
        assert result["player_sockets"] == count and result["mismatched_players"] == 0
    return result["received_payload_bytes"], result["state_records"]


if __name__ == "__main__":
    check_histograms()
    with tempfile.TemporaryDirectory() as directory:
        test = Path(directory) / "udp-stream"
        subprocess.run(["gcc", "-std=gnu11", "-O2", "-Wall", "-Wextra", "-Werror",
                        entry / "checks/udp-stream.c", "-o", test], check=True)
        subprocess.run([test], check=True)
    # One empty receiver, the first repeated port ordinal, and an odd final shard.
    for players in (1, 17, 4099):
        shared = receive(players)
        dedicated = receive(players, "--per-player")
        verified = receive(players, "--verify-ticks")
        timed = receive(players, "--paced", "--server-cpus", "1")
        assert shared == dedicated == verified == timed, (players, shared, dedicated, verified, timed)
        print(f"Both layouts and the tick audit delivered {shared[0]:,} bytes for {players:,} players.")
