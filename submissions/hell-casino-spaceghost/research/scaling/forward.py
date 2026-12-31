"""Compare one Hell Casino build and its terrain through two real UDP receivers."""
import argparse
import json
import os
from pathlib import Path
import subprocess


def delivery(result, queues):
    counts = [sum(pair) for pair in zip(*(q["jitter"] for q in queues), strict=True)]
    n = result["received_tick_ends"]
    if len(counts) != 2001 or not n or sum(counts) != n:
        raise SystemExit("Delivery histogram differs from received tick count")
    # As in the referee, report the upper edge of the percentile bucket.
    # The 2,001 ms bucket includes all longer delays.
    ranks = iter((50, 95, 99))
    percentile = next(ranks)
    total = 0
    for edge, count in enumerate(counts, 1):
        total += count
        while percentile and 100 * total >= percentile * n:
            result[f"delivery_p{percentile}_ms"] = edge
            percentile = next(ranks, None)
    result["delivery_histogram_ms"] = {i: c for i, c in enumerate(counts, 1) if c}


def main():
    tools = Path(__file__).resolve().parents[2] / "build/stock-nav"
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("server", type=Path, nargs="?", default=Path("build/hellcasino"),
                        help="executable to test with the current directory's terrain.txt")
    parser.add_argument("--per-player", action="store_true",
                        help="give every player a separate UDP queue and compare every byte total")
    parser.add_argument("--verify-ticks", action="store_true",
                        help="check each player's delivered segments, STATE counts and tick sequence "
                             "after warmup (implies --per-player, requires stable sessions)")
    parser.add_argument("--paced", action="store_true",
                        help="pace the measured ticks at 20 Hz and report per-socket delivery "
                             "jitter (implies --verify-ticks)")
    cpus = sorted(os.sched_getaffinity(0))
    parser.add_argument("--server-cpus", type=int, default=min(2, len(cpus)),
                        help="set server affinity and worker count, sharing CPUs with the "
                             "receivers only when the affinity mask is exhausted (default up to 2)")
    args = parser.parse_args()
    if not 1 <= args.server_cpus <= min(16, len(cpus)):
        parser.error("--server-cpus must be between 1 and the available CPU count (16-port limit)")
    if args.paced:
        args.verify_ticks = True
    server_cpus = ",".join(map(str, cpus[:args.server_cpus]))
    drains = cpus[args.server_cpus:] or cpus
    library = (tools / "forward.so").resolve(strict=True)
    dedicated = args.per_player or args.verify_ticks
    env = dict(os.environ, CROWD_PLAYER_SOCKETS="1" if dedicated else "0")
    for key, value in dict(PORT=28400, CROWD=28000, HOTSPOT_SEED=594494449,
                           CHASE_PERCENT=40, WARM_TICKS=1650, SAMPLE_TICKS=180).items():
        env.setdefault(key, str(value))
    env["CROWD_VERIFY_TICKS"] = env["SAMPLE_TICKS"] if args.verify_ticks else "0"
    if args.paced:
        env["CROWD_PACE"] = "1"
    readers = []
    try:
        for i in range(2):
            reader = subprocess.Popen([
                "taskset", "-c", str(drains[i % len(drains)]), tools / "udp-drain", str(i), env["CROWD"]
            ], stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env)
            readers.append(reader)
            line = reader.stderr.readline()
            if line != b"ready\n":
                raise SystemExit(line.decode().strip() or "UDP receiver failed to start")
        env.update(BIND_ADDRESS="127.0.0.1", REPLAY_CLOCK="1", FANOUT_WORKERS=str(args.server_cpus),
                   CASINO_REFERENCE_MAP=str(Path("terrain.txt").resolve(strict=True)))
        run = subprocess.run([
            "taskset", "-c", server_cpus, "env", f"LD_PRELOAD={library}", args.server.resolve(strict=True)
        ], stdout=subprocess.PIPE, env=env, check=True)
    finally:
        for reader in readers:
            reader.terminate()
        # Both drains empty their queues before reporting, including the last tick.
        outputs = [reader.communicate() for reader in readers]
    for reader, (_, errors) in zip(readers, outputs):
        if reader.returncode:
            raise SystemExit(errors.decode().strip() or "UDP receiver failed")
    result = json.loads(run.stdout)
    result["server_cpus"] = args.server_cpus
    result["receiver_cpus"] = min(len(drains), 2)
    queues = [json.loads(out) for out, _ in outputs]
    result["received_payload_bytes"] = sum(q["bytes"] for q in queues)
    if args.verify_ticks:
        for field in ("gro_messages", "bad_streams", "received_tick_ends",
                      "received_state_records", "received_datagrams"):
            result[field] = sum(q[field] for q in queues)
        if int(env.get("CROWD_PACE", 0)):
            delivery(result, queues)
    if dedicated:
        sent = result.pop("sent_by_player")
        received = [0] * int(env["CROWD"])
        for shard, totals in enumerate(queues):
            received[shard::2] = totals["received_by_player"]
        result["player_sockets"] = len(received)
        result["mismatched_players"] = sum(x != y for x, y in zip(sent, received, strict=True))
    print(json.dumps(result))
    if args.verify_ticks:
        ticks = result["players"] * result["sample_ticks"]
        if (result["bad_streams"] or result["errors"] or result["incomplete"] or result["tick_gaps"]
                or result["received_tick_ends"] != ticks
                or result["tick_ends"] != ticks
                or result["received_state_records"] != result["state_records"]):
            raise SystemExit("UDP snapshots differ after delivery")
    if result.get("mismatched_players"):
        raise SystemExit("Per-player UDP byte totals differ")
    if result["sent_payload_bytes"] != result["received_payload_bytes"]:
        raise SystemExit("UDP sender and receiver byte totals differ")


if __name__ == "__main__":
    main()
