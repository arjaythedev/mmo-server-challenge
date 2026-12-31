// Two browsers physically cross the fold, reunite there and walk back. The same tip protocol serves the staff.
import assert from "node:assert/strict";
const { chromium } = await import(
  process.env.PLAYWRIGHT_MODULE || "playwright-core"
);
const b = await chromium.launch({
  executablePath: process.env.CHROME_BIN,
  headless: true,
  args: ["--no-proxy-server"],
});
const url = new URL(process.argv[2]);
url.searchParams.set("renderer", "classic");
url.searchParams.set(
  "room",
  "salon-" + (10000 + Math.floor(Math.random() * 50000)),
);
async function board() {
  const p = await b.newPage({ viewport: { width: 800, height: 540 } });
  p.on("crash", () => console.error("Chromium crashed", p.url()));
  let lastError = "";
  p.on("pageerror", (e) => {
    if (e.message !== lastError) console.error(e.message);
    lastError = e.message;
  });
  p.on("console", (m) => {
    if (m.type() === "error") console.error(m.text().slice(0, 250));
  });
  await p.addInitScript(() => {
    document.addEventListener("world:floor", ({ detail: d }) => {
      if (!d.self) return;
      const a = d.project(d.self, d.self);
      window.pose = {
        x: a.x * 50,
        y: -a.z * 50,
        layer: d.layer,
        guided: d.guided,
        peers: d.people.size - 1,
      };
    });
    document.addEventListener(
      "world:heading",
      (e) => (window.yaw = e.detail.yaw),
    );
  });
  await p.goto(url.href);
  await p.locator("#boardPacket").click();
  await p.waitForFunction(
    () =>
      window.pose &&
      ["Lobby online", "Challenge world"].includes(
        document.querySelector("#floorStatus").textContent,
      ),
  );
  return p;
}
async function walk(p, label) {
  await p.bringToFront();
  await p.locator("#directory").click();
  await p
    .locator("#deckRoutes button")
    .filter({ hasText: label })
    .first()
    .click();
}
async function reached(p, layer, peers) {
  console.log("Walking", layer, peers, await p.evaluate(() => window.pose));
  await p.waitForFunction(
    ([l, n]) => window.pose.layer === l && window.pose.peers === n,
    [layer, peers],
    { timeout: 55000, polling: 100 },
  );
}
try {
  const a = await board();
  const gateway =
    (await a.locator("#floorStatus").innerText()) === "Lobby online";
  const c = gateway ? await board() : null;
  if (gateway) await reached(a, 0, 1);
  await walk(a, "Purser’s bell");
  await a.waitForFunction(
    () => !window.pose.guided && Math.hypot(window.pose.x, window.pose.y - 480) < 55,
    null,
    { timeout: 25000 },
  );
  await a.waitForTimeout(500);
  const { angle, yaw } = await a.evaluate(() => ({
    angle: Math.atan2(80 - window.pose.x, 480 - window.pose.y),
    yaw: window.yaw,
  }));
  const delta = Math.atan2(Math.sin(angle - yaw), Math.cos(angle - yaw));
  // The first mouse click now captures the pointer. Use the keyboard
  // turns and the aimed tip button so this works across two browser tabs.
  for (let i = 0; i < Math.round(Math.abs(delta) / .24); ++i)
    await a.keyboard.press(delta < 0 ? "q" : "x");
  await a.locator("#pop").click();
  await a
    .getByText("Baptiste accepts your tip. “Your key, sugar. Still warm.”", {
      exact: true,
    })
    .waitFor();
  assert.equal(await a.locator("#bank").innerText(), "100");
  if (gateway) {
    await walk(a, "The grand stair");
    await reached(a, 1, 0);
    await reached(c, 0, 0);
    await walk(c, "The grand stair");
    await reached(c, 1, 1);
    await reached(a, 1, 1);
    assert.equal(
      await a.locator("#locationName").textContent(),
      "Between II and III",
    );
    await walk(a, "The return stair");
    await reached(a, 0, 0);
    await walk(c, "The return stair");
    await reached(c, 0, 1);
    await reached(a, 0, 1);
    console.log(
      "The purser received a coin. Both passengers crossed the grand stair into the same landing, disappeared across the fold and met again on the return.",
    );
  } else
    console.log(
      "The purser received an aimed coin over the official challenge bridge. The passenger kept all 100 chips.",
    );
} finally {
  await b.close();
}
