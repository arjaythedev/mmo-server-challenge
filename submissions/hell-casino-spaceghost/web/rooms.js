// Numeric addresses survive an empty room. An annex is one physical presence room.
export const landmarks = [
  [1n, "Grand Saloon"],
  [13n, "Mirror Gallery"],
  [404n, "Midnight Landing"],
];
export const themes = [
  {
    name: "Magnolia Saloon",
    felt: 0x226355,
    trim: 0xc49753,
    sky: 0xcb9183,
    water: 0x244b50,
  },
  {
    name: "Cypress Veranda",
    felt: 0x335e58,
    trim: 0xc58d50,
    sky: 0xa6979f,
    water: 0x234750,
  },
  {
    name: "Velvet Arcade",
    felt: 0x704553,
    trim: 0xd4a561,
    sky: 0xa87d92,
    water: 0x303c51,
  },
  {
    name: "Lantern Hall",
    felt: 0x35586a,
    trim: 0xc59b62,
    sky: 0xa99aa7,
    water: 0x254650,
  },
];
export const MAX_ROOM = 999999999999999999n;
// Walking north or south crosses a row of the scored world's 25 × 25 salons.
export function hasStair(number, north, separate) {
  return separate || (north ? number > 25n : number <= 600n);
}
export function numberOf(key) {
  return /^salon-[1-9][0-9]{0,17}$/.test(key) ? BigInt(key.slice(6)) : 1n;
}
export function address(number) {
  return "salon-" + number;
}
export function describe(number) {
  const variant = Number((number - 1n) % 4n);
  return {
    ...themes[variant],
    variant,
    number,
    name: landmarks.find(([n]) => n === number)?.[1] || themes[variant].name,
  };
}
export function doors(number, challenge) {
  const max = challenge ? 625n : MAX_ROOM;
  const next = number === max ? 1n : number + 1n;
  // A paired door always takes you back even at the last, incomplete block.
  const pair = ((number - 1n) ^ 13n) + 1n;
  return [next, pair <= max ? pair : number];
}
export function routeFromURL() {
  const q = new URLSearchParams(location.search);
  const key = q.get("room") ?? "salon-1";
  return {
    layer: /^-?\d{1,10}$/.test(q.get("passage") || "")
      ? Number(q.get("passage")) | 0
      : 0,
    key: /^[a-z0-9-]{1,32}$/.test(key) ? key : "salon-1",
    deck: /^\d{1,6}$/.test(q.get("deck") || "") ? Number(q.get("deck")) : 0,
    gateway: /^\d{1,4}$/.test(q.get("gate") || "")
      ? Number(q.get("gate"))
      : null,
  };
}
