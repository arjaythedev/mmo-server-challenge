import { feature } from '../../core/context.js';
import { ORDER } from '../../core/interactions.js';
import type { ArcadeGame } from '../../net/index.js';
import { games, standings } from '../../ui/standings.js';
import { UNIT } from '../../world/grid.js';
import { sign } from './sign.js';

declare module '../../ui/panels.js' {
  interface GamePanels { standings: ArcadeGame | 'goals' }
}
declare module '../../core/commands.js' {
  interface GameCommands { standings: () => void; dojoGoals: () => void }
}

export default feature({
  name: 'standings',
  install(ctx) {
    const { game, bus, commands, store, ui, input, interactions, render } = ctx;
    const view = standings(ctx), panels = ui.panels;
    const close = () => { if (panels.isOpen('standings')) panels.close(); };
    panels.register({
      id: 'standings',
      open(id) { view.open(id, close); input.grab(view.key); },
      close() { view.hide(); input.grab(null); },
    });
    commands.register('standings', () => panels.open('standings'));
    commands.register('dojoGoals', () => panels.open('standings', 'goals'));
    bus.on('net:closed', close);

    const clan = { drums: 3, koi: 1, leap: 0, bamboo: 2 };
    const boards = games.map(([id, , , color]) => {
      const [x, y] = id === 'shuriken' ? game.places.hidden.dojo :
        game.places.villages.find(v => v.clan === clan[id])!.dojo;
      const central = id === 'shuriken';
      return { id, x: x + (central ? 110 : -110), y: y + (central ? 67 : 12), img: sign(color) };
    });
    const nearby = () => {
      const player = store.state.player;
      const at = player.joined && commands.run('ninjas.at', player.id);
      if (!at) return;
      return boards.find(b => (at[0] - b.x) ** 2 + (at[1] - b.y) ** 2 <= 48 ** 2);
    };
    interactions.add({
      order: ORDER.dojo - 1,
      prompt: () => nearby() ? { html: ui.ctl('F', 'Use') + ' Dojo leaderboards' } : null,
      use() {
        const board = nearby();
        if (!board) return false;
        panels.open('standings', board.id);
        return true;
      },
    });
    render.add('sprites', 33, f => {
      const v = f.view;
      for (const board of boards) {
        const x = Math.round(board.x * UNIT), y = Math.round(board.y * UNIT);
        if (x < v.x - 24 || x > v.x + v.w + 24 || y < v.y || y > v.y + v.h + 48) continue;
        f.sprites.push({ base: y, paint: g => g.drawImage(board.img, x - 22, y - 41) });
        f.labels.push({ x, y: y - 44, text: 'Top 10', colour: '#ffdf83' });
      }
    });
  },
});
