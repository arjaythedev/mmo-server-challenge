import { soundEnabled } from "./saloon-sound.js";
import { startDeck, cancelDeck } from "./lantern/boarding.js";

const $ = (id) => document.getElementById(id);
const title = $("titleScreen"),
  voyage = $("voyage"),
  reel = $("attractReel"),
  board = $("boardPacket");
const pages = {
  main: $("mainList"),
  options: $("optionsMenu"),
  guide: $("titleGuide"),
};
const motion = $("demoSetting"),
  splats = $("splatSetting"),
  reduced = matchMedia("(prefers-reduced-motion: reduce)");
const sounds = {};
reel.muted = true;
let page = "main",
  playing = false,
  loading = false,
  reloadToBoard = false,
  idleTimer,
  motionChoice = null,
  splatChoice = null,
  loadedReel = false;
const autoMotion = () => !reduced.matches && !navigator.connection?.saveData;
try {
  motionChoice = localStorage.getItem("hellcasino-menu-demo");
  splatChoice = localStorage.getItem("hellcasino-splats");
} catch {}
// Offer full detail on the first desktop visit without probing a GPU
// or downloading any game assets on the title screen.
const wide = matchMedia("(min-width: 1024px) and (pointer: fine)");
splats.checked = splatChoice === null
  ? wide.matches && !navigator.connection?.saveData
  : splatChoice === "4k";
