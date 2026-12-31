// Make the compact card fans from the actual SH4 meshes and camera.
// Run against a local bridge with the freshly generated pack and plates.
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { graphicsArgs } from "../../checks/graphics.mjs";
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright-core");
const [base, output, backend = "webgpu"] = process.argv.slice(2);
assert(
  base && output && ["webgl2", "webgpu"].includes(backend),
  "Pass the local bridge URL, output .webp and optionally webgpu or webgl2.",
);
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN,
  args: graphicsArgs(backend),
  timeout: 90000,
});
try {
  const page = await browser.newPage();
  const url = new URL("printing", base).href;
  await page.route(url, (route) =>
    route.fulfill({
      contentType: "text/html",
      body: '<input type="checkbox" id="splatSetting" checked>',
    }),
  );
  await page.goto(url);
  const { bytes, width, height } = await page.evaluate(async (backend) => {
    const { openPieces, loadPlate } = await import("./lantern/croupier.js");
    const abort = new AbortController();
    let fault;
    const view = await openPieces("album", backend, abort.signal, (error) => {
      fault = error;
    });
    const { canvas } = view;
    if (canvas.dataset.degree !== "4" || canvas.height !== 4096 || canvas.width !== 2882)
      throw Error("The album requires degree four at full resolution");
    const w = 304,
      h = 432;
    const sheet = document.createElement("canvas");
    sheet.width = w * 7;
    sheet.height = h * 8;
    const ctx = sheet.getContext("2d", { willReadFrequently: true });
    ctx.imageSmoothingQuality = "high";
    const fingerprints = new Set();
    for (let index = 0; index <= 52; index++) {
      // Print the back while the studio is empty. There is no face lump
      // for a face-down card. It occupies the slot after the last spade.
      const tile = index === 0 ? 52 : index - 1;
      const id = tile === 52 ? 255 : tile;
      await loadPlate(id, abort.signal);
      await view.draw({ id });
      await view.draw({ id });
      if (fault) throw fault;
      if (id < 52 && id % 13 >= 9 && id % 13 < 12 && Number(canvas.dataset.splats) < 200000)
        throw Error("Missing full portrait at " + id);
      const x = (tile % 7) * w,
        y = Math.floor(tile / 7) * h;
      ctx.drawImage(
        canvas,
        canvas.width / 18,
        canvas.height / 18,
        (canvas.width * 8) / 9,
        (canvas.height * 8) / 9,
        x,
        y,
        w,
        h,
      );
      const rgba = ctx.getImageData(x, y, w, h).data;
      let covered = 0,
        digest = 0;
      for (let p = 0; p < rgba.length; p += 4) {
        covered += rgba[p + 3] > 220;
        digest = Math.imul(digest, 31) + rgba[p] + 7 * rgba[p + 1] + 13 * rgba[p + 2];
      }
      if (covered < 0.975 * w * h || fingerprints.has(digest))
        throw Error("Missing or duplicate card at " + tile);
      fingerprints.add(digest);
    }
    const width = canvas.width,
      height = canvas.height;
    abort.abort();
    return { bytes: sheet.toDataURL("image/webp", 0.97), width, height };
  }, backend);
  const prefix = "data:image/webp;base64,";
  assert(bytes.startsWith(prefix));
  await writeFile(output, Buffer.from(bytes.slice(prefix.length), "base64"));
  console.log("Printed 52 faces and the common back from", width, "×", height, "frames.");
} finally {
  await browser.close();
}
