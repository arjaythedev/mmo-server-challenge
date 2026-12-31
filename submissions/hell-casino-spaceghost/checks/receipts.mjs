// Check the game HUD with the real styles, including the compact and touch
// layouts. No server, fonts, textures or external resources are required.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright-core");
const root = new URL("../web/", import.meta.url);
const source = await readFile(new URL("index.html", root), "utf8");
const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN });
try {
  for (const hasTouch of [false, true]) {
    const page = await browser.newPage({ hasTouch });
    await page.route("**/*", route => route.abort());
    await page.setContent(source.replace(/<script[^>]*><\/script>/g, ""));
    for (const [, sheet] of source.matchAll(/<link rel="stylesheet" href="([^"]+)"/g)) {
      await page.addStyleTag({ content: await readFile(new URL(sheet, root), "utf8") });
    }
    await page.evaluate(() => {
      document.getElementById("titleScreen").hidden = true;
      document.getElementById("voyage").hidden = false;
    });
    const receipt = page.locator("#passengerEvents");
    assert(await receipt.isHidden());
    await page.evaluate(() => {
      document.getElementById("popStatus").textContent = "Jules tipped you a gold coin.";
      document.getElementById("revueToast").textContent =
        "The stewards bow. You and your partner have started a second line.";
      document.getElementById("revueToast").hidden = false;
    });
    for (const [width, height] of [
      [320, 568], [390, 844], [568, 320], [640, 400], [800, 520], [1280, 800], [1920, 1080]
    ]) {
      await page.setViewportSize({ width, height });
      const box = await receipt.boundingBox();
      const chat = await page.locator("#chatToggle").boundingBox();
      const side = box.x + box.width;
      assert(box.x >= 0 && side <= width && box.y >= 0);
      assert(box.y + box.height <= chat.y, "Receipt overlapped chat");
      assert(side < .4*width || box.y > .5*height, JSON.stringify({ hasTouch, width, height, box }));
    }
    await page.close();
  }
} finally {
  await browser.close();
}
console.log("Receipt sightlines passed in 14 desktop and touch layouts.");
