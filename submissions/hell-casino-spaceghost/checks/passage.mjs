// Walk a complete charter through the public controls and redeem its favor in real Nelua table state.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
const { chromium } = await import(
  process.env.PLAYWRIGHT_MODULE || "playwright-core"
);
const [base, photos] = process.argv.slice(2);
if (!base)
  throw Error("Supply a game URL and an optional screenshot directory.");
const url = new URL(base);
url.searchParams.set("renderer", "classic");
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN,
  headless: true,
  args: ["--no-proxy-server", "--disable-dev-shm-usage"],
});
const page = await browser.newPage({ viewport: { width: 900, height: 600 } });
page.on("pageerror", (e) => console.error(e.message));
await page.addInitScript(() => {
  document.addEventListener("world:floor", ({ detail: d }) => {
    if (!d.self) return;
    const p = d.project(d.self, d.self);
    window.doomLocation = {
      x: Math.round(p.x * 50),
      y: Math.round(-p.z * 50),
      walking: d.guided,
    };
  });
});
async function photo(name) {
  if (photos)
    await page.screenshot({
      path: photos + "/" + name + ".jpg",
      type: "jpeg",
      quality: 91,
    });
}
async function walk(label) {
  await page.locator("#directory").click();
  await page
    .locator("#deckRoutes button")
    .filter({ hasText: label })
    .first()
    .click();
  try {
    await page.waitForFunction(
      (label) => {
        const b = document.querySelector("#inspect");
        return (
          !window.doomLocation.walking && !b.hidden &&
          (b.textContent.includes(label) ||
            (label === "Purser’s bell" && b.textContent.includes("purser")) ||
            (label === "Cabin Zero" && b.textContent.includes("trunk")))
        );
      },
      label,
      { timeout: 70000, polling: 100 },
    );
  } catch (e) {
    console.error(
      "Missed",
      label,
      await page.evaluate(() => [
        window.doomLocation,
        document.querySelector("#locationName").textContent,
        document.querySelector("#passageState").textContent,
      ]),
    );
    throw e;
  }
  console.log("Reached", label, await page.evaluate(() => window.doomLocation));
}
try {
  if (photos) await mkdir(photos, { recursive: true });
  await page.goto(url.href, { waitUntil: "domcontentloaded" });
  await page.locator("#boardPacket").click();
  await page.waitForFunction(
    () =>
      window.doomLocation &&
      document.querySelector("#pop:enabled") &&
      +document.querySelector("#scene").dataset.frames > 4,
  );
  await photo("grand-cabin");
  await walk("Purser’s bell");
  await page.keyboard.press("e");
  await page
    .getByRole("button", { name: "Accept the midnight passage" })
    .click();
  await page.getByText("0/3 seals · 4 lamp oil", { exact: true }).waitFor();
  for (let i = 0; i < 3; i++) {
    await page.locator("#directory").click();
    const name = (
      await page
        .locator("#deckRoutes button")
        .filter({ hasText: "expecting you" })
        .first()
        .textContent()
    ).split(" · ")[0];
    await page.locator("#register .close").click();
    await walk(name);
    await photo("stop-" + i);
    await page.keyboard.press("e");
    await page.getByRole("button", { name: "Sign the book" }).click();
    if (i < 2)
      await page
        .getByText(i + 1 + "/3 seals · " + (3 - i) + " lamp oil", {
          exact: true,
        })
        .waitFor();
  }
  await page.getByText(/Cabin Zero key/).waitFor();
  await walk("Cabin Zero");
  await page.keyboard.press("e");
  await page.getByRole("button", { name: "Take the signet ring" }).click();
  await page
    .getByText("Signet ring · next house game", { exact: true })
    .waitFor();
  await page.locator("#directory").click();
  await page.getByRole("button", { name: "Walk to Hold’em Keep" }).click();
  await page.locator("#sit:visible").waitFor({ timeout: 70000 });
  await page.locator("#sit").click();
  await page.locator("#solo").click();
  await page
    .getByText("Your house favor is in play.", { exact: true })
    .waitFor();
  await page.waitForFunction(() =>
    document
      .querySelector("#matchInfo")
      .textContent.includes("Playing the house"),
  );
  assert.equal(await page.locator("#bank").innerText(), "75");
  console.log(
    "Three seals, cabin key, silver signet redemption and first house deal passed.",
  );
} finally {
  await browser.close();
}