motion.checked = motionChoice === null ? autoMotion() : motionChoice === "on";
function clack(name) {
  if (!soundEnabled() || !navigator.userActivation?.hasBeenActive) return;
  const sound = (sounds[name] ||= new Audio(
    new URL("art/menu/" + name + ".wav", import.meta.url),
  ));
  sound.volume = name === "move" ? 0.16 : 0.23;
  sound.currentTime = 0;
  sound.play().catch(() => {});
}
function rememberView(view) {
  try {
    sessionStorage.setItem("hellcasino-view", view);
  } catch {}
}
function clearIdle() {
  clearTimeout(idleTimer);
  idleTimer = null;
}
function resetIdle() {
  clearIdle();
  if (
    !title.hidden &&
    page === "main" &&
    !playing &&
    !loading &&
    !document.hidden &&
    motion.checked &&
    !reel.paused
  ) {
    idleTimer = setTimeout(() => {
      idleTimer = null;
      if (document.hasFocus() && !reel.paused && !reel.error) openPage("demo");
    }, 20000);
  }
}
function syncReel() {
  if (loading || title.hidden || document.hidden || (page !== "demo" && !motion.checked)) {
    reel.pause();
    clearIdle();
    // Give the first deck tiles priority over the rest of the tour. A
    // paused video can otherwise keep downloading while the game loads.
    if (loadedReel && (loading || title.hidden)) {
      for (const source of reel.querySelectorAll("source"))
        source.removeAttribute("src");
      reel.load();
      loadedReel = false;
    }
    return;
  }
  if (!loadedReel) {
    for (const source of reel.querySelectorAll("source"))
      source.src = source.dataset.src;
    reel.load();
    loadedReel = true;
  }
  reel.play().catch((err) => {
    if (
      page === "demo" &&
      !title.hidden &&
      !document.hidden &&
      err.name !== "AbortError"
    ) {
      $("boardingNote").textContent =
        "The demo could not play. Return to the menu to board.";
    }
  });
}
function rows() {
  return [...pages[page].querySelectorAll("button:enabled,input:enabled,a[href]")];
}
function select(control, focus = true) {
  if (!control) return;
  const item = control.closest(".menuItem"),
    panel = pages[page];
  if (!item || !panel?.contains(item)) return;
  if (!item.classList.contains("selected")) {
    panel.querySelector(".selected")?.classList.remove("selected");
    item.classList.add("selected");
  }
  if (focus && document.activeElement !== control)
    control.focus({ preventScroll: true });
}
function openPage(next, preferred) {
  page = next;
  title.dataset.page = next;
  for (const [name, panel] of Object.entries(pages))
    panel.hidden = name !== next;
  $("menuFrame").hidden = next === "demo";
  $("demoReturn").hidden = next !== "demo";
  $("menuKeys").hidden = next !== "main";
  $("menuKeys").querySelector("span").textContent = playing ? "Resume" : "Demo";
  $("boardingNote").textContent = "";
  if (next === "demo") $("demoReturn").focus({ preventScroll: true });
  else select(preferred || rows()[0]);
  syncReel();
  resetIdle();
}
function back() {
  clack("choose");
  openPage(
    "main",
    page === "options"
      ? $("menuOptions")
      : page === "guide"
        ? $("menuGuide")
        : $("watchDemo"),
  );
}
function openTitle() {
  if (!playing || loading || document.querySelector("#voyage dialog[open]"))
    return;
  window.dispatchEvent(new Event("blur"));
  voyage.hidden = true;
  title.hidden = false;
  rememberView("menu");
  openPage("main", board);
}
// The title and film only use style.css. Move each other sheet into the
// head once, alongside engine startup, before revealing the game controls.
function dressDeck() {
  const sheets = $("deckStyles").content.querySelectorAll("link");
  return Promise.all(Array.from(sheets, sheet => new Promise((resolve, reject) => {
    sheet.onload = resolve;
    sheet.onerror = () => {
      // Keep cascade order on retry, even when the later sheets loaded first.
      const retry = sheet.cloneNode();
      retry.onload = resolve;
      retry.onerror = () => reject(new Error("Could not load " + retry.href));
      sheet.replaceWith(retry);
    };
    document.head.append(sheet);
  })));
}
async function embark() {
  if (loading) return;
  loading = true;
  syncReel();
  for (const button of pages.main.querySelectorAll("button"))
    button.disabled = true;
  $("boardingNote").textContent = playing ? "" : "Opening the gangway…";
  try {
    if (!playing) {
      startDeck();
      const [game, world, doom] = await Promise.all([
        import("./game.js"),
        import("./world.js"),
        import("./doom/resources.js").then(m => m.loadDoom()),
        dressDeck(),
      ]);
      await game.enterPacket(world.createWorld, doom);
      playing = true;
    }
    board.querySelector(".menuPatch").className = "menuPatch resume";
    board.querySelector(".sr").textContent = "Resume Game";
    board.dataset.key = "r";
    $("menuGuide").dataset.key = "t";
    title.hidden = true;
    voyage.hidden = false;
    rememberView("promenade");
    $("scene").focus({ preventScroll: true });
  } catch (error) {
    cancelDeck();
    reloadToBoard = true;
    rememberView("menu");
    $("boardingNote").textContent =
      "The gangway could not open. Choose New Game to try again.";
    console.error(error);
  } finally {
    loading = false;
    if (!title.hidden) syncReel();
    for (const button of pages.main.querySelectorAll("button"))
      button.disabled = false;
    if (!title.hidden) {
      select(board);
      resetIdle();
    }
  }
}
board.onclick = () => {
  clack("choose");
  if (reloadToBoard) {
    // A failed module evaluation stays cached for the life of the document.
    rememberView("promenade");
    location.reload();
    return;
  }
  embark();
};
$("menuOptions").onclick = () => {
  clack("choose");
  openPage("options");
};
$("menuGuide").onclick = () => {
  clack("choose");
  openPage("guide", pages.guide.querySelector(".menuBack"));
};
$("watchDemo").onclick = () => {
  clack("choose");
  openPage("demo");
};
$("demoReturn").onclick = back;
$("openMenu").onclick = openTitle;
for (const button of title.querySelectorAll(".menuBack")) button.onclick = back;
splats.onchange = () => {
  try {
    localStorage.setItem("hellcasino-splats", splats.checked ? "4k" : "auto");
  } catch {}
  resetIdle();
};
motion.onchange = () => {
  motionChoice = motion.checked ? "on" : "off";
  try {
    localStorage.setItem("hellcasino-menu-demo", motionChoice);
  } catch {}
  syncReel();
  resetIdle();
};
reduced.addEventListener("change", () => {
  if (motionChoice === null) {
    motion.checked = autoMotion();
    syncReel();
    resetIdle();
  }
});
title.addEventListener("focusin", (e) => {
  select(e.target, false);
  resetIdle();
});
title.addEventListener("pointermove", (e) => {
  resetIdle();
  if (e.pointerType !== "mouse" || page === "demo") return;
  const item = e.target.closest(".menuItem");
  if (item) select(item.matches("button,a") ? item : item.querySelector("input"));
});
// Resuming playback after a network stall is not user activity. Leave
// a running countdown alone, including when the tour loops.
reel.addEventListener("playing", () => {
  if (!idleTimer) resetIdle();
});
window.addEventListener("focus", resetIdle);
document.addEventListener("visibilitychange", () => {
  syncReel();
  resetIdle();
});
document.addEventListener("keydown", (e) => {
  if (e.ctrlKey || e.altKey || e.metaKey) return;
  if (title.hidden) {
    if (e.key === "Escape" && document.pointerLockElement) {
      document.exitPointerLock();
      e.preventDefault();
      return;
    }
    if (e.key === "Escape" && !document.querySelector("#voyage dialog[open]")) {
      e.preventDefault();
      openTitle();
    }
    return;
  }
  if (loading) return;
  resetIdle();
  if (page === "demo") {
    if (!["Shift", "Control", "Alt", "Meta"].includes(e.key)) {
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) back();
    }
    return;
  }
  if (e.key === "Escape") {
    e.preventDefault();
    e.stopPropagation();
    if (e.repeat) return;
    if (page !== "main") back();
    else if (playing) embark();
    else openPage("demo");
    return;
  }
  const choices = rows(),
    current = choices.indexOf(document.activeElement);
  if (["ArrowUp", "ArrowDown", "Home", "End"].includes(e.key)) {
    e.preventDefault();
    e.stopPropagation();
    clack("move");
    const i =
      e.key === "Home"
        ? 0
        : e.key === "End"
          ? choices.length - 1
          : (Math.max(0, current) +
              (e.key === "ArrowUp" ? -1 : 1) +
              choices.length) %
            choices.length;
    select(choices[i]);
    return;
  }
  if (
    page === "options" &&
    document.activeElement?.type === "checkbox" &&
    ["ArrowLeft", "ArrowRight", "Enter"].includes(e.key)
  ) {
    e.preventDefault();
    e.stopPropagation();
    if (!e.repeat) document.activeElement.click();
    return;
  }
  if (e.key === "Enter" && current < 0) {
    e.preventDefault();
    choices[0]?.click();
    return;
  }
  if (page === "main" && e.key.length === 1) {
    const item = choices.find((b) => b.dataset.key === e.key.toLowerCase());
    if (item) {
      e.preventDefault();
      select(item);
      clack("move");
    }
  }
});
let restore = false;
try {
  restore =
    performance.getEntriesByType("navigation")[0]?.type === "reload" &&
    sessionStorage.getItem("hellcasino-view") === "promenade";
} catch {}
if (restore) embark();
else openPage("main");
