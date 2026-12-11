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
export function cardFan(container, ids) {
  const signature = ids.join(",");
  if (container.dataset.hand === signature) return;
  container.dataset.hand = signature;
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i];
    if (container.children[i]?.dataset.card === String(id)) continue;
    const card = document.createElement("span");
    card.dataset.card = id;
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
      pip.textContent = suits[s];
      foot.textContent = suits[s];
      card.append(corner, pip, foot);
    }
    if (container.children[i]) container.children[i].replaceWith(card);
    else container.append(card);
  }
  while (container.children.length > ids.length) container.lastChild.remove();
}
