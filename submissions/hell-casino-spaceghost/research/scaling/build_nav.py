"""Build the route comparison and replay tools against this checkout's referee."""
import json
from pathlib import Path
import shutil
import subprocess

here = Path(__file__).resolve().parent
entry = here.parents[1]
repo = entry.parents[1]
out = entry / "build/stock-nav"


def main():
    out.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(repo / "crates/bot/src/nav.rs", out / "nav.rs")
    # Cargo's build directory layout varies across toolchains. Use the
    # dependency paths it actually built, with the challenge's lockfile.
    build = subprocess.run([
        "cargo", "build", "--manifest-path", repo / "Cargo.toml", "--locked",
        "--release", "--target-dir", entry / "build/referee", "-p", "tide",
        "--message-format=json-render-diagnostics",
    ], stdout=subprocess.PIPE, check=True)
    paths = [Path(f) for line in build.stdout.splitlines()
             for f in json.loads(line).get("filenames", [])]
    tide = next(f for f in paths if f.name == "libtide.rlib")
    rustc = ["rustc", "--edition=2021", "-C", "linker=gcc", "-C", "opt-level=3",
             "-C", "lto=thin", "--extern", f"tide={tide}"]
    for directory in sorted({f.parent for f in paths}):
        rustc.extend(["-L", f"dependency={directory}"])
    for source, target, options in [
        ("stock_nav.rs", "libscorepath.so", ["--crate-name=scorepath", "--crate-type=cdylib"]),
        ("cashier_routes.rs", "routes", []),
    ]:
        shutil.copyfile(here / source, out / source)
        subprocess.run([*rustc, *options, out / source, "-o", out / target], check=True)
    for target, options in [
        ("replay.so", []),
        ("ramp.so", ["-DCROWD_RAMP"]),
        ("quays.so", ["-DCROWD_RAMP", "-DCROWD_QUAYS"]),
        ("forward.so", ["-DCROWD_FORWARD_UDP"]),
    ]:
        subprocess.run([
            "gcc", "-std=gnu11", "-O3", "-ffp-contract=off", "-Wall", "-Wextra", "-Werror",
            "-shared", "-fPIC", "-DCROWD_STOCK_NAV", *options, here / "replay.c", "-L", out,
            "-Wl,-rpath,$ORIGIN", "-lscorepath", "-ldl", "-lm", "-o", out / target,
        ], check=True)
    subprocess.run([
        "gcc", "-std=gnu11", "-O3", "-Wall", "-Wextra", "-Werror",
        here / "udp_drain.c", "-o", out / "udp-drain",
    ], check=True)


if __name__ == "__main__":
    main()
