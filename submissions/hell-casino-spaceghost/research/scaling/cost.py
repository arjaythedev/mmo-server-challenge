"""Compare CPU on two five-minute replays with identical traffic per tick."""
import argparse
import json
from math import isclose
from pathlib import Path
from statistics import mean

import traffic


def read(path):
    report = json.loads(path.read_text())
    trace = traffic.read_trial(path.with_suffix(".csv"))
    if (report["transport"] != "memory" or report["sample_ticks"] != 6000
            or report["online"] != report["players"] or report["players"] <= 0
            or report["tick_ends"] != report["players"] * 6000
            or report["errors"] or report["tick_gaps"] or report["incomplete"]
            or report.get("audit_errors")):
        raise ValueError(f"{path} has an incomplete or failed replay")
    if trace["first"] != report["warm_ticks"]:
        raise ValueError(f"{path} and its CSV disagree on the first measured tick")
    # The process timer also measures bookkeeping after each tick. Compare
    # only the in-tick timers, reported to the nearest microsecond.
    cpu, _, p99, _ = traffic.timing(trace)
    for key, value in (("server_cpu_ms_per_tick", cpu), ("work_p99_ms", p99)):
        if not isclose(report[key], value, abs_tol=0.000501):
            raise ValueError(f"{path} and its CSV disagree on {key}")
    return report, trace


def cost(trace, peak):
    cpu = traffic.server_ns(trace)
    wall = sorted(w for w, *_ in trace["nanoseconds"])
    if min(cpu) <= 0 or min(wall) <= 0:
        raise ValueError("Expected positive timings on every tick")
    return mean(cpu), sorted(cpu)[5939], mean(cpu[peak:peak+20]), wall[5939]


def compare(before, after):
    a, left = read(before)
    b, right = read(after)
    for key in ("players", "warm_ticks", "state_records", "use_results"):
        if a[key] != b[key]:
            raise ValueError(f"Different {key} in {before} and {after}")
    for i, (x, y) in enumerate(zip(left["traffic"], right["traffic"])):
        if x != y:
            raise ValueError(f"Payload or datagram count differs on tick {i + left['first']}")
    wire = traffic.ipv4(left)
    peak = max(range(len(wire)-19), key=lambda i: sum(wire[i:i+20]))
    rate = sum(wire[peak:peak+20]) * 8e-9
    for path, report in ((before, a), (after, b)):
        if not isclose(report["peak_ipv4_gbps"], rate, abs_tol=0.000501):
            raise ValueError(f"{path} and its CSV disagree on peak traffic")
    return left["first"] + peak, rate, cost(left, peak), cost(right, peak)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("before", type=Path, help="Reference JSON report alongside a matching .csv")
    parser.add_argument("after", type=Path, help="New JSON report alongside a matching .csv")
    args = parser.parse_args()
    try:
        first, rate, ref, new = compare(args.before, args.after)
    except (KeyError, OSError, ValueError) as error:
        parser.error(str(error))
    print(f"Traffic matched on 6,000 ticks. Peak {rate:.3f} IPv4 Gbit/s on ticks {first}–{first+19}.")
    print(f"{'ms/tick':18s} {'before':>10} {'after':>10} {'change':>9}")
    for name, old, value in zip(("Server CPU", "Server CPU p99", "Peak second CPU", "Elapsed p99"), ref, new):
        print(f"{name:18s} {old/1e6:10.3f} {value/1e6:10.3f} {value/old-1:+9.1%}")
