import type { Context } from '../../core/context.js';
import type { Point } from '../../content/data.js';
import { clanOf } from '../../content/fourwinds.js';
import { ICONS } from '../../ui/icons.js';
import { games } from '../../ui/standings.js';

export interface Destination {
  id: string;
  name: string;
  area: string;
  at: Point;
  radius: number;
  art?: string;
  game?: typeof games[number];
}

export function destinations({ game, store }: Context): Destination[] {
  const { hidden, villages, near: radius } = game.places;
  const { player, shrine, raid } = store.state;
  const [x, y, right, bottom] = game.yokai.marsh;
  const clan = { drums: 3, koi: 1, leap: 0, bamboo: 2 };
  const village = (c: number) => villages.find(v => v.clan === c)!;
  const list: Destination[] = games.map(item => {
    const [id, name, area] = item;
    return { id, name, area: area + ' Village', game: item, radius,
      at: id === 'shuriken' ? hidden.dojo : village(clan[id]).dojo };
  });
  const add = (id: string, name: string, area: string, at: Point, art: string, reach = radius) =>
    list.push({ id, name, area, at, art, radius: reach });
  add('elder', 'Clan elder', clanOf(game, player.clan).name + ' Village', village(player.clan).elder, ICONS.scroll);
  if (shrine.known) add('shrine', 'Moon Shrine', 'Hold the ring', [shrine.x, shrine.y], ICONS.moon, shrine.radius);
  if (raid.state === 'coming' || raid.state === 'marching') {
    add('raid', 'Oni raid', clanOf(game, raid.clan).name + ' Village', village(raid.clan).shrine, ICONS.heart);
  }
  add('yard', 'Duel yard', 'Hidden Village', hidden.duel_yard, ICONS.shuriken);
  add('marsh', 'Yokai Marsh', 'Hunt yokai', [(x + right) / 2, (y + bottom) / 2], ICONS.vision, 250);
  add('tea', 'Teahouse', 'Hidden Village', hidden.teahouse, 'items/Food/Onigiri.png');
  add('shop', 'Shop', 'Hidden Village', hidden.shop, ICONS.chest);
  for (const v of villages) add('shop' + v.clan, 'Shop', clanOf(game, v.clan).name + ' Village', v.shop, ICONS.chest);
  return list;
}
