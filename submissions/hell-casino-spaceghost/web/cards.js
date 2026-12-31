import { useGlass } from "./lantern/boarding.js";

const ranks = [
  "2",
  "3",
  "4",
  "5",
  "6",
  "7",
  "8",
  "9",
  "10",
  "J",
  "Q",
  "K",
  "A",
];
const suits = ["♣", "♦", "♥", "♠"];
const suitNames = ["clubs", "diamonds", "hearts", "spades"];
export function cardName(id) {
  return id === 255
    ? "Face down"
    : ranks[id % 13] + " of " + suitNames[Math.floor(id / 13)];
}
export function mark(id) {
  return ranks[id % 13] + suits[Math.floor(id / 13)];
}
// 304 × 432 portraits of the SH4 meshes. Use one local URL for the
// decode check and the CSS even on bridges which disable the HTTP cache.
let requested = false;
export async function requestPrints() {
  if (requested || !useGlass) return;
  requested = true;
  let url;
  try {
    const response = await fetch(new URL("./lantern/impressions.webp", import.meta.url));
    if (!response.ok) return;
    const image = new Image();
    url = URL.createObjectURL(await response.blob());
    image.src = url;
    await image.decode();
    if (image.naturalWidth !== 7 * 304 || image.naturalHeight !== 8 * 432)
      throw Error("Invalid card sheet");
    // The sheet is in use for the lifetime of this document.
    const root = document.documentElement;
    root.style.setProperty("--impressions", 'url("' + url + '")');
    root.classList.add("illustratedPack");
  } catch {
    if (url) URL.revokeObjectURL(url);
    // Retain the rank, pip layout and court mark.
  }
}

export function cardFan(container, ids) {
  if (ids.length && container.isConnected && !container.closest('#cardCase')) requestPrints();
  const signature = ids.join(",");
  if (container.dataset.hand === signature) return;
  container.dataset.hand = signature;
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i];
    if (container.children[i]?.dataset.card === String(id)) continue;
    const card = document.createElement("span");
    card.dataset.card = id;
    // A hidden card always uses the same compass rose. It has no face.
    const tile = id === 255 ? 52 : id;
    card.style.setProperty("--print-x", (tile % 7) * 100 / 6 + "%");
    card.style.setProperty("--print-y", Math.floor(tile / 7) * 100 / 7 + "%");
    card.className = "playingCard";
    card.setAttribute("role", "img");
    card.setAttribute("aria-label", cardName(id));
    card.style.setProperty("--deal", Math.min(i, 3) * 28 + "ms");
    if (id === 255) {
      card.classList.add("back");
      card.textContent = "⚜";
    } else {
      const s = Math.floor(id / 13);
      if (s === 1 || s === 2) card.classList.add("red");
      const corner = document.createElement("b"),
        pip = document.createElement("i"),
        foot = document.createElement("small");
      corner.textContent = ranks[id % 13];
      corner.dataset.suit = suits[s];
      pip.textContent = suits[s];
      foot.textContent = suits[s];
      const rank=id%13;
      if (rank<9) {
        pip.className="cardPips";
        const patterns=[[2,8],[2,5,8],[1,3,7,9],[1,3,5,7,9],[1,3,4,6,7,9],
          [1,3,4,5,6,7,9],[1,2,3,4,6,7,8,9],[1,2,3,4,5,6,7,8,9],[1,2,3,4,5,6,7,8,9,10]];
        pip.replaceChildren(...patterns[rank].map((spot,j)=>{
          const point=document.createElement("span");
          point.textContent=suits[s];
          if (rank===8) {
            const xs=[22,78,22,78,22,78,22,78,50,50], ys=[10,10,37,37,64,64,91,91,25,77];
            point.style.left=xs[j]+"%";point.style.top=ys[j]+"%";
          } else {
            point.style.left=(20+(spot-1)%3*30)+"%";point.style.top=(12+Math.floor((spot-1)/3)*38)+"%";
          }
          return point;
        }));
      } else {
        pip.className="courtMark";
        pip.dataset.crown=["♞","♛","♚","✦"][rank-9];
      }
      card.append(corner, pip, foot);
    }
    if (container.children[i]) container.children[i].replaceWith(card);
    else container.append(card);
  }
  while (container.children.length > ids.length) container.lastChild.remove();
}
