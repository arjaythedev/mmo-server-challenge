export const drills = {
  boarding: {
    name: "Boarding Party",
    brief:
      "Clear three waves of Doom and Duke boarders. Take cover between volleys. The crew patches you up between waves.",
    win: "Deck secured",
  },
  lantern: {
    name: "Last Lantern",
    brief:
      "Hold the ring for one minute. Fresh boarders replace the fallen. You can dodge their shots or break sight behind the brass pillars.",
    win: "The lantern holds",
  },
};

// Each portrait row belongs to one monster. Reach, tell and recovery are in map units and ticks.
export const cast = [
  {
    name: "Imp",
    hp: 38,
    height: 53,
    speed: 1.4,
    reach: 163,
    tell: 11,
    recovery: 34,
    bolt: 4,
    damage: 9,
    color: "#ff904e",
  },
  {
    name: "Demon",
    hp: 60,
    height: 48,
    speed: 2.65,
    reach: 35,
    tell: 6,
    recovery: 19,
    damage: 13,
    color: "#f58d79",
  },
  {
    name: "Cacodemon",
    hp: 66,
    height: 54,
    speed: 1.1,
    reach: 195,
    tell: 14,
    recovery: 42,
    bolt: 3.5,
    damage: 15,
    float: 9,
    color: "#ff854a",
  },
  {
    name: "Assault Trooper",
    hp: 43,
    height: 54,
    speed: 1.7,
    reach: 168,
    tell: 10,
    recovery: 34,
    bolt: 7,
    damage: 6,
    color: "#bf92ff",
  },
  {
    name: "Pig Cop",
    hp: 65,
    height: 55,
    speed: 1.35,
    reach: 125,
    tell: 14,
    recovery: 42,
    bolt: 6,
    damage: 5,
    color: "#ffd276",
  },
  {
    name: "Octabrain",
    hp: 58,
    height: 48,
    speed: 1.2,
    reach: 195,
    tell: 17,
    recovery: 45,
    bolt: 3,
    damage: 17,
    float: 12,
    color: "#b39cff",
  },
];

export function mobHeight(m) {
  return cast[m.kind].height * (m.small ? 0.5 : m.large ? 1.25 : 1);
}
