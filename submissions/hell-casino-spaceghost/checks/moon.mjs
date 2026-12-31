// Compare the moon path to the same view integrated over 6 x 6 subpixels.
// Isolate the reflection by using a flat black splat field for the bank.
import assert from "node:assert/strict";
import { graphicsArgs } from "./graphics.mjs";
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright-core");
const [base] = process.argv.slice(2);
if (!base) throw Error("Pass the game URL on a local bridge");
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN, args: graphicsArgs("webgl2"),
});

try {
  const page = await browser.newPage();
  const url = new URL("/moon-test", base);
  await page.route(url.href, r => r.fulfill({ contentType: "text/html", body: "<!doctype html><body>" }));
  await page.goto(url.href);
  const dark = await page.evaluate(() => {
    const field = document.createElement("canvas");
    field.width = 4096;
    field.height = 724;
    const ctx = field.getContext("2d");
    ctx.fillStyle = "#00000077"; // neutral covariance
    ctx.fillRect(0,0,field.width,field.height);
    return field.toDataURL().split(",")[1];
  });
  await page.route("**/waterline.webp", r => r.fulfill({
    contentType: "image/png", body: Buffer.from(dark, "base64"),
  }));
  const results = await page.evaluate(async () => {
    const { waterline } = await import("/lantern/waterline.js");
    const anchor = document.body.appendChild(document.createElement("canvas"));
    const mask = new Uint8Array(640*400).fill(255);
    const moon = 2*Math.PI*619/4096 + Math.PI/20;
    const river = waterline({ capture: true });
    for (let i=0; !river.draw(anchor, mask, moon, 640); ++i) {
      if (i > 300) throw Error("The bank never loaded");
      await new Promise(r => setTimeout(r, 50));
    }
    const canvas = anchor.previousElementSibling;
    const gl = canvas.getContext("webgl2");
    function sample(width, camera, angle, seconds) {
      if (!river.draw(anchor, mask, angle, width, { camera, seconds })) throw Error("No glints");
      if (canvas.width !== width) throw Error("This check needs hardware WebGL2");
      // readPixels starts at the bottom. Only the lower half is water.
      const height = width*5/16;
      const out = new Uint8Array(width*height*4);
      gl.readPixels(0,0,width,height,gl.RGBA,gl.UNSIGNED_BYTE,out);
      if (gl.getError() !== gl.NO_ERROR) throw Error("Could not read the reflection");
      return out;
    }

    const answer = [];
    for (const [camera, heading, seconds] of [
      [{x:1820, y:3104, h:41}, moon, .25],
      [{x:1512, y:1745, h:81}, moon+.44, 17.61],
      [{x:951, y:-240, h:41}, moon-.38, 104.8],
    ]) {
      const fine = sample(3840,camera,heading,seconds);
      const coarse = sample(640,camera,heading,seconds);
      let total = 0, sum = 0, loss = 0, errors = 0, worst = 0;
      for (let y=0; y<200; ++y) for (let x=0; x<640; ++x) {
        let mean = 0;
        for (let j=6*y; j<6*y+6; j++) for (let i=6*x; i<6*x+6; i++)
          mean += fine[4*(j*3840+i)]/36;
        if (mean < 4) continue;
        const difference = coarse[4*(y*640+x)] - mean;
        total++;
        sum += mean;
        loss += difference;
        errors += difference*difference;
        worst = Math.max(worst, Math.abs(difference));
      }
      answer.push({total, mean:sum/total, bias:loss/total, rms:Math.sqrt(errors/total), worst});
    }
    return answer;
  });
  console.table(results);
  for (const {total,mean,bias,rms,worst} of results) {
    assert(total > 18000 && mean > 30, "Expected a moon path on the water");
    assert(Math.abs(bias)<.15 && rms<.85 && worst<25, "Reflection lost detail or brightness");
  }
} finally {
  await browser.close();
}
