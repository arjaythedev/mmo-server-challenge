"""Reduce a full CROWD_CHART_TRACE to the 256 playback markers and a crossing census."""

import argparse
import bisect
import csv
import io
import json
from pathlib import Path

from quays import HALF, SPACING, SITES, controls


def site(row):
    x, y = float(row[1])/25, float(row[2])/25
    stop, = [(a, b) for a, b in SITES if abs(x-a) <= 4 and abs(y-b) <= 4]
    return stop


class Crossing:
    """Count each chaser once when they first cross the middle of the five walks."""

    def __init__(self, start, end, count, rails):
        self.rails = rails
        self.unseen = list(range(count))
        self.bins = [[0]*5 for _ in range(120)]
        self.reverse = start[0] > end[0]
        (x, y), (bx, by) = (end, start) if self.reverse else (start, end)
        if bx-x != SPACING or abs(by-y) != SPACING:
            raise ValueError("The cart must move between adjacent quays")
        # Undo the quarter turn in quays.terrain. Orient both axes along
        # the trip, so the same walk number is on the same side on return.
        self.turn = by < y
        self.x, self.y = 25*x, 25*y

    def local(self, row, i):
        u, v = float(row[5+2*i])-self.x, float(row[6+2*i])-self.y
        if self.turn:
            u, v = -v, u
        if self.reverse:
            u, v = 25*SPACING-u, 25*SPACING-v
        return u, v

    def gates(self):
        """Midpoints on the overhead chart, in half-cell units."""
        points = []
        for left, right in zip(self.rails, self.rails[1:]):
            u, v = (left+right)/2, HALF
            if self.reverse:
                u = SPACING-u
            if self.turn:
                u, v = v, -u
            points.append([round(self.x/12.5+2*u), round(self.y/12.5+2*v)])
        return points

    def sample(self, previous, current, index):
        # A half-second sample spans at most two terrain cells. Interpolate
        # the crossing point before reducing coordinates for browser playback.
        middle = 25*HALF
        waiting = []
        for i in self.unseen:
            u, v = self.local(current, i)
            if v < middle:
                waiting.append(i)
                continue
            a, b = self.local(previous, i)
            if not b < middle or (u-a)**2 + (v-b)**2 > 50.02**2:
                raise ValueError("Missing approach to crossing")
            x = (a + (u-a)*(middle-b)/(v-b))/25
            walk = bisect.bisect_right(self.rails, x)-1
            if not 0 <= walk < 5:
                raise ValueError(f"Outside the five walks at {x:.3f}")
            self.bins[index][walk] += 1
        self.unseen = waiting


def rails_for(earlier):
    return [controls((2*i-5)/5, 13 if earlier else 11, earlier)[-1][0] for i in range(6)]


def reduce_trace(path, folder, earlier):
    rails = rails_for(earlier)
    trips = []
    markers, census = folder/"positions.csv", folder/"crossings.json"
    if any(p.exists() and p.samefile(path) for p in (markers, census)):
        raise ValueError("Keep the full input trace separate from the reduced files")
    # Keep the smaller playback trace in memory until the last trip passes.
    dst = io.StringIO()
    with path.open() as src:
        rows = csv.reader(src)
        output = csv.writer(dst, lineterminator="\n")
        header = next(rows)
        ids = [int(name[1:]) for name in header[5::2]]
        count = len(ids)
        if (header[:5] != ["tick", "cart_x", "cart_y", "inside", "chasers"] or
                count < 256 or ids != sorted(set(ids)) or
                header[5:] != [axis+str(i) for i in ids for axis in "xy"]):
            raise ValueError("Expected an ordered pair for each chaser")
        take = [5 + 2*(i*count//256) + k for i in range(256) for k in (0, 1)]
        output.writerow(header[:5] + [header[n] for n in take])
        stop = active = previous = None
        for t, row in zip([*range(0, 6000, 10), 5999], rows, strict=True):
            tick = int(row[0])
            if len(row) != len(header) or int(row[4]) != count or not 0 <= int(row[3]) <= count:
                raise ValueError("Set CROWD_CHART_ALL=1 to include all chasers")
            if not t:
                first = tick
            if tick != first+t:
                raise ValueError("Missing chart sample")
            output.writerow(row[:5] + [row[n] for n in take])
            # Ignore the two partial trips at the ends of the recording.
            if not t or tick % 1200 == 0:
                destination = site(row)
                if active and active.unseen:
                    raise ValueError(f"{len(active.unseen)} chasers missed the crossing")
                if stop and t+1200 <= 6000:
                    active = Crossing(stop, destination, count, rails)
                    trips.append(active.bins)
                else:
                    active = None
                stop = destination
            elif active:
                active.sample(previous, row, (tick % 1200)//10-1)
            previous = row
    if len(trips) != 4 or any(sum(map(sum, bins)) != count for bins in trips):
        raise ValueError("Expected four complete trips")
    markers.write_text(dst.getvalue())
    census.write_text(json.dumps(trips, separators=(",", ":"))+"\n")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("path", type=Path, help="Full chart CSV with CROWD_CHART_ALL=1")
    parser.add_argument("folder", type=Path, help="Output directory for positions.csv and crossings.json")
    parser.add_argument("--earlier", action="store_true", help="Use the first thirteen-stop layout")
    args = parser.parse_args()
    reduce_trace(args.path, args.folder, args.earlier)
