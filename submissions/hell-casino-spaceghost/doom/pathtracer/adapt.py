"""Adapt the pinned renderer to the packet's WAD and its sector lighting."""

from pathlib import Path
import sys

root = Path(sys.argv[1]) / "src"
p = root / "renderer.ts"
s = p.read_text().replace(".wgsl?raw", ".wgsl")
# The tracer needs a presentation texture. Older drivers can supply our own.
s = s.replace(
    "context: GPUCanvasContext", 'context: Pick<GPUCanvasContext, "getCurrentTexture">'
)
# PLAYPAL is display-encoded. Let the atlas supply linear RGB to the shader;
# the upstream final pass already applies the display transfer function.
s = s.replace("format: 'rgba8unorm',", "format: 'rgba8unorm-srgb',")
p.write_text(s)
p = root / "doom/textures.ts"
s = p.read_text().replace("extractAll(): void", "extractAll(used: Set<string>): void")
source = "    this.composeTextures();"
assert s.count(source) == 1
s = s.replace(
    source,
    """    for (const key of this.textureDefs.keys()) if (!used.has(key)) this.textureDefs.delete(key);
    for (const key of this.flats.keys()) if (!used.has(key)) this.flats.delete(key);
    this.composeTextures();""",
)
# The composed IWAD preserves vanilla F1/F2 markers nested inside F_START.
s = s.replace(
    "name === 'F_START' || name === 'F1_START' || name === 'F2_START' || name === 'FF_START'",
    "name === 'F_START'",
)
s = s.replace(
    "name === 'F_END' || name === 'F1_END' || name === 'F2_END' || name === 'FF_END'",
    "name === 'F_END'",
)
p.write_text(s)

# A Doom sector's light level represents the diffuse illumination in the room.
# Using it only as albedo leaves a closed saloon black on a one-sample path.
p = root / "shaders/raytrace.wgsl"
s = p.read_text()
source = "    // Handle different material types"
assert s.count(source) == 1
p.write_text(
    s.replace(
        source,
        """    let room_fill = (0.61 + 0.18 * max(normal.y, 0.0)) * mat.albedo.x;
    radiance += throughput * surface_color * vec3f(0.96, 0.86, 0.77) * room_fill;

"""
        + source,
    )
)
