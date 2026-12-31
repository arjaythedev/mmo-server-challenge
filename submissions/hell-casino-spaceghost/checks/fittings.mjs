// Exercise each counter with an opaque actor behind it, then in front.
// Stall one actual model while the floor and other models keep arriving.
import assert from "node:assert/strict";
import { graphicsArgs } from "./graphics.mjs";
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright-core");
const [base, backend = "webgl2"] = process.argv.slice(2);
assert(base && ["webgl2", "webgpu"].includes(backend));
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN,
  args: graphicsArgs(backend),
  timeout: 90000,
});
try {
  const page = await browser.newPage();
  const url = new URL("fitting-test", base).href;
  await page.route(url, (route) =>
    route.fulfill({ contentType: "text/html", body: "<canvas></canvas>" }),
  );
  let held;
  await page.route("**/lantern/deck/doom-slots-01.spz", (route) => {
    held = route;
  });
  await page.goto(url);
  const covered = await page.evaluate(async () => {
    const { fittingClip, touchesStand } = await import("/lantern/parlor-clip.js");
    const { parlors } = await import("/lantern/fittings.js");
    const ctx = new OffscreenCanvas(1280, 800).getContext("2d", { willReadFrequently: true });
    ctx.scale(2, 2);
    const alpha = (x, y) =>
      ctx.getImageData(Math.floor(2 * x), Math.floor(2 * y), 1, 1).data[3];
    let bit = 0;
    for (const [, north, rows] of parlors) {
      for (const [key, x, y] of rows) {
        const slot = key.includes("slots");
        const sign = slot && y < north ? 1 : -1;
        const yaw = sign > 0 ? Math.PI : 0;
        const eye = { x, y: y + sign * 73, h: 41, horizon: (bit % 3) * 8 };
        const cut = fittingClip(eye, yaw, 1 << bit++);
        const test = (u, v, h, expected) => {
          const scale = 320 / (73 - v);
          const value = alpha(320 + u * scale, 200 + eye.horizon + (41 - h) * scale);
          if (Math.abs(value - expected) > 8)
            throw Error([key, u, v, h, expected, value].join(" "));
        };
        ctx.fillRect(0, 0, 640, 400);
        if (slot) {
          // A guest between the cabinet and the knobs is visible in
          // the narrow gaps. The stem and button tops obscure the coat.
          cut(ctx, 65, 0, 639);
          test(28, 9.9, 61.4, 0);
          test(0, 18, 30, 0);
          test(4.5, 18, 30, 255);
          test(0, 2, 55, 255);
        }
        cut(ctx, 160, 0, 639);
        if (slot) {
          test(28, 5.63, 47.75, 0);
          test(0, 2, 55, 0);
        } else {
          test(40, -9, 36, 0);
          if (key.endsWith("war")) {
            test(10, 0, 52, 0);
            test(0, 0, 52, 255);
          } else if (key.endsWith("roulette")) test(0, 0, 54.5, 0);
          else test(-8, 5, 40, 0);
        }
        test(0, 0, 6, 255);
        ctx.fillRect(0, 0, 640, 400);
        fittingClip(eye, yaw, 1 << (bit - 1))(ctx, 22, 0, 639);
        const data = ctx.getImageData(0, 0, 1280, 800).data;
        for (let i = 3; i < data.length; i += 4)
          if (data[i] !== 255) throw Error("Clipped foreground at " + key);
      }
    }
    // The raised pipe rack faces west. The heron looks east and
    // the engine and wheel are on opposite ends of the promenade.
    for (const [kind, face, base, points, holes] of [
      [
        "music",
        270,
        72,
        [
          [0, 34, 3],
          [31, 18, 4],
        ],
        [[29, 50, 0]],
      ],
      [
        "lights",
        90,
        0,
        [
          [0, 34, 0],
          [-7, 61, -4],
        ],
        [[0, 12, 0]],
      ],
      [
        "engine",
        180,
        0,
        [
          [0, 44, -5],
          [-17, 33, -13],
        ],
        [[17, 13, 0]],
      ],
      [
        "river",
        0,
        0,
        [
          [0, 37, -8],
          [20, 37, -3],
          [0, 51, -3],
          [6, 24, 5],
        ],
        [
          [5, 50, -3],
          [3, 24, -3],
        ],
      ],
    ]) {
      const yaw = (face * Math.PI) / 180,
        sin = Math.sin(yaw),
        cos = Math.cos(yaw);
      const station = { kind, base, spot: { x: 155, y: 113 }, witness: { face } };
      for (const sign of [1, -1]) {
        const eye = {
          x: 155 - sin * 156 * sign,
          y: 113 - cos * 156 * sign,
          h: 41,
          horizon: 3,
          yaw: sign > 0 ? yaw : yaw + Math.PI,
          instruments: [station],
        };
        const cut = fittingClip(eye, eye.yaw, 0);
        ctx.fillRect(0, 0, 640, 400);
        for (const depth of [25, 300]) {
          cut(ctx, depth, 0, 639);
          for (const point of points.concat(holes)) {
            const [u, h, v] = point;
            const scale = 320 / (156 + v * sign);
            const x = 320 + u * scale * sign,
              y = 203 + (41 - base - h) * scale;
            const hit = touchesStand(station, eye, x, y, depth);
            const occluded = depth > 156 && points.includes(point);
            if (hit !== occluded || Math.abs(alpha(x, y) - (occluded ? 0 : 255)) > 12)
              throw Error([kind, sign, u, h, v, depth, hit, alpha(x, y)].join(" "));
          }
        }
      }
    }
    return bit;
  });
  assert.equal(covered, 30);

  await page.evaluate(async (gpu) => {
    const { landing } = await import("/lantern/paint.js");
    const view = (window.view = await landing(
      document.querySelector("canvas"),
      gpu,
      () => {
        window.lost = true;
      },
      { capture: true },
    ));
    window.pose = [-1600, -823, 41, Math.PI, 640, 400, 1];
    await view.select("promenade", pose);
  }, backend === "webgpu");
  const until = (test) =>
    page.waitForFunction(
      (status) => {
        if (window.lost) throw Error("Lost device");
        if (status === "left") {
          pose[1] = -743;
          pose[3] = 0;
        }
        view.draw(...pose);
        const { ready, degree, fittings } = view.stats();
        if (!ready || degree !== 4) return false;
        if (status === "left") return !(fittings & 1);
        if (status === "held") return !(fittings & 1) && !!fittings;
        return !!(fittings & 1);
      },
      test,
      { timeout: 60000, polling: 65 },
    );
  await until("held");
  assert(held, "Missing slot model request");
  await held.continue();
  await until("loaded");
  await until("left");
  assert.equal(await page.evaluate(() => view.backend), backend);
  // The same deck device handles the instruments. Interrupt the first
  // download, serve a missing WAD on return, then allow a fresh visit.
  const warnings = [],
    failures = [];
  page.on("console", (m) => {
    if (m.type() === "warning") warnings.push(m.text());
  });
  page.on("pageerror", (e) => failures.push(e.message));
  const music = "**/lantern/revue/music-stand.wad";
  let delayed,
    stalled,
    loads = 0;
  const waiting = new Promise((resolve) => {
    stalled = resolve;
  });
  await page.route(music, (route) => {
    if (++loads === 1) {
      delayed = route;
      stalled();
      return;
    }
    if (loads === 2) return route.fulfill({ status: 404 });
    return route.continue();
  });
  const acts = [
    ["music", 1, -2080, 928, 72, 270, 166],
    ["lights", 2, 1832, 832, 0, 90, 111],
    ["engine", 4, 0, -2480, 0, 180, 110],
    ["river", 8, 0, 3200, 0, 0, 105],
    ["boat", 16, 1808, 3104, 0, 90, 0],
  ];
  async function approach(row) {
    await page.evaluate(async ([kind, bit, x, y, h, face, d]) => {
      const { standFrame } = await import("/lantern/stand-frame.js");
      const yaw = (face * Math.PI) / 180;
      const canvas = document.querySelector("canvas");
      const s = { kind, x, y, h, face };
      const pose = [
        x - d * Math.sin(yaw),
        y - d * Math.cos(yaw),
        41,
        yaw,
        960,
        600,
        1,
        0,
        undefined,
      ];
      window.act = (add = true, t = 0) => {
        if (window.lost) throw Error("Lost device");
        const drawn = view.draw(...pose, t, undefined, add ? [s] : undefined);
        const state = view.stats();
        const mirror = standFrame(canvas, kind);
        if (!add && mirror) throw Error("Stale floor model " + kind);
        if (add && kind !== "boat" && !mirror) return false;
        return drawn && state.ready && (!add ? !state.stands : !!(state.stands & bit));
      };
      window.still = async () => {
        const ctx = new OffscreenCanvas(960, 600).getContext("2d", {
          willReadFrequently: true,
        });
        const frame = async (t) => {
          // Rendering starts the asynchronous depth sort. Allow it to
          // finish before reading back a stationary pose, as in lighting.mjs.
          for (let i = 0; i < 5; i++) {
            window.act(true, t);
            await new Promise((done) => setTimeout(done, 55));
          }
          if (!window.act(true, t)) throw Error("Missing " + kind);
          ctx.clearRect(0, 0, 960, 600);
          ctx.drawImage(canvas, 0, 0, 960, 600);
          return ctx.getImageData(0, 0, 960, 600).data;
        };
        const idle = await frame(null);
        const first = standFrame(canvas, kind);
        const running = await frame(1.75);
        const next = standFrame(canvas, kind);
        const again = await frame(null);
        if (kind !== "boat") {
          const last = standFrame(canvas, kind);
          if (first.vertices !== next.vertices || next.vertices !== last.vertices ||
              first.vertices.length % 24 || first.vertices.length < 30000*24)
            throw Error("Incomplete or repeated reflection buffer for " + kind);
          if (!first.pose.some((v, i) => v !== next.pose[i]) ||
              first.pose.some((v, i) => v !== last.pose[i]))
            throw Error("Mirror and motion diverged for " + kind);
        }
        let moving = 0,
          rest = 0;
        for (let i = 0; i < idle.length; i += 4) {
          const change = (arr) =>
            Math.abs(idle[i] - arr[i]) +
            Math.abs(idle[i + 1] - arr[i + 1]) +
            Math.abs(idle[i + 2] - arr[i + 2]);
          if (change(running) > 32) ++moving;
          if (change(again) > 32) ++rest;
        }
        return { kind, moving, rest };
      };
      window.act();
    }, row);
  }
  await approach(acts[0]);
  // The first frame of a jump waits for the new floor tile before
  // submitting any optional models. Keep presenting until it is ready.
  await page.waitForFunction(
    () => {
      window.act();
      return view.stats().ready;
    },
    null,
    { timeout: 60000, polling: 65 },
  );
  await Promise.race([waiting, page.waitForTimeout(8000)]);
  assert(delayed, "No organ request");
  await page.waitForFunction(() => window.act(false), null, { timeout: 45000, polling: 70 });
  await delayed.continue().catch(() => {});
  const missing = page.waitForEvent("console", {
    predicate: (m) => m.text().includes("Keeping the painted music"),
  });
  await page.evaluate(() => window.act());
  await missing;
  assert(!(await page.evaluate(() => window.act())));
  assert(await page.evaluate(() => window.act(false)));
  const report = [];
  for (const act of acts) {
    await approach(act);
    await page.waitForFunction(() => window.act() && view.stats().complete, null, {
      polling: 65,
      timeout: 90000,
    });
    const result = await page.evaluate(() => window.still());
    assert(result.moving > 12 && result.rest <= result.moving * 0.02, JSON.stringify(result));
    report.push(result);
    assert(await page.evaluate(() => window.act(false)));
  }
  assert.equal(loads, 3);
  assert.equal(warnings.filter((m) => m.includes("Keeping the painted")).length, 1);
  assert.deepEqual(failures, []);
  console.log(report);
  await page.evaluate(() => view.dispose());
  console.log(
    covered,
    "counter and four Revue silhouettes verified in",
    backend,
    "including stalled and hidden models.",
  );
} finally {
  await browser.close();
}
