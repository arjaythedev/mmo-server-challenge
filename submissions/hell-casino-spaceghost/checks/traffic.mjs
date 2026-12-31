// Pass a local HTML file from traffic.py --html ... --admission ... --paced ... [--udp ...] [--headroom ...]
import assert from "node:assert/strict";
import { gunzipSync } from "node:zlib";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright-core");
const json = await readFile(new URL("../research/scaling/paced.json.gz", import.meta.url));
const { runs } = JSON.parse(gunzipSync(json));
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN, timeout:120000, args:["--disable-gpu","--no-proxy-server"],
});
try {
  const page = await browser.newPage();
  page.setDefaultNavigationTimeout(120000);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.goto(pathToFileURL(process.argv[2]).href);
  assert.deepEqual(errors, []);
  const mode = page.locator("#mode"), rows = page.locator("tbody tr");
  const plot = name => page.locator('[data-plot="' + name + '"]');
  const ms = t => t >= 1e9 ? (t/1e9).toFixed(2)+" s" : (t/1e6).toFixed(1)+" ms";
  for (const [name, pair] of [["clock1", [0,1]], ["clock2", [3,2]]]) {
    await mode.selectOption(name);
    await plot("finish").click();
    const table = await rows.allTextContents();
    for (const [i, run] of pair.entries()) {
      const { report, completion_ns: ends } = runs[run];
      const sorted = ends.slice().sort((a,b) => a-b);
      const values = await rows.nth(i).locator("td").allTextContents();
      assert.deepEqual(values, [String(report.over_50ms), String(report.missed_deadlines),
        ms(sorted[5699]), ms(sorted[5939]), ms(sorted[5999])]);
      await page.locator("[data-peak]").nth(i).click();
      assert.equal(Number(await page.locator("#tick").inputValue()), 1+ends.indexOf(sorted[5999]));
    }
    await page.locator('[data-rate="12.5"]').click();
    assert.deepEqual(await rows.allTextContents(), table);
    await plot("queue").click();
    const limited = await rows.allTextContents();
    await page.locator('[data-rate="40"]').click();
    assert.notDeepEqual(await rows.allTextContents(), limited);
    await plot("cpu").click();
    await plot("finish").click();
    assert.deepEqual(await rows.allTextContents(), table);
    await mode.selectOption("fixed");
    assert.equal(await plot("finish").isVisible(), false);
    assert.equal(await plot("queue").getAttribute("aria-pressed"), "true");
    assert.equal(await page.locator("#budget").isVisible(), false);
  }
  const udp = await mode.locator('option[value="udp1"]').count();
  if (udp) {
    const zipped = await readFile(new URL("../research/scaling/udp-paced.json.gz", import.meta.url));
    const logs = JSON.parse(gunzipSync(zipped)).runs;
    for (const [name, pair] of [
      ["udp1",[7,8]], ["udp2",[10,9]], ["cpus6",[0,2]], ["cpus7a",[1,3]], ["cpus7b",[6,5]],
    ]) {
      await mode.selectOption(name);
      const delay = page.locator("#delay");
      assert.equal(await delay.isVisible(), true);
      for (const [i, index] of pair.entries()) {
        const { report } = logs[index];
        const panel = page.locator(".socket-pair div").nth(i);
        const p = rank => "p"+rank+" "+report["delivery_p"+rank+"_ms"]+" ms";
        assert.equal(await panel.locator("small").textContent(), [50,95,99].map(p).join(" · "));
        assert.equal(await rows.nth(i).locator("td").nth(1).textContent(), String(report.missed_deadlines));
        for (const cut of [1, 100, 2000]) {
          await delay.fill(String(cut));
          const total = report.received_tick_ends;
          const early = Object.entries(report.delivery_histogram_ms)
            .reduce((sum, [t,n]) => sum + (Number(t) <= cut ? n : 0), 0);
          const value = n => n.toLocaleString("en-US");
          assert.equal(await panel.locator("output").textContent(),
            value(total-early)+" of "+value(total)+" ("+(100*(total-early)/total).toFixed(3)+"%)");
        }
      }
      await delay.fill("100");
      const actual = await page.locator("#delivery").textContent();
      const finish = await rows.allTextContents();
      await page.locator('[data-rate="1"]').click();
      assert.equal(await page.locator("#delivery").textContent(), actual);
      assert.deepEqual(await rows.allTextContents(), finish);
      await plot("queue").click();
      const low = await rows.allTextContents();
      await page.locator('[data-rate="2.5"]').click();
      assert.notDeepEqual(await rows.allTextContents(), low);
    }
    await mode.selectOption("clock1");
    assert.equal(await page.locator("#rate").inputValue(), "40");
    assert.equal(await page.locator("#delivery").isVisible(), false);
  }
  const larger = await mode.locator('option[value^="scale"]').count();
  if (larger) {
    const file = new URL("../research/scaling/headroom.json.gz", import.meta.url);
    const sweep = JSON.parse(gunzipSync(await readFile(file)));
    assert.equal(larger, sweep.runs.length);
    for (const run of sweep.runs) {
      const { players } = run.report;
      await mode.selectOption("scale" + players);
      assert.equal(await page.locator("#rate").inputValue(), "40");
      assert.equal(await page.locator("#rate").getAttribute("max"), "100");
      for (const [i, sample] of [runs[2], run].entries()) {
        const values = await rows.nth(i).locator("td").allTextContents();
        const { report, completion_ns: ends } = sample;
        const sorted = ends.slice().sort((a,b) => a-b);
        assert.equal(await rows.nth(i).locator("th").textContent(), report.players.toLocaleString("en-US"));
        assert.deepEqual(values, [String(report.over_50ms), String(report.missed_deadlines),
          ...[5699,5939,5999].map(k => ms(sorted[k]))]);
      }
    }
    await plot("queue").click();
    const full = await rows.allTextContents();
    await page.locator('[data-rate="80"]').click();
    assert.notDeepEqual(await rows.allTextContents(), full);
    await mode.selectOption("clock1");
    assert.equal(await page.locator("#rate").getAttribute("max"), "50");
    assert.equal(await page.locator("#rate").inputValue(), "40");
  }
  let routes = 0;
  for (const choice of await mode.locator("option").evaluateAll(opts => opts.map(o => o.value))) {
    await mode.selectOption(choice);
    const seed = page.locator("#route");
    for (const option of await seed.locator("option").evaluateAll(opts => opts.map(o => o.value))) {
      await seed.selectOption(option);
      assert.equal(await rows.count(), 2);
      assert.doesNotMatch((await rows.allTextContents()).join(" "), /NaN|undefined/);
      ++routes;
    }
  }
  assert.equal(routes, (udp ? 20 : 15) + larger);
  await mode.selectOption("clock1");
  const screens = ["clock1"];
  if (udp) screens.push("cpus7b");
  if (larger) screens.push("scale32000");
  for (const name of screens) {
    await mode.selectOption(name);
    for (const width of [320, 390, 600, 768, 1366]) {
      await page.setViewportSize({width, height:960});
      await page.waitForFunction(() => {
        const canvas = document.getElementById("queue");
        return canvas.width === Math.ceil(canvas.clientWidth * devicePixelRatio);
      });
      assert.equal(await page.evaluate(() => document.body.scrollWidth), width);
    }
  }
  assert.deepEqual(errors, []);
  console.log("All "+routes+" comparisons, queue controls, peak ticks and five widths passed.");
} finally {
  await browser.close();
}
