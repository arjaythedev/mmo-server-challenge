"""Chart paired 28k and 30k replays and model an ideal constant-rate IPv4 queue."""
import argparse
import csv
import gzip
import json
import math
from itertools import accumulate
from pathlib import Path

ROUTES = [(3, 121010970), (18, 718494030), (20, 148577804), (20, 627183023)]
# A separate archive uses varied name lengths and gradual admission. The
# route at 30,000 starts two jumps later than the hold at 28,000.
ADMISSION = {
    28000: [(18, 718494030, "f6f85a5"), (13, 321857849, "f6f85a5")],
    30000: [(18, 718494030, "f6f85a5"), (25, 371462461, "0910229"),
            (26, 188726638, "0910229")],
}
ORANGE = "#ba451c"
GREEN = "#006c61"


def read_trial(path):
    with path.open() as f:
        rows = list(csv.DictReader(f))
    if len(rows) != 6000 or any(int(r["tick"]) != int(rows[0]["tick"]) + i
                                for i, r in enumerate(rows)):
        raise ValueError(f"{path}: expected 6,000 consecutive measured ticks")
    # The per-tick timer stops before the order histogram and
    # pair audit run. Both sides must use the instrumented driver.
    timings = [(int(r["elapsed_ns"]), int(r["process_ns"]),
                int(r["input_ns"]), int(r["decode_ns"])) for r in rows]
    return {
        "nanoseconds": timings,
        "first": int(rows[0]["tick"]),
        "traffic": [(int(r["payload_bytes"]), int(r["datagrams"])) for r in rows],
    }


def read_trials(fixed, gradual):
    runs = {}
    for _, seed in ROUTES:
        for mode, folder in (("fixed", fixed), ("gradual", gradual)):
            for build in ("before", "after"):
                path = folder/f"{seed}-{build}.csv"
                runs[f"{seed}-{mode}-{build}"] = read_trial(path)
    return runs


def ipv4(run):
    data = [payload + 28*packets for payload, packets in run["traffic"]]
    if len(data) != 6000 or min(data) <= 0:
        raise ValueError("Expected five minutes of nonempty ticks")
    return data


def server_ns(run):
    samples = run["nanoseconds"]
    if len(samples) != 6000:
        raise ValueError("Expected 6,000 tick timings")
    return [cpu - generated - decoded for _, cpu, generated, decoded in samples]


def timing(run):
    total = sum(server_ns(run))
    elapsed = sorted(wall * 1e-6 for wall, *_ in run["nanoseconds"])
    return (total / 6e9, elapsed[5699], elapsed[5939], sum(t > 50 for t in elapsed))


def queue(data, rate):
    """Residual time at the end of each 50 ms slot, starting with an empty link."""
    if not math.isfinite(rate) or rate <= 0:
        raise ValueError("Link rate must be positive and finite")
    capacity = rate * 1e9 / (8*20)
    pending = 0
    for size in data:
        pending = max(0, pending + size - capacity)
        yield pending * 50 / capacity


def series(data):
    """IPv4 demand in Gbit/s over trailing 20-tick windows."""
    totals = list(accumulate(data, initial=0))
    rates = [(b-a)*8e-9 for a,b in zip(totals, totals[20:])]
    # Half-second bins preserve the largest burst, including the final window.
    return [(1+i/20, max(rates[i:i+10])) for i in range(0,len(rates),10)]


