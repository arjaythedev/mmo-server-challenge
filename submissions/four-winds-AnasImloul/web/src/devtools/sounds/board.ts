// How the sound board lists the sounds: in these groups, in this order, each with a key to play it. A sound in
// audio/sfx.json that no group names is listed under Other.

export const GROUPS: [title: string, names: string[]][] = [
  ['Fighting', ['throw', 'kunai', 'launch', 'whoosh', 'hit', 'hurt', 'impact', 'ko', 'explosion', 'boom', 'smoke', 'spirit']],
  ['Jutsu', ['fire', 'water', 'leaf', 'thunder', 'heal', 'bubble']],
  ['The shrine and raids', ['gong', 'bell', 'alert']],
  ['Rewards', ['coin', 'gold', 'bonus', 'powerup', 'rankup', 'learn', 'fortune', 'buy']],
  ['Moving', ['jump', 'bounce', 'splash', 'lava', 'bird']],
  ['Talk and HUD', ['voice', 'voice2', 'accept', 'cancel', 'open', 'tick']],
];

export const KEYS = '1234567890qwertyuiopasdfghjklzxcvbnm';

/** The groups to list, with Other for whatever none of them names. */
export function grouped(all: string[]): [title: string, names: string[]][] {
  const listed = new Set(GROUPS.flatMap(([, names]) => names)), rest = all.filter((k) => !listed.has(k));
  return rest.length ? [...GROUPS, ['Other', rest]] : GROUPS;
}
