import { soundEnabled } from "./saloon-sound.js";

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
  reduced = matchMedia("(prefers-reduced-motion: reduce)");
const sounds = {};
reel.muted = true;
let page = "main",
  playing = false,
  loading = false,
  reloadToBoard = false,
  idleTimer,
  motionChoice = null,
  loadedReel = false;
const autoMotion = () => !reduced.matches && !navigator.connection?.saveData;
try {
  motionChoice = localStorage.getItem("hellcasino-menu-demo");
} catch {}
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
function resetIdle() {
  clearTimeout(idleTimer);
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
      if (document.hasFocus()) openPage("demo");
    }, 20000);
  }
}
function syncReel() {
  if (title.hidden || document.hidden || (page !== "demo" && !motion.checked)) {
    reel.pause();
    clearTimeout(idleTimer);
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
  return [...pages[page].querySelectorAll("button:enabled,input:enabled")];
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
async function embark() {
  if (loading) return;
  loading = true;
  clearTimeout(idleTimer);
  for (const button of pages.main.querySelectorAll("button"))
    button.disabled = true;
  $("boardingNote").textContent = playing ? "" : "Opening the gangway…";
  try {
    const game = await import("./game.js");
    await game.enterPacket();
    playing = true;
    board.querySelector(".menuPatch").className = "menuPatch resume";
    board.querySelector(".sr").textContent = "Resume Game";
    board.dataset.key = "r";
    $("menuGuide").dataset.key = "t";
    title.hidden = true;
    voyage.hidden = false;
    syncReel();
    rememberView("promenade");
    $("scene").focus({ preventScroll: true });
  } catch (error) {
    reloadToBoard = true;
    rememberView("menu");
    $("boardingNote").textContent =
      "The gangway could not open. Choose New Game to try again.";
    console.error(error);
  } finally {
    loading = false;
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
  openPage("guide");
};
$("watchDemo").onclick = () => {
  clack("choose");
  openPage("demo");
};
$("demoReturn").onclick = back;
$("openMenu").onclick = openTitle;
for (const button of title.querySelectorAll(".menuBack")) button.onclick = back;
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
  if (item) select(item.matches("button") ? item : item.querySelector("input"));
});
reel.addEventListener("playing", resetIdle);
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