def chart(runs, rate):
    height = 281 + len(ROUTES) * 175
    lines = []
    add = lines.append

    def rule(x, y, w, h=0, color="#d7dbd9", stroke=1):
        add(f'<path stroke="{color}" stroke-width="{stroke}" d="M{x} {y}l{w} {h}"/>')

    def label(x, y, text, size=16, weight=400, color="#202d3a", anchor="start"):
        add(f'<text x="{x}" y="{y}" font-size="{size}" font-weight="{weight}" '
            f'fill="{color}" text-anchor="{anchor}">{text}</text>')

    add(f'<svg xmlns="http://www.w3.org/2000/svg" width="1240" height="{height}" viewBox="0 0 1240 {height}" '
        'role="img" aria-labelledby="title desc">')
    add('<title id="title">Traffic demand at 28,000 players</title>')
    add('<desc id="desc">IPv4 demand during five minutes at full population for the hotspot '
        'seeds, comparing fixed-load and gradual-admission replays. Each trace shows the highest '
        'rolling one-second demand in each half-second interval. Tables in the report give '
        'the peak and mean rates.</desc>')
    add(f'<rect width="1240" height="{height}" fill="#fbfaf6"/><g font-family="DejaVu Sans, sans-serif">')
    label(35,47,"Traffic demand at 28,000 players",29,700)
    label(35,79,"Simulated IPv4 Gbit/s over 20 ticks   /   Five minutes at full population",18)
    for x,name,color in [(871,"PR #3",ORANGE), (1016,"New server",GREEN)]:
        rule(x,48,44,0,color,4)
        label(x+54,54,name,18,700,color)
    rule(35,105,1170)
    for i,(number,seed) in enumerate(ROUTES):
        top = 172+i*175
        label(35,top+57,f"#{number} seed",17,700)
        label(35,top+82,seed,15,400,"#505969")
        for col, mode in enumerate(("fixed", "gradual")):
            left = 192+529*col
            if i == 0:
                label(left,144,("Fixed load","Gradual admission")[col],20,700)
            for tick in range(6):
                x = left+96*tick
                rule(x,top,0,140)
                if i == len(ROUTES)-1:
                    label(x,top+168,f"{tick}:00",16,400,"#505969","middle")
            for v in (10,20,30,40,50):
                y = top+175-v*3.5
                rule(left,y,480)
                label(left-10,y+5,v,15,400,"#505969","end")
            for build,color in [("before",ORANGE),("after",GREEN)]:
                name = f"{seed}-{mode}-{build}"
                run = runs[name]
                data = ipv4(run)
                samples = series(data)
                peak = max(v for _,v in samples)
                if not all(10 <= v <= 50 for _,v in samples):
                    raise ValueError("Rate outside the 10 to 50 Gbit/s plot range")
                points = " ".join(f"{left+t*1.6:.1f},{top+175-3.5*v:.2f}" for t,v in samples)
                add(f'<polyline points="{points}" fill="none" stroke="{color}" '
                    'stroke-width="2.4" stroke-linejoin="round"/>')
                residual = sorted(queue(data, rate))
                p99 = residual[math.ceil(len(residual)*.99)-1]
                if "nanoseconds" in run:
                    cpu, p95, p99_wall, late = timing(run)
                    print(name, f"server CPU {cpu:.2f} ms, elapsed p95 {p95:.2f} ms, "
                          f"p99 {p99_wall:.2f} ms, {late} ticks over 50 ms")
                print(name, f"peak {peak:.3f} Gbit/s, queue at {rate:g} Gbit/s "
                      f"p99 {p99:.2f} ms, max {residual[-1]:.2f} ms")
    label(35,height-41,"The cart moves once a minute. Each line preserves the peak in each half-second interval.",17)
    add('</g></svg>')
    return "\n".join(lines)+"\n"


def read_paced(path):
    """Read the four chronological runs, pairing the first two and last two."""
    with gzip.open(path, "rt") as src:
        runs = json.load(src)["runs"]
    order = ["before", "after", "after", "before"]
    pairs = {}
    for i, (build, run) in enumerate(zip(order, runs, strict=True)):
        mode = "clock1" if i < 2 else "clock2"
        if (run["build"] != build or run["first"] != 2400 or run["report"]["players"] != 30000 or
                len(run["completion_ns"]) != 6000):
            raise ValueError(f"Unexpected paced replay at position {i+1}")
        pairs[f"718494030-{mode}-{build}"] = run
    return pairs


def read_udp(path, modes):
    """Pair fixed socket counts, comparing either revisions or placement."""
    with gzip.open(path, "rt") as src:
        data = json.load(src)
    seed = data["hotspot_seed"]
    runs = data["runs"]
    if seed != 718494030 or len(runs) != 11:
        raise ValueError("Expected eleven paced UDP replays on the Subota route")
    revisions = data["builds"]
    pairs = {}
    # The single 9,000-socket run has no comparison at its population.
    for mode, title, first, second in (
        ("udp1", "6,000 · UDP pair 1", 7, 8), ("udp2", "6,000 · UDP pair 2", 10, 9),
        ("cpus6", "6,000 · CPU split", 0, 2),
        ("cpus7a", "7,500 · CPU split 1", 1, 3), ("cpus7b", "7,500 · CPU split 2", 6, 5),
    ):
        placement = mode.startswith("cpus")
        players = 7500 if mode.startswith("cpus7") else 6000
        for side, index in (("before", first), ("after", second)):
            run = runs[index]
            report = run["report"]
            cpus = 2 if placement and side == "before" else 3
            build = "after" if placement else side
            hist = report["delivery_histogram_ms"]
            if (run["build"] != build or run["first"] != 2400 or
                    report["players"] != players or report["server_cpus"] != cpus or
                    report["receiver_cpus"] != 4-cpus or len(run["completion_ns"]) != 6000 or
                    sum(hist.values()) != report["received_tick_ends"] or
                    report["received_tick_ends"] != players*6000 or
                    any(not 1 <= int(k) <= 2001 or k != str(int(k)) or type(n) is not int or n <= 0 for k, n in hist.items())):
                raise ValueError(f"Unexpected UDP replay at position {index+1}")
            pairs[f"{seed}-{mode}-{side}"] = run
        rev = revisions["after"]["revision"][:7]
        modes[mode] = [title, players, [(18, seed, rev)], first < second]
    return pairs


