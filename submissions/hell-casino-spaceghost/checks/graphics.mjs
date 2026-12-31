// Use the same headless configuration for all visits to the ship. Chromium
// can expose navigator.gpu even when --disable-webgpu is present.
export function graphicsArgs(backend) {
  const flags = ["--no-proxy-server", "--disable-gpu-watchdog"];
  if (backend === "webgpu") flags.push("--enable-unsafe-webgpu");
  else flags.push(
    "--disable-webgpu", "--disable-blink-features=WebGPU",
    "--disable-features=WebGPU,WebGPUDeveloperFeatures,WebGPUService,UnsafeWebGPU",
  );
  if (backend === "classic") return [...flags, "--disable-webgl"];
  if (process.env.CASINO_VULKAN === "1") {
    return [
      ...flags, "--enable-gpu", "--disable-software-rasterizer", "--use-gl=angle",
      "--use-angle=vulkan", "--enable-features=Vulkan,VulkanFromANGLE",
      "--use-vulkan=native", "--disable-vulkan-surface",
    ];
  }
  flags.push("--enable-unsafe-swiftshader");
  if (backend === "webgpu")
    flags.push("--use-angle=swiftshader", "--use-vulkan=swiftshader", "--enable-features=Vulkan");
  return flags;
}

// Game checks start as soon as the menu script runs. Waiting for the entire
// attract film can let the title's idle timer hide New Game during a slow load.
export async function boardPacket(page, url, control = "click") {
  const response = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 65000 });
  if (!response?.ok()) throw Error("Boarding page returned " + response?.status());
  const menu = page.locator("#boardPacket");
  const film = page.locator("#demoReturn");
  if (control === "keyboard") {
    if (await film.isVisible()) await film.click();
    await page.keyboard.press("Home");
    await page.waitForFunction(() => document.activeElement?.id === "boardPacket");
    await page.keyboard.press("Enter");
    return;
  }
  // The idle reel can take over *while* Chromium is waiting for the
  // button's layout to settle. Dismiss it only during this boarding action.
  await page.addLocatorHandler(film, () => film.click());
  try {
    if (control === "touch") await menu.tap();
    else await menu.click({ timeout: 65000 });
  } finally {
    await page.removeLocatorHandler(film);
  }
}

// Observe the sheets used in draws, including draws into the lighting cache.
// A decoded but unused atlas should fail the same check as a failed download.
export async function watchCast(page) {
  await page.addInitScript(() => {
    const draw = CanvasRenderingContext2D.prototype.drawImage;
    window.castImages = new Set();
    CanvasRenderingContext2D.prototype.drawImage = function(image, ...args) {
      if (image instanceof HTMLImageElement && image.src.endsWith(".webp"))
        window.castImages.add(new URL(image.src).pathname);
      return draw.call(this, image, ...args);
    };
  });
}
export async function checkCast(page, nativeCast, ...names) {
  const directory = nativeCast ? "/arena/" : "/lantern/";
  await page.waitForFunction(paths => paths.every(path => window.castImages.has(path)),
    names.map(name => directory + name + ".webp"));
}
