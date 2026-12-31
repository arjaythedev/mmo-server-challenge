// Compare two builds using the same 2.5-second walk on the selected adapter.
import { graphicsArgs } from "./graphics.mjs";
const { chromium } = await import(
  process.env.PLAYWRIGHT_MODULE || "playwright-core"
);
const [target, mode = "auto", backend = "webgpu"] = process.argv.slice(2);
if (!target)
  throw Error("Supply the game URL and optionally a renderer mode and graphics backend.");
const chrome = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROME_BIN,
  args: graphicsArgs(backend),
});
try {
  const p = await chrome.newPage({ viewport: { width: 1000, height: 625 } });
  await p.addInitScript(() => {
    window.draws = [];
    window.costs = [];
    window.lastPose = null;
    window.traceDraws = 0;
    document.addEventListener("click", (e) => {
      if (e.target.closest("#boardPacket")) window.boardingAt = performance.now();
    }, true);
    if (window.Worker) {
      window.Worker = class extends window.Worker {
        constructor(url, ...args) {
          super(url, ...args);
          // Unlike the native foreground count, these acknowledgements
          // come from the path tracer after GPU work has finished.
          if (new URL(url, document.baseURI).pathname.endsWith("/doom/trace-worker.js"))
            this.addEventListener("message", ({ data }) => {
              if (data.painted) window.traceDraws++;
            });
        }
      };
    }
    const paint = CanvasRenderingContext2D.prototype.putImageData;
    CanvasRenderingContext2D.prototype.putImageData = function (...args) {
      if (this.canvas.id === "scene") {
        const now = performance.now();
        window.draws.push(now);
        if (window.deckAt == null && this.canvas.dataset.deckSplats &&
            document.querySelector('.deck-glass[data-ready="true"]'))
          window.deckAt = now;
      }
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
  await p.goto(u.href, { waitUntil: "domcontentloaded" });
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
  if (mode === "splat")
    await p.waitForSelector('.deck-glass[data-ready="true"][data-degree="4"]', { timeout: 60000 });
  const res = await p.locator("#scene").getAttribute("data-renderer");
  const start = await p.evaluate(() => {
    window.draws = [];
    window.costs = [];
    window.traceDraws = 0;
    return [performance.now(), window.lastPose];
  });
  await p.keyboard.down("w");
  await p.waitForTimeout(1300);
  await p.keyboard.up("w");
  await p.waitForTimeout(1200);
  const sample = await p.evaluate((st) => {
    let d = window.draws,
      cost = window.costs.filter((x) => x > 0.2).sort((a, b) => a - b);
    const end = performance.now(), duration = end - st[0];
    const times = [st[0], ...d, end];
    const intervals = times.slice(1).map((t,i) => t-times[i]).sort((a,b) => a-b);
    // A frozen tab can present no frames at all. Include both ends of
    // the sampling interval so a long gap there cannot read as zero.
    const p95 = values => values.length
      ? +values[Math.ceil(values.length * .95) - 1].toFixed(1)
      : null;
    return {
      finalRenderer: document.querySelector("#scene").dataset.renderer,
      deck: document.querySelector("#scene").dataset.deckSplats,
      deckReady: document.querySelector(".deck-glass")?.dataset.ready === "true",
      traceDraws: window.traceDraws,
      deckMs: window.deckAt != null ? Math.round(window.deckAt - window.boardingAt) : null,
      durationMs: +duration.toFixed(1),
      draws: d.length,
      gapP95ms: p95(intervals),
      gapMaxMs: +intervals.at(-1).toFixed(1),
      fps: Math.round(1000 * d.length / duration),
      p95ms: p95(cost),
      distance: Math.round(
        Math.hypot(
          window.lastPose[0] - st[1][0],
          window.lastPose[1] - st[1][1],
        ),
      ),
    };
  }, start);
  // Preserve the walk even if the subsequent table visit fails.
  let deskMs = null;
  try {
    const desk = Date.now();
    await p.locator("#directory").click();
    await p.getByRole("button", { name: "Walk to Hold’em Keep" }).click();
    await p.locator("#sit:visible").click({ timeout: 65000 });
    await p.locator("#solo").click();
    await p.locator("#actions button:enabled").first().waitFor({ timeout: 12000 });
    deskMs = Date.now() - desk;
  } finally {
    console.log(JSON.stringify({ mode, renderer: res, boardMs: board, ...sample, deskMs }));
  }
} finally {
  await chrome.close();
}
