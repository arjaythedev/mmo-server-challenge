import { Renderer, Camera } from "./renderer";
import { TextureExtractor } from "./doom/textures";
import { WadParser } from "./doom/wad-parser";
import { setTextureAtlas, convertLevelToScene } from "./doom/level-converter";
import { MATERIAL_EMISSIVE, type SceneData, type Vec3 } from "./scene/geometry";

function lightFixtures(scene: SceneData, fixtures: Vec3[]) {
  const materialIndex = scene.materials.length;
  scene.materials.push({
    albedo: { x: 1, y: 0.9, z: 0.7 },
    emissive: { x: 9, y: 5, z: 2 },
    roughness: 1,
    materialType: MATERIAL_EMISSIVE,
  });
  const face = {
    normal: { x: 0, y: -1, z: 0 },
    materialIndex,
    textureIndex: -1,
    uv0: { u: 0, v: 0 },
    uv1: { u: 1, v: 0 },
    uv2: { u: 1, v: 1 },
  };
  for (const { x, y, z } of fixtures) {
    const a = { x: x - 0.13, y, z: z - 0.13 };
    const b = { x: x + 0.13, y, z: z - 0.13 };
    const c = { x: x + 0.13, y, z: z + 0.13 };
    const d = { x: x - 0.13, y, z: z + 0.13 };
    scene.triangles.push(
      { ...face, v0: a, v1: b, v2: c },
      { ...face, v0: a, v1: c, v2: d },
    );
  }
}

function presentation(
  canvas: HTMLCanvasElement,
  device: GPUDevice,
  staged: boolean,
) {
  if (!staged) {
    const context = canvas.getContext("webgpu");
    if (!context) throw Error("WebGPU canvas unavailable");
    const format = navigator.gpu.getPreferredCanvasFormat();
    context.configure({ device, format, alphaMode: "opaque" });
    return {
      context,
      format,
      present: () => device.queue.onSubmittedWorkDone(),
      close: () => context.unconfigure(),
    };
  }

  // Pascal Vulkan drivers can reject Chromium's external canvas-memory layout.
  // Keep the BVH, tracing, denoising and tone mapping on the GPU and stage only the final pixels.
  const surface = canvas.getContext("2d", { alpha: false });
  if (!surface) throw Error("Canvas presentation unavailable");
  const { width, height } = canvas;
  const row = width * 4,
    pitch = Math.ceil(row / 256) * 256;
  const format: GPUTextureFormat = "rgba8unorm";
  const texture = device.createTexture({
    size: { width, height },
    format,
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
  });
  const buffer = device.createBuffer({
    size: pitch * height,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  });
  const image = surface.createImageData(width, height);
  return {
    context: { getCurrentTexture: () => texture },
    format,
    async present() {
      const encoder = device.createCommandEncoder();
      encoder.copyTextureToBuffer(
        { texture },
        { buffer, bytesPerRow: pitch },
        { width, height },
      );
      device.queue.submit([encoder.finish()]);
      await buffer.mapAsync(GPUMapMode.READ);
      const pixels = new Uint8Array(buffer.getMappedRange());
      if (pitch === row) image.data.set(pixels);
      else
        for (let y = 0; y < height; y++)
          image.data.set(pixels.subarray(y * pitch, y * pitch + row), y * row);
      buffer.unmap();
      surface.putImageData(image, 0, 0);
    },
    close() {
      buffer.destroy();
      texture.destroy();
    },
  };
}

export async function traceDeck(
  canvas: HTMLCanvasElement,
  wadBytes: ArrayBuffer,
  camera: Camera,
  lost: () => void,
  fixtures: Vec3[],
  forced: boolean,
) {
  const adapter = await navigator.gpu?.requestAdapter({
    powerPreference: "high-performance",
  });
  if (!adapter) return null;
  const fallback =
    adapter.info?.isFallbackAdapter ||
    /swiftshader|llvmpipe|software/i.test(adapter.info?.description || "");
  if (fallback && !forced) return null;
  const device = await adapter.requestDevice();
  let active = true;
  let deviceLost = false;
  device.lost.then(() => {
    deviceLost = true;
    if (active) lost();
  });
  const olderHardware = /pascal|maxwell|kepler/i.test(
    adapter.info?.architecture || "",
  );
  const budget = fallback ? 384 : olderHardware ? 640 : 1440;
  const maxWidth = Math.min(
    budget,
    Math.max(
      320,
      Math.round(
        (canvas.clientWidth || document.documentElement.clientWidth || 960) *
          Math.min(devicePixelRatio, 1.5),
      ),
    ),
  );
  canvas.width = maxWidth;
  canvas.height = Math.round((maxWidth * 200) / 320);
  let output: ReturnType<typeof presentation> | undefined;
  const close = () => {
    active = false;
    output?.close();
    device.destroy();
  };
  try {
    device.pushErrorScope("validation");
    const target = presentation(canvas, device, olderHardware);
    output = target;
    const wad = new WadParser(wadBytes),
      level = wad.parseLevel("MAP01");
    const materials = new Set(["SKY1"]);
    for (const s of level.sectors) {
      materials.add(s.floorTexture);
      materials.add(s.ceilingTexture);
    }
    for (const s of level.sidedefs) {
      materials.add(s.lowerTexture);
      materials.add(s.middleTexture);
      materials.add(s.upperTexture);
    }
    const textures = new TextureExtractor(wad);
    textures.extractAll(materials);
    const atlas = textures.buildAtlas();
    setTextureAtlas(atlas);
    const scene = convertLevelToScene(level);
    // The original ray tracer models sky sectors as area emitters. The casino is on a moonlit river.
    for (const material of scene.materials) {
      if (material.emissive.z === 3 && material.emissive.x === 1.5)
        material.emissive = { x: 0.19, y: 0.17, z: 0.3 };
    }
    lightFixtures(scene, fixtures);
    const renderer = new Renderer(
      device,
      target.context,
      target.format,
      canvas.width,
      canvas.height,
      camera,
      scene.triangles,
      scene.materials,
      atlas,
    );
    renderer.samplesPerPixel = 1;
    renderer.maxBounces = 2;
    renderer.temporalFrames = 2;
    renderer.denoisePasses = 1;
    renderer.playerLightColor = { x: 12, y: 7, z: 4 };
    renderer.playerLightRadius = 0.15;
    renderer.playerLightFalloff = 0.65;
    await renderer.initialize();
    renderer.render();
    const problem = await device.popErrorScope();
    if (problem) throw Error(problem.message);
    await target.present();
    if (deviceLost) throw Error("Path tracing device was lost during boarding");
    let pending = false;
    let slow = 0;
    return {
      draw(view: Camera) {
        if (pending || !active) return;
        renderer.updateCamera(view);
        const start = performance.now();
        renderer.render();
        pending = true;
        target.present().then(
          () => {
            pending = false;
            if (!forced) {
              slow =
                performance.now() - start > 42
                  ? slow + 1
                  : Math.max(0, slow - 1);
              if (slow >= 6 && active) lost();
            }
          },
          () => {
            if (active) lost();
          },
        );
      },
      close,
    };
  } catch (error) {
    close();
    throw error;
  }
}
