import { Bus } from '../../core/events.js';
import { Connection } from '../connection.js';
import type { ArcadeGame } from './arcade.js';

const actions = ['status', 'issue', 'link', 'check', 'approve', 'cancel', 'revoke', 'recover', 'request', 'collect', 'prepare', 'confirm'] as const;
export type Action = typeof actions[number];
export type Account = { enabled: boolean; protected: boolean; devices: number; scores: Record<ArcadeGame, number> };
type Reply = { account?: Account; key?: string; token?: string; name?: string; code?: number; waiting?: boolean };
const errors = ['', 'Invalid or expired. Check your code and try again.', '', 'Too many requests. Wait a moment and retry.',
  'Device limit reached. Remove other devices first.', 'Recovery requires a secure connection and a server with saves enabled.'];

function channel(net: Connection) {
  const pending = new Map<number, (reply: Reply, error?: string) => void>();
  net.receive(0xb7, r => {
    const op = r.u8(), status = r.u8(), done = pending.get(op);
    if (!done) return;
    if (status) return done({ waiting: status === 2 }, errors[status]);
    const reply: Reply = {};
    switch (actions[op]) {
      case 'status':
        reply.account = { enabled: !!r.u8(), protected: !!r.u8(), devices: r.u8(),
          scores: { drums: r.u32(), shuriken: r.u32(), bamboo: r.u32(), koi: r.u32(), leap: r.u32() } };
        break;
      case 'issue': case 'prepare': reply.key = r.str(); break;
      case 'link': case 'check': case 'request': reply.code = r.u32(); break;
      case 'recover': case 'collect': case 'confirm':
        reply.token = String(r.u64());
        if (actions[op] === 'recover') reply.key = r.str();
        reply.name = r.str();
    }
    done(reply);
  });
  return (action: Action, value?: string | number, opening = false) => new Promise<Reply>((resolve, reject) => {
    const op = actions.indexOf(action);
    if (!window.isSecureContext && op !== 0) return reject(new Error(errors[5]));
    if (pending.has(op)) return reject(new Error('Please wait for the previous request.'));
    const frame = net.frame(0xaf).u8(op);
    if (typeof value === 'string') frame.str(value);
    if (typeof value === 'number') frame.u32(value);
    const timeout = window.setTimeout(() => pending.get(op)?.({}, 'Connection timed out. Try again.'), 7000);
    pending.set(op, (reply, error) => {
      clearTimeout(timeout);
      pending.delete(op);
      if (error) reject(new Error(error));
      else resolve(reply);
    });
    if (opening) net.connect('Traveler', () => net.send(frame));
    else net.send(frame);
  });
}

export function access(net: Connection) {
  return {
    account: channel(net),
    traveler() {
      const guest = new Connection(new Bus()), send = channel(guest);
      let first = true;
      return {
        request(action: 'prepare' | 'confirm' | 'request' | 'collect', value: string | number) {
          const result = send(action, value, first);
          first = false;
          return result;
        },
        close: () => guest.close(),
      };
    },
  };
}
