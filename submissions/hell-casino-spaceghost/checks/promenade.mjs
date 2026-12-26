// Optional browser check. Install playwright-core and set CHROME_BIN to a Chromium executable.
import assert from "node:assert/strict";
const { chromium } = await import(
  process.env.PLAYWRIGHT_MODULE || "playwright-core"
);
const urls = process.argv.slice(2);
if (!urls.length) throw Error("Pass a challenge or WebRTC browser URL.");
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN,
  headless: true,
  args: [
    "--enable-unsafe-swiftshader",
    "--disable-dev-shm-usage",
    "--no-proxy-server",
  ],
});
async function board(url, name) {
  const page = await browser.newPage({ viewport: { width: 720, height: 480 } });
  page.on("pageerror", (error) => console.error("Client error", String(error)));
  page.on("crash", () =>
    console.error("Chromium renderer crashed", page.url()),
  );
  await page.addInitScript(() => {
    // Network clocks run normally. Limit software render work in a two-browser check.
    const animate = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (callback) =>
      animate((now) => setTimeout(() => callback(performance.now()), 85));
    // Observe the real browser transports while leaving game messages untouched.
    window.gameTraffic = { aims: [], uses: 0, moves: 0, deals: 0, joins: 0 };
    document.addEventListener("world:floor", ({ detail }) => {
      window.floorIdentity = detail.own;
      window.lastFloorPosition = detail.self;
      const peer = detail.people.get(window.companion);
      if (peer && Number.isFinite(peer.x) && detail.self) {
        const a = detail.project(detail.self, detail.self),
          b = detail.project(peer, detail.self);
        window.tipHeading = Math.atan2(b.x - a.x, a.z - b.z);
      }
    });
    document.addEventListener(
      "world:heading",
      (e) => (window.facing = e.detail.yaw),
    );
    const Socket = window.WebSocket;
    window.WebSocket = class extends Socket {
      constructor(...args) {
        super(...args);
        window.gameTraffic.joins++;
        let pending = new Uint8Array();
        this.addEventListener("message", ({ data }) => {
          const incoming = new Uint8Array(data);
          const bytes = new Uint8Array(pending.length + incoming.length);
          bytes.set(pending);
          bytes.set(incoming, pending.length);
          const view = new DataView(bytes.buffer);
          let i = 0;
          while (i + 3 <= bytes.length) {
            const n = view.getUint16(i, true);
            if (i + n + 2 > bytes.length) break;
            if (bytes[i + 2] === 0xa2) window.gameTraffic.deals++;
            i += n + 2;
          }
          pending = bytes.slice(i);
        });
      }
      send(bytes) {
        const view = new DataView(bytes);
        for (
          let i = 0;
          i + 3 <= view.byteLength;
          i += 2 + view.getUint16(i, true)
        ) {
          const op = view.getUint8(i + 2);
          if (op === 0xa4)
            window.gameTraffic.aims.push(view.getUint32(i + 3, true));
          if (op === 3) window.gameTraffic.uses++;
          if (op === 2) window.gameTraffic.moves++;
        }
        return super.send(bytes);
      }
    };
    const Peer = window.RTCPeerConnection;
    window.RTCPeerConnection = class extends Peer {
      createDataChannel(...args) {
        const dc = super.createDataChannel(...args);
        if (args[0] === "lobby-v1") window.lobbyChannel = dc;
        if (args[0] === "chat-v1") window.speechChannel = dc;
        return dc;
      }
    };
  });
  const link = new URL(url);
  link.searchParams.set("name", name);
  await page.goto(link.toString(), { waitUntil: "domcontentloaded" });
  await page.locator("#boardPacket").click();
  await page.locator("#scene[data-renderer]").waitFor({ timeout: 40000 });
  assert.equal(await page.locator("form").count(), 0);
  await page.waitForFunction(
    () => document.querySelector("#status").textContent === "Aboard",
  );
  await page.locator("#pop:enabled").waitFor({ timeout: 25000 });
  return page;
}
async function say(page, text) {
  await page.bringToFront();
  await page.keyboard.press("t");
  await page.keyboard.type("werqvf");
  assert.equal(await page.locator("#chatInput").inputValue(), "werqvf");
  assert.equal(await page.locator("dialog[open]").count(), 0);
  await page.locator("#chatInput").fill(text);
  await page.keyboard.press("Enter");
  await page.waitForFunction((t) => document.querySelector("#chatLog").textContent.includes(t), text);
  await page.keyboard.press("Escape");
  assert.equal(await page.locator("#voyage").isVisible(), true);
  assert.equal(await page.locator("#chatInput").isVisible(), false);
}
async function heard(page, text, from) {
  await page.waitForFunction((t) => document.querySelector("#chatLog").textContent.includes(t), text);
  const row = page.locator("#chatLog p").filter({ hasText: text });
  assert.equal(await row.locator("strong").innerText(), from);
  assert.equal(await row.locator("img, b").count(), 0);
}
try {
  for (const base of urls) {
    const url = new URL(base);
    url.searchParams.set("room", "pop-check-" + Date.now().toString(36));
    let a = await board(url, "Belle");
    const b = await board(url, "Jules");
    if (
      (await a.locator("#floorStatus").innerText()) === "Challenge world" &&
      (await a.locator("#roomNo").innerText()) !==
        (await b.locator("#roomNo").innerText())
    ) {
      // A live challenge server can place these joins on opposite ends of a 12-person boarding group.
      await a.close();
      a = await board(url, "Belle");
    }
    console.log(
      "Boarded",
      await a.locator("#floorStatus").innerText(),
      await a.locator("#roomNo").innerText(),
      await b.locator("#roomNo").innerText(),
    );
    try {
      for (const p of [a, b])
        await p.waitForFunction(
          () => parseInt(document.querySelector("#guests").textContent) >= 2,
        );
      const rtc =
        (await a.locator("#floorStatus").innerText()) === "Lobby online";
      if (rtc) {
        const number = String(120000 + Math.floor(Math.random() * 800000));
        async function passage(p) {
          await p.locator("#directory").dispatchEvent("click");
          for (const d of number)
            await p
              .locator("#digits")
              .getByRole("button", { name: d, exact: true })
              .dispatchEvent("click");
          await p.locator("#goRoom").dispatchEvent("click");
          await p.waitForFunction(
            (n) =>
              new URL(location.href).searchParams.get("room") ===
                "salon-" + n &&
              document.querySelector("#floorStatus").textContent ===
                "Lobby online",
            number,
            { timeout: 25000 },
          );
        }
        await passage(a);
        await a.waitForFunction(() => window.speechChannel?.readyState === "open");
        await a.evaluate(() => {
          window.previousSpeech = window.speechChannel;
          window.previousLobby = window.lobbyChannel;
          window.previousSpeech.close();
        });
        await a.waitForFunction(() => window.speechChannel !== window.previousSpeech &&
          window.speechChannel?.readyState === "open");
        assert.equal(await a.evaluate(() => window.previousLobby === window.lobbyChannel), true);
        await say(a, "Only this annex.");
        await passage(b);
        assert.equal(await b.locator("#chatLog").textContent(), "");
        const roomA = new URL(a.url()).searchParams,
          roomB = new URL(b.url()).searchParams;
        assert.equal(roomA.get("deck"), roomB.get("deck"));
        assert.equal(roomA.get("room"), roomB.get("room"));
        await a.waitForFunction(
          () => parseInt(document.querySelector("#guests").textContent) === 2,
        );
        assert.equal(await a.evaluate(() => window.gameTraffic.joins), 1);
      }
      await say(b, "Bienvenue, chère <b>amie</b> ♦");
      await heard(a, "Bienvenue, chère <b>amie</b> ♦", "Promenade · Jules");
      for (const [p, friend] of [
        [a, b],
        [b, a],
      ]) {
        await p.bringToFront();
        const companion = await friend.evaluate(() => window.floorIdentity);
        await p.evaluate((id) => {
          window.companion = id;
        }, companion);
        await p.waitForFunction(() => Number.isFinite(window.tipHeading));
        const delta = await p.evaluate(() =>
          Math.atan2(
            Math.sin(window.tipHeading - window.facing),
            Math.cos(window.tipHeading - window.facing),
          ),
        );
        const box = await p.locator("#scene").boundingBox();
        await p.mouse.move(box.width / 2, box.height / 2);
        await p.mouse.down();
        await p.mouse.move(box.width / 2 + delta / 0.008, box.height / 2);
        await p.mouse.up();
      }
      // Repeat only until the first lossy event arrives. This also tolerates a lost initial status.
      await a.waitForFunction(
        () => {
          if (
            document
              .querySelector("#popStatus")
              .textContent.startsWith("You tipped")
          )
            return true;
          document.body.dispatchEvent(
            new KeyboardEvent("keydown", { key: "f", bubbles: true }),
          );
          return false;
        },
        null,
        { polling: 450, timeout: 6500 },
      );
      await b.getByText(/tipped you a gold coin/).waitFor({ timeout: 15000 });
      await b.locator("#pop").dispatchEvent("click");
      await a.getByText(/tipped you a gold coin/).waitFor();
      for (const p of [a, b])
        assert.equal(await p.locator("#bank").innerText(), "100");
      for (const p of [a, b]) {
        await p.bringToFront();
        await p.locator("#directory").click();
        await p.getByRole("button", { name: "Walk to Hold’em Keep" }).click();
        try {
          await p.locator("#sit:visible").waitFor({ timeout: 20000 });
        } catch (error) {
          console.error(
            "Waiting at table",
            await p.evaluate(() => ({
              position: window.lastFloorPosition,
              traffic: window.gameTraffic,
              seat: document.querySelector("#seat").hidden,
              feedback: document.querySelector("#feedback").textContent,
              room: document.querySelector("#roomNo").textContent,
              connection: document.querySelector("#floorStatus").textContent,
            })),
          );
          throw error;
        }
      }
      await a.locator("#sit").dispatchEvent("click");
      await a.locator("#solo:visible:enabled").waitFor();
      await a.locator("#solo").dispatchEvent("click");
      await a.locator("#pop:disabled").waitFor({ state: "attached" });
      assert.equal(await a.locator("#popStatus").innerText(), "");
      await b.locator("#pop").dispatchEvent("click");
      await b.waitForTimeout(600);
      assert.equal(await a.locator("#popStatus").innerText(), "");
      assert.equal(await a.locator("#bank").innerText(), "75");
      await say(a, "Private hand.");
      assert.equal(await b.locator("#chatLog").textContent().then(t => t.includes("Private hand.")), false);
      const traffic = await a.evaluate(() => window.gameTraffic);
      assert(traffic.uses > 0);
      if (rtc) {
        assert(traffic.aims.every((id) => id === 0));
        assert.equal(traffic.moves, 0);
        await a.evaluate(() => window.lobbyChannel.close());
        await a.waitForFunction(
          () =>
            document.querySelector("#floorStatus").textContent ===
            "Lobby reconnecting",
        );
      } else {
        assert(traffic.aims.some((id) => id > 0));
        assert(traffic.moves > 0);
      }
      await a.locator("#actions button:enabled").first().dispatchEvent("click");
      await a.waitForFunction(
        (old) => window.gameTraffic.deals > old,
        traffic.deals,
      );
      if (rtc) {
        const expected = new URL(a.url()).searchParams.get("room");
        await a.reload({ waitUntil: "domcontentloaded" });
        await a.waitForFunction(
          () =>
            document.querySelector("#floorStatus").textContent ===
            "Lobby online",
          null,
          { timeout: 30000 },
        );
        assert.equal(new URL(a.url()).searchParams.get("room"), expected);
      }
      console.log(
        base,
        rtc ? "WebRTC" : "Challenge",
        "two-way tips, local and private chat, seated protection and live table decision passed",
      );
    } finally {
      await a.close();
      await b.close();
    }
  }
} finally {
  await browser.close();
}
