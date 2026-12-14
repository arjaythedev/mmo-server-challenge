// Compare two builds using the same 2.5-second walk on Chromium's software adapter.
const { chromium } = await import(
  process.env.PLAYWRIGHT_MODULE || "playwright-core"
);
const [target, mode = "auto"] = process.argv.slice(2);
if (!target)
  throw Error("Supply the base game URL and optionally auto or classic.");
const chrome = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROME_BIN,
  args: [
    "--no-proxy-server",
    "--enable-unsafe-webgpu",
    "--enable-unsafe-swiftshader",
    "--use-angle=swiftshader",
    "--use-vulkan=swiftshader",
    "--enable-features=Vulkan",
    "--disable-gpu-watchdog",
  ],
});
try {
  const p = await chrome.newPage({ viewport: { width: 1000, height: 625 } });
  await p.addInitScript(() => {
    window.draws = [];
    window.costs = [];
    window.lastPose = null;
    const paint = CanvasRenderingContext2D.prototype.putImageData;
    CanvasRenderingContext2D.prototype.putImageData = function (...args) {
      if (this.canvas.id === "scene") window.draws.push(performance.now());
      return paint.apply(this, args);
    };
    const raf = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (cb) =>
      raf((ts) => {
        const s = performance.now();
        cb(ts);
        if (cb.name === "frame") window.costs.push(performance.now() - s);
      });
    document.addEventListener("world:floor", ({ detail: d }) => {
      if (d.self) {
        const q = d.project(d.self, d.self);
        window.lastPose = [q.x * 50, -q.z * 50];
      }
    });
  });
  const u = new URL(target);
  u.searchParams.set(
    "room",
    "salon-" + (50000 + Math.floor(Math.random() * 40000)),
  );
  if (mode !== "auto") u.searchParams.set("renderer", mode);
  await p.goto(u.href);
  const begin = Date.now();
  await p.locator("#boardPacket").click();
  await p.waitForFunction(
    () =>
      window.draws.length > 0 &&
      document.querySelector("#pop:enabled") &&
      window.lastPose,
    null,
    { timeout: 45000 },
  );
  const board = Date.now() - begin;
  await p.waitForTimeout(1800);
  const res = await p.locator("#scene").getAttribute("data-renderer");
  const start = await p.evaluate(() => {
    window.draws = [];
    window.costs = [];
    return [performance.now(), window.lastPose];
  });
  await p.keyboard.down("w");
  await p.waitForTimeout(1300);
  await p.keyboard.up("w");
  await p.waitForTimeout(1200);
  const sample = await p.evaluate((st) => {
    let d = window.draws,
      cost = window.costs.filter((x) => x > 0.2).sort((a, b) => a - b);
    return {
      fps: Math.round((1000 * d.length) / (performance.now() - st[0])),
      p95ms: +(cost[Math.floor(cost.length * 0.95)] || 0).toFixed(1),
      distance: Math.round(
        Math.hypot(
          window.lastPose[0] - st[1][0],
          window.lastPose[1] - st[1][1],
        ),
      ),
    };
  }, start);
  const desk = Date.now();
  await p.locator("#directory").click();
  await p.getByRole("button", { name: "Walk to Hold’em Keep" }).click();
  await p.locator("#sit:visible").waitFor({ timeout: 35000 });
  await p.locator("#sit").click();
  await p.locator("#solo").click();
  await p
    .locator("#actions button:enabled")
    .first()
    .waitFor({ timeout: 12000 });
  console.log(
    JSON.stringify({
      mode,
      renderer: res,
      boardMs: board,
      ...sample,
      deskMs: Date.now() - desk,
    }),
  );
} finally {
  await chrome.close();
}
