// Each v1 salon spans 400 protocol units. Preserve human scale at the tables and unfold the outer decks.
function stretch(value, rate, outer) {
  const d = Math.abs(value);
  return (
    Math.sign(value) *
    (d <= 80 ? d * rate : 80 * rate + ((d - 80) * (outer - 80 * rate)) / 120)
  );
}
function unstretch(value, rate, outer) {
  const d = Math.abs(value);
  return (
    Math.sign(value) *
    (d <= 80 * rate
      ? d / rate
      : 80 + ((d - 80 * rate) * 120) / (outer - 80 * rate))
  );
}
export function toMap(p, c, rtc) {
  const dx = p.x - c.x,
    dy = p.y - c.y;
  return rtc
    ? { x: 2 * dx, y: -165 - 2 * dy }
    : {
        x: stretch(dx, 5.65, 2700),
        y: -165 - stretch(dy, 2.2, dy < 0 ? 3909 : 3579),
      };
}
export function fromMap(p, c, rtc) {
  const dy = -165 - p.y;
  return rtc
    ? { x: c.x + p.x / 2, y: c.y + dy / 2 }
    : {
        x: c.x + unstretch(p.x, 5.65, 2700),
        y: c.y + unstretch(dy, 2.2, dy < 0 ? 3909 : 3579),
      };
}
