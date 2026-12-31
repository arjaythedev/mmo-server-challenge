"""Encode lossless colour and Gaussian axes for the banks, windows and painted horizons."""
import subprocess
import tempfile
from pathlib import Path

from optics import BAKER, HERE, OUT


def encode(name, magic, images, channels, width):
    OUT.mkdir(exist_ok=True, parents=True)
    with tempfile.TemporaryDirectory() as work:
        src, dst = Path(work)/"picture", Path(work)/"splats"
        with src.open("wb", buffering=0) as out:
            out.write(magic)
            for image in images:
                path = HERE/"atelier"/(image+".png")
                if subprocess.check_output(["magick", "identify", "-format", "%wx%h", path]) != b"2172x724":
                    raise ValueError(f"Unexpected dimensions in {path}")
                subprocess.run(["magick", path, "-depth", "8", channels+":-"], stdout=out, check=True)
        subprocess.run([BAKER, src, dst], check=True)
        # Alpha is data. Keep all four channels exact through the codec.
        data = dst.read_bytes()
        if len(data) != width*724*4 or not min(data[3::4]):
            raise ValueError(f"Bad Gaussian field for {name}")
        output = OUT/(name+".webp")
        subprocess.run(["magick", "-size", f"{width}x724", "-depth", "8", "rgba:-",
                        "-strip", "-define", "webp:lossless=true", output], input=data, check=True)
        if subprocess.check_output(["magick", output, "-depth", "8", "rgba:-"]) != data:
            raise ValueError(f"The WebP encoder modified the {name} splats")


def bake():
    encode("waterline", b"HRG\1", ("moonrise", "quarter"), "rgb", 4096)
    for name in ("transom", "castle", "semaphore", "orangery"):
        encode(name, b"HGT\1", (name,), "rgba", 2172)


if __name__ == "__main__":
    bake()