def read_headroom(path, modes):
    """Pair larger crowds with the measured 30,000-player run in paced pair 2."""
    with gzip.open(path, "rt") as src:
        archive = json.load(src)
    if (archive["hotspot_seed"] != 718494030 or not archive["server"].startswith("7e4e028")
            or archive["workers"] != 4 or archive["names"] != "varied" or not archive["gather"]
            or archive["receiver_threads"] or archive["sender_threads"] or archive["tick_end_skip"]):
        raise ValueError("Incompatible scaling sweep")
    extra = {}
    last = 30000
    for run in archive["runs"]:
        size = run["report"]["players"]
        if (size <= last or run["first"] != 2400 or run["report"]["transport"] != "memory" or
                len(run["traffic"]) != 6000 or len(run["completion_ns"]) != 6000):
            raise ValueError(f"Unexpected scaling run at {size} players")
        key = f"scale{size}"
        modes[key] = [f"{size:,} · vs 30,000", size, [(18, 718494030, "7e4e028")]]
        extra[f"718494030-{key}-after"] = run
        last = size
    return extra


def interactive(runs, extra=None, paced=None, udp=None, headroom=None):
    modes = {}
    if extra or paced or udp:
        runs = runs.copy()
    if paced:
        runs.update(read_paced(paced))
        for pair in (1, 2):
            modes[f"clock{pair}"] = [f"30,000 · Paced pair {pair}", 30000, [(18, 718494030, "7e4e028")]]
    if headroom:
        if not paced:
            raise ValueError("The scaling sweep needs the 30,000-player paced run")
        runs.update(read_headroom(headroom, modes))
    if udp:
        runs.update(read_udp(udp, modes))
    if extra:
        with gzip.open(extra, "rt") as src:
            added = json.load(src)
        for players, routes in ADMISSION.items():
            mode = f"ramp{players}"
            modes[mode] = [f"{players:,} · Varied names", players, routes]
            for _, seed, _ in routes:
                for build in ("before", "after"):
                    key = f"{seed}-{mode}-{build}"
                    run = added[key]
                    if run["report"]["players"] != players or run["first"] != (players//1000-1)*1200 + 320:
                        raise ValueError(f"Wrong population or starting tick in {key}")
                    runs[key] = run
    modes["gradual"] = ["28,000 · Gradual", 28000, ROUTES]
    modes["fixed"] = ["28,000 · Fixed", 28000, ROUTES]
    payload = {name: [run["first"], ipv4(run), server_ns(run)] for name, run in runs.items()}
    for key, run in runs.items():
        if "completion_ns" in run:
            elapsed = [t[0] for t in run["nanoseconds"]]
            payload[key].append([elapsed, run["completion_ns"]])
            if "report" in run and "delivery_histogram_ms" in run["report"]:
                hist = run["report"]["delivery_histogram_ms"]
                payload[key].append(sorted((int(k), v) for k, v in hist.items()))
    template = Path(__file__).with_name("traffic.html.in").read_text()
    return (template.replace("@MODES@", json.dumps(modes))
                    .replace("@TICKS@", json.dumps(payload, separators=(",", ":"))))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folders", nargs="*", type=Path, help="Fixed then gradual CSV folders")
    parser.add_argument("output", type=Path, help="Output SVG")
    parser.add_argument("--archive", type=Path, help="Read a saved json.gz instead of CSV folders")
    parser.add_argument("--save", type=Path, help="Archive tick timing, payload and datagram counts")
    parser.add_argument("--rate", type=float, default=40., help="Ideal IPv4 capacity in Gbit/s")
    parser.add_argument("--html", type=Path, help="Write a self-contained interactive comparison")
    parser.add_argument("--admission", type=Path, help="Also include the 28k and 30k varied-name replays in the HTML")
    parser.add_argument("--paced", type=Path, help="Include the two 20 Hz pairs in the HTML")
    parser.add_argument("--headroom", type=Path, help="Compare larger crowds with the 30,000-player paced run")
    parser.add_argument("--udp", type=Path, help="Include the paced UDP delivery comparisons in the HTML")
    args = parser.parse_args()
    if args.headroom and not (args.paced and args.html):
        parser.error("--headroom needs --paced and --html")
    if args.udp and not args.html:
        parser.error("--udp needs --html")
    if args.paced and not args.html:
        parser.error("--paced needs --html")
    if args.admission and not args.html:
        parser.error("--admission needs --html")
    if args.archive and not args.folders:
        with gzip.open(args.archive, "rt") as src:
            runs = json.load(src)
    elif not args.archive and len(args.folders) == 2:
        runs = read_trials(*args.folders)
    else:
        parser.error("Provide --archive or two CSV folders")
    if not math.isfinite(args.rate) or args.rate <= 0:
        parser.error("--rate must be positive and finite")
    for mode in ("fixed", "gradual"):
        for _, seed in ROUTES:
            before, after = [runs[f"{seed}-{mode}-{build}"] for build in ("before", "after")]
            if before["first"] != after["first"]:
                parser.error(f"{seed} {mode} replays start on different ticks")
    args.output.write_text(chart(runs, args.rate))
    if args.save:
        data = json.dumps(runs, separators=(",", ":")).encode()
        args.save.write_bytes(gzip.compress(data, mtime=0))
    if args.html:
        args.html.write_text(interactive(runs, args.admission, args.paced, args.udp, args.headroom))
