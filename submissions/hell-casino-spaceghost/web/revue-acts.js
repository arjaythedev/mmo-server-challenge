// The register, the physical instruments and the camera tour all use
// the same MAP01 stops. A landmark is a point. A glyph is a label.
export function revueActs(deck) {
  return [
    {
      tag: 301,
      kind: "music",
      title: "The Borrowed Tune",
      glyph: "♫",
      keys: ["Low", "Middle", "High"],
      prize: "An ivory key, still humming.",
    },
    {
      tag: 303,
      kind: "lights",
      title: "Ghost-Light Garden",
      glyph: "✧",
      keys: ["Light 1", "Light 2", "Light 3"],
      prize: "A pressed orchid with a light inside.",
    },
    {
      tag: 305,
      kind: "engine",
      title: "Wake the Paddlewheel",
      glyph: "⚙",
      keys: ["Throw the lever"],
      prize: "A brass cog warm as a heartbeat.",
    },
    {
      tag: 306,
      kind: "river",
      title: "The Dead Channel",
      glyph: "⚓",
      keys: ["Port", "Middle", "Starboard"],
      prize: "A pilot’s ribbon, damp with river mist.",
    },
    {
      tag: 403,
      kind: "finale",
      title: "The Belle of Yesterday",
      glyph: "♢",
      keys: [],
    },
  ].map((act, i) => {
    const landmark = deck.places.find((p) => p.tag === act.tag);
    // Tag 403 is at the start of the promenade. Walk out to the last
    // straight stretch of rail so the waterline is in view. Either end
    // remains a valid meeting place for passengers on an older playbill.
    const place =
      act.kind === "finale" ? { ...landmark, x: landmark.x + 624 } : landmark;
    return { ...act, i, place, landmark };
  });
}
