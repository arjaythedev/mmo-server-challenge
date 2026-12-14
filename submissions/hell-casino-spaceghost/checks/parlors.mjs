// Walk to each kind of furniture from the register and settle against the real rack.
import assert from "node:assert/strict";
const {chromium} = await import(process.env.PLAYWRIGHT_MODULE || "playwright-core");
const [base] = process.argv.slice(2);
const browser = await chromium.launch({executablePath:process.env.CHROME_BIN,
  args:["--no-proxy-server","--disable-webgpu","--enable-unsafe-swiftshader"]});
try {
  const page = await browser.newPage({viewport:{width:960,height:600}});
  const errors = [];
  page.on("pageerror",e=>errors.push(e.message));
  await page.addInitScript(() => Object.defineProperty(navigator, "share", {value: async invite => { window.capturedInvite = invite.url; }}));
  await page.goto(new URL("?renderer=classic&name=Dealer",base).href);
  await page.locator("#boardPacket").click();
  await page.waitForFunction(()=>document.querySelector("#bank").textContent==="100");
  for (const [kind,title,parlor] of [["slots","River Bells",0],["roulette","Single-zero roulette",0],["dice","Over and Under",1],["war","High Card",1]]) {
    await page.locator("#directory").click();
    if (!await page.locator("#parlorRoutes").evaluate(el=>el.open)) await page.locator("#parlorRoutes summary").click();
    await page.locator("#parlorRoutes section").nth(parlor).getByRole("button",{name:title,exact:true}).click();
    const seat = page.locator("#parlorSign");
    await page.waitForFunction(title => {
      const sign=document.querySelector("#parlorSign");
      return !sign.hidden && sign.textContent.startsWith(title);
    },title,{timeout:45000});
    await page.keyboard.press("e");
    await page.locator("#parlorSeat[open]").waitFor();
    assert.equal(await page.locator("#parlorTitle").textContent(),title);
    assert(await page.locator("#ringHud").isHidden());
    const before = +(await page.locator("#bank").textContent());
    await page.locator("#parlorPlay").click();
    await page.waitForFunction(()=>document.querySelector("#parlorResult").textContent.length);
    assert.match(await page.locator("#parlorResult").textContent(), / — /, kind);
    const round = await page.locator("#parlorResult").textContent();
    const gross = /([0-9]+) chips returned/.exec(round);
    const expected = before-1+(gross ? +gross[1] : +round.includes("Chip returned"));
    await page.waitForFunction(n=>+document.querySelector("#bank").textContent===n && +document.querySelector("#parlorRack").textContent===n,expected);
    console.log(kind, round, before, "->", expected);
    await page.getByRole("button",{name:"Stand up from the parlor"}).click();
  }
  await page.locator("#directory").click();
  await page.locator("#shareRoom").click();
  const invite = new URL(await page.evaluate(()=>window.capturedInvite));
  assert.equal(invite.searchParams.get("room"),new URL(page.url()).searchParams.get("room"));
  assert(!invite.searchParams.has("name") && !invite.searchParams.has("renderer"));
  assert.deepEqual(errors,[]);
} finally { await browser.close(); }
