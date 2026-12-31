"""Compare asynchronous delivery with and without shared position rows.

Run after build.sh and research/scaling/build_nav.py. This test links a
replay-only barrier so input never races with an asynchronous reply.
"""
import argparse
import csv
import json
import os
from pathlib import Path
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
BUILD = ROOT / "build"


def compile_probe(work):
    cc = os.environ.get("CC", "gcc")
    common = [cc, "-std=gnu11", "-O3", "-ffp-contract=off", "-Wall", "-Wextra", "-Werror"]
    subprocess.run([*common, "-pthread", "-c", "research/scaling/drain.c",
                    "-o", work / "drain.o"], cwd=ROOT, check=True)
    subprocess.run([os.environ.get("NELUA", "nelua"), "--no-cache", "--binary", "--release",
                    "--cc=" + cc, "--cflags=-O3 -I. -fwrapv -fno-strict-aliasing -ffp-contract=off",
                    f"--ldflags={work / 'drain.o'} -pthread -lcrypto -lm",
                    "-o", work / "async-test", "server.nelua"], cwd=ROOT, check=True)
    subprocess.run([*common, "-shared", "-fPIC", "-DCROWD_STATE_DIGEST",
                    "research/scaling/replay.c", "-ldl", "-lm", "-o", work / "compare.so"],
                   cwd=ROOT, check=True)


def run(work, key, gather, senders, *, dense=False, fallback=False):
    preload = work / "compare.so" if dense else BUILD / "stock-nav/replay.so"
    program = work / "async-test" if senders else BUILD / "hellcasino"
    settings = dict(
        PORT=os.getenv("PORT", "29704"), BIND_ADDRESS="127.0.0.1", HOTSPOT_SEED=718494030,
        CROWD_NAMES=1, REPLAY_CLOCK=1, TICK_END_SKIP=0, FANOUT_TX_QUEUES=0,
        CASINO_REFERENCE_MAP=ROOT / "terrain.txt", LD_PRELOAD=preload,
        CROWD_SENDERS=senders, FANOUT_WORKERS=2 if senders else 4, FANOUT_GATHER=gather,
        CROWD=30000, WARM_TICKS=2400, SAMPLE_TICKS=1200,
        CROWD_TICK_TRACE=work / f"{key}.csv",
    )
    if dense:
        settings.update(CHASE_PERCENT=100, TIGHT_CROWD=1, AUDIT_VIEWERS=9, TRANSIENT_ERRORS=1,
                        CROWD=2816, WARM_TICKS=960, SAMPLE_TICKS=86, REJECT_GSO=2 if fallback else 0)
    with (work / f"{key}.json").open("w") as output, (work / f"{key}.log").open("w") as log:
        subprocess.run([program], cwd=ROOT, env={k: str(v) for k, v in settings.items()},
                       stdout=output, stderr=log, timeout=900, check=True)


def verify(work, keys, count, ticks, dense=False):
    first = None
    payloads = {}
    for key in keys:
        stats = json.loads((work / f"{key}.json").read_text())
        assert stats["players"] == stats["online"] == count
        assert stats["tick_ends"] == count * ticks
        assert stats["tick_gaps"] == stats["errors"] == stats["incomplete"] == 0
        shared = stats["gathered_payload_bytes"]
        assert (shared == 0) == (key in ("dense0", "drawn1", "drawn4"))
        with (work / f"{key}.csv").open() as stream:
            rows = list(csv.DictReader(stream))
        assert len(rows) == ticks
        traffic = [(int(t["tick"]), int(t["payload_bytes"]), int(t["datagrams"])) for t in rows]
        cpu = sum(int(t["process_ns"])-int(t["decode_ns"])-int(t["input_ns"]) for t in rows)
        assert abs(cpu / ticks / 1e6 - stats["server_cpu_ms_per_tick"]) <= .00051
        # Check packet counts across layouts. STATE ordering affects tip patches,
        # and the non-GSO fallback can omit padding. Byte counts must repeat
        # exactly for the same layout, including inline vs threaded send.
        layout = bool(shared), key == "dense3"
        sizes = [size for _, size, _ in traffic]
        assert sizes == payloads.setdefault(layout, sizes), f"Payload sizes diverged in {key}"
        packets = [(tick, n) for tick, _, n in traffic]
        result = [packets, stats["state_records"], stats["use_results"]]
        if dense:
            assert stats["pair_checks"] > 0 and stats["audit_errors"] == 0
            info = (work / f"{key}.log").read_text().splitlines()
            digests = {line.split()[0]: line.split()[1:] for line in info if "_digest " in line}
            result.extend((digests["state_digest"], digests["reliable_digest"]))
            # STATE order can put the same tip inline or in a patch.
            # Compare its decoded content and multiplicity across layouts.
            tips = digests["tip_digest"]
            assert tips[2::2] == ["legacy", "inline", "patches"]
            legacy, inline, patches = map(int, tips[3::2])
            assert legacy == 0 and inline and patches
            result.extend((tips[:2], inline + patches))
            if key == "dense3":
                assert any(line.endswith(" GSO fallbacks") and int(line.split()[0]) > 0 for line in info)
        if first is None:
            first = result
        assert result == first, f"Delivery diverged in {key}"
        print(key, "tick markers", stats["tick_ends"], "shared bytes", shared,
              "server CPU ms/tick", stats["server_cpu_ms_per_tick"])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--measure", action="store_true", help="Also run two pairs at 30,000 clients")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(dir=BUILD) as tmp:
        work = Path(tmp)
        compile_probe(work)
        for i, (gather, senders) in enumerate([(0, 2), (1, 2), (1, 0), (1, 3)]):
            run(work, f"dense{i}", gather, senders, dense=True, fallback=i == 3)
        verify(work, ["dense0", "dense1", "dense2", "dense3"], 2816, 86, dense=True)
        if args.measure:
            for i, g in enumerate([0, 1, 1, 0], 1):
                run(work, f"drawn{i}", g, 2)
            run(work, "inline", 1, 0)
            verify(work, ["drawn1", "drawn2", "drawn3", "drawn4", "inline"], 30000, 1200)
