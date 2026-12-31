"""Recompute the 9,000-player local timing result from the published trace."""
import csv
import gzip
import math
import statistics
from pathlib import Path


def main():
    path = Path(__file__).with_name("jitter-trace.csv.gz")
    samples = []
    best = {}
    with gzip.open(path, "rt", newline="") as stream:
        for row in csv.DictReader(stream):
            client, tick = int(row["client"]), int(row["tick"])
            start, submit, kernel, reader = (
                int(row[key]) for key in ("start_ns", "submit_ns", "kernel_rx_ns", "reader_ns")
            )
            # Offsets use this tick's 20 Hz deadline as zero.
            stages = (start, submit - start, kernel - submit, reader - kernel)
            if client in best:
                previous_tick, first_tick, earliest, baseline = best[client]
                assert tick == previous_tick + 1 and tick - first_tick < 600
            else:
                first_tick, earliest, baseline = tick, reader, stages
            if reader < earliest:
                earliest, baseline = reader, stages
            best[client] = tick, first_tick, earliest, baseline
            parts = tuple(value - reference for value, reference in zip(stages, baseline))
            assert sum(parts) == reader - earliest
            samples.append((reader - earliest, *parts))

    samples.sort()
    p99 = samples[math.ceil(0.99 * len(samples)) - 1][0]
    tail = [sample for sample in samples if sample[0] >= p99]
    print(f"{len(best)} clients, {len(samples)} complete snapshots, p99 {p99 / 1e6:.3f} ms")
    for label, values in zip(("jitter", "tick start", "tick start to submit", "submit to kernel",
                              "kernel to reader"), zip(*tail)):
        print(f"{label:21} {statistics.mean(values) / 1e6:9.3f} ms")


if __name__ == "__main__":
    main()
