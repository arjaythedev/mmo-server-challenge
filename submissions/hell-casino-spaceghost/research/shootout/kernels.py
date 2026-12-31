#!/usr/bin/env python3
"""Compare equal f32 visibility work on one CPU; refuse timing results for different outputs."""
import argparse
import math
import os
from pathlib import Path
import statistics
import subprocess
import tempfile


def read(path):
    rows = [tuple(map(int, row.split())) for row in path.read_text().splitlines()]
    if len(rows) != 23 or any(len(row) != 2 for row in rows):
        raise ValueError(f"expected 23 (milliseconds, checksum) samples in {path}")
    return [t for t, _ in rows[3:]], [c for _, c in rows]


def compare(output):
    oracle = None
    for name in ("nelua", "hybrid", "bend"):
        samples = []
        runs = []
        for repeat in (0, 1):
            times, checks = read(output / f"aoi-{repeat}-{name}.tsv")
            if oracle is None:
                oracle = checks
            if checks != oracle:
                raise ValueError(f"{name} returned different visibility decisions")
            samples.extend(times)
            runs.append(statistics.median(times))
        median = statistics.median(samples)
        p95 = sorted(samples)[math.ceil(.95 * len(samples)) - 1]
        print(f"{name:6} {median:g} ms median, {p95} ms p95, run medians {runs}; "
              f"{median * 1e6 / 4_194_304:.2f} ns/pair")


def measure(output, cpu):
    out = Path(__file__).resolve().parents[2] / "build/shootout"
    for i, order in enumerate((("nelua","hybrid","bend"), ("bend","hybrid","nelua"))):
        for name in order:
            cmd = ["taskset", "-c", str(cpu), str(out / f"aoi-{name}")]
            if name != "nelua":
                cmd += ["+RTS", "--threads", "1", "--gpu", "off"]
            with (output / f"aoi-{i}-{name}.tsv").open("x") as stream:
                subprocess.run(cmd, stdout=stream, check=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cpu", type=int, default=min(os.sched_getaffinity(0)))
    parser.add_argument("--output", type=Path, help="save the six raw sample files here")
    parser.add_argument("--read", type=Path, help="check and summarize a previous run")
    opts = parser.parse_args()
    if opts.read:
        compare(opts.read)
    elif opts.output:
        opts.output.mkdir(parents=True, exist_ok=False)
        measure(opts.output, opts.cpu)
        compare(opts.output)
    else:
        with tempfile.TemporaryDirectory() as tmp:
            measure(Path(tmp), opts.cpu)
            compare(Path(tmp))
