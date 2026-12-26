// Play the private table through a real bridge. Inspect only this passenger's received snapshots.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
const { chromium } = await import(
  process.env.PLAYWRIGHT_MODULE || "playwright-core"
);
const [target, photos] = process.argv.slice(2);
if (!target)
  throw Error("Supply the game URL and optionally a proof directory.");
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN,
  headless: true,
  args: ["--no-proxy-server", "--disable-dev-shm-usage"],
});
const errors = [];
const address = new URL(target);
address.searchParams.set(
  "room",
  "salon-" + (22000 + Math.floor(Math.random() * 9000)),
);
address.searchParams.set("renderer", "classic");
if (photos) await mkdir(photos, { recursive: true });
async function view(name, mobile = false) {
  const p = await browser.newPage({
    viewport: mobile
      ? { width: 390, height: 844 }
      : { width: 1280, height: 800 },
    deviceScaleFactor: 1,
  });
  p.on("pageerror", (e) => errors.push(e.message));
  await p.addInitScript(() => {
    window.hands = [];
    const Socket = window.WebSocket;
    window.WebSocket = class extends Socket {
      constructor(...args) {
        super(...args);
        let pending = new Uint8Array();
        this.addEventListener("message", ({ data }) => {
          const a = new Uint8Array(data),
            bytes = new Uint8Array(pending.length + a.length);
          bytes.set(pending);
          bytes.set(a, pending.length);
          let i = 0;
          while (i + 3 <= bytes.length) {
            const n = bytes[i] | (bytes[i + 1] << 8);
            if (i + 2 + n > bytes.length) break;
            if (bytes[i + 2] === 0xa9)
              window.hands.push(Array.from(bytes.slice(i + 3, i + 2 + n)));
            i += n + 2;
          }
          pending = bytes.slice(i);
        });
      }
    };
  });
  const url = new URL(address);
  url.searchParams.set("name", name);
  await p.goto(url.href);
  if (photos && !mobile)
    await p.screenshot({
      path: photos + "/boarding.jpg",
      type: "jpeg",
      quality: 90,
    });
  await p.getByRole("button", { name: "New Game" }).click();
  await p.waitForFunction(
    () =>
      +document.getElementById("scene").dataset.frames > 2 &&
      document.querySelector("#pop:enabled"),
  );
  await p.locator("#directory").click();
  await p
    .getByRole("button", { name: "Walk to The Widow’s Twenty-One" })
    .click();
  await p.waitForFunction(
    () =>
      !document.getElementById("seat").hidden &&
      document.getElementById("tableName").textContent.includes("Widow"),
    null,
    { timeout: 35000 },
  );
  const start = Date.now();
  await p.locator("#sit").click();
  await p.locator("#widowActions button").nth(1).waitFor();
  const firstChoiceMs = Date.now() - start;
  const initial = await p.evaluate(() => ({ hand: window.hands.at(-1) }));
  assert.equal(initial.hand.length, 64);
  assert.equal(initial.hand[5], 1);
  assert.equal(initial.hand[6], 5);
  assert.equal(initial.hand[12], 2);
  assert.equal(initial.hand[13], 1);
  assert(initial.hand[28] < 52);
  assert(initial.hand.slice(29, 40).every((c) => c === 255));
  assert.equal(initial.hand[14], 255);
  assert.equal(initial.hand[15], 255);
  assert.equal(await p.locator("#widowHouse .back").count(), 1);
  assert.equal(await p.locator("#widowRack").textContent(), "95 in your rack");
  await p.waitForTimeout(300);
  if (photos)
    await p.screenshot({
      path: photos + (mobile ? "/widow-mobile.jpg" : "/widows-table.jpg"),
      type: "jpeg",
      quality: 90,
    });
  assert(
    await p
      .locator("#widowActions button")
      .last()
      .evaluate((b) => {
        const r = b.getBoundingClientRect();
        return r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth;
      }),
  );
  return { p, firstChoiceMs };
}
async function press(page, selector, shortcut) {
  const count = await page.evaluate(() => window.hands.length);
  if (shortcut) await page.keyboard.press(shortcut);
  else await selector.click();
  await page.waitForFunction((n) => window.hands.length > n, count);
  return page.evaluate(() => window.hands.at(-1));
}
try {
  const { p, firstChoiceMs } = await view("Miss Iris");
  const { p: guest } = await view("Mr Jules", true);
  const occupied = (await guest.evaluate(() => window.hands.at(-1)))[44];
  assert(occupied >= 2);
  assert(
    (await guest.locator("#widowGuests").innerText()).includes("passengers"),
  );
  await press(guest, guest.locator("#widowActions button").first());
  await guest.locator("#widowLeave").click();
  await press(guest, guest.getByRole("button", { name: /Forfeit 5/ }));
  await guest.waitForFunction(
    () => !document.querySelector("#widowTable").open,
  );
  assert.equal(await guest.locator("#bank").textContent(), "95");
  await guest.close();
  let cashed = false,
    lost = false,
    hands = 0;
  for (let i = 0; i < 25 && !(cashed && lost); i++) {
    let state = await p.evaluate(() => window.hands.at(-1));
    if (state[4] >= 3)
      state = await press(p, p.getByRole("button", { name: /Deal again/ }));
    const stakeBefore = state[40];
    state = await press(p, p.locator("#widowActions button").first());
    assert(state[44] >= 1);
    assert.equal(state[13], 1);
    while (state[4] === 1) {
      const score = Number(await p.locator("#widowValue").textContent());
      const button = state[10]
        ? p.locator("#widowActions button").first()
        : p.locator(
            '#widowActions [data-key="' + (score < 16 ? "h" : "s") + '"]',
          );
      state = await press(p, button, state[10] ? "1" : score < 16 ? "h" : "s");
    }
    if (state[4] === 2) {
      state = await press(p, p.getByRole("button", { name: /Bank 10 chips/ }));
      cashed = true;
    }
    if (state[4] === 3) lost = true;
    assert.equal(state[40], stakeBefore + (state[4] === 4 ? state[6] : 0));
    assert.equal(await p.locator("#widowHouse .back").count(), 0);
    hands++;
  }
  assert(cashed && lost, "Exercise a bank and a loss");
  await p
    .getByRole("button", { name: "Walk the promenade", exact: true })
    .click();
  await p.waitForFunction(
    () => +document.querySelector("#scene").dataset.frames > 1,
  );
  await p.locator("#directory").click();
  await p
    .getByRole("button", { name: "Walk to The Widow’s Twenty-One" })
    .click();
  await p.waitForFunction(
    () =>
      !document.querySelector("#seat").hidden &&
      document.querySelector("#tableName").textContent.includes("Widow"),
    null,
    { timeout: 35000 },
  );
  await p.locator("#sit").click();
  await p.locator("#widowActions button").nth(1).waitFor();
  assert.equal(await p.locator("#widowTable").getAttribute("data-phase"), "1");
  assert.deepEqual(errors, []);
  console.log(
    JSON.stringify({
      seatToChoiceMs: firstChoiceMs,
      hands,
      sharedSeats: true,
      bankAndLoss: true,
      physicalSeat: true,
      walkUpSeat: true,
    }),
  );
} finally {
  await browser.close();
}
