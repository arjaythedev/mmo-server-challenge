#!/usr/bin/env python3
"""Optimistic v1 egress floor for a steady population on the open challenge map."""
import argparse
import math

WORLD = 10_000
TICK_HZ = 20
FAR_HZ = 5
STATE_BYTES = 13
TICK_BYTES = 42  # One UDP DATA header and one TICK_END frame per viewer/tick.


def within(radius):
    # Exact distance CDF for two independent uniform points in a square, r <= side.
    t = radius / WORLD
    return math.pi * t**2 - 8 * t**3 / 3 + t**4 / 2


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("players", type=int)
    p.add_argument("--layout", choices=("uniform", "all-near"), default="uniform")
    p.add_argument("--near", type=float, help="override with measured mean neighbors at 20 Hz")
    p.add_argument("--far", type=float, help="override with measured mean additional neighbors at 5 Hz")
    args = p.parse_args()
    if args.players < 1:
        p.error("players must be positive")
    others = args.players - 1
    if args.near is not None or args.far is not None:
        if args.near is None or args.far is None or not (args.near >= 0 and args.far >= 0 and args.near + args.far <= others):
            p.error("supply both means, nonnegative with a sum <= players - 1")
        near, far = args.near, args.far
    elif args.layout == "uniform":
        near, far = others * within(50), others * (within(150) - within(50))
    else:
        near, far = others, 0
    per_second = args.players * (TICK_HZ * near + FAR_HZ * far)
    payload = per_second * STATE_BYTES + args.players * TICK_BYTES * TICK_HZ
    print(f"players {args.players:,}, mean near {near:.2f}, mean far {far:.2f}")
    print(f"{per_second:,.0f} records/s, >= {args.players * TICK_HZ:,} UDP datagrams/s")
    print(f"v1 optimistic floor {payload * 8 / 1e9:.3f} Gbit/s including per-tick DATA + TICK_END")
    if args.layout == "all-near" and args.near is None and others > 26_773:
        print("The per-view snapshot also exceeds v1's 255-segment limit.")


if __name__ == "__main__":
    main()
