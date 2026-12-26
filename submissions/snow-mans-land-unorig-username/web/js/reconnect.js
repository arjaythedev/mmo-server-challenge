// Reconnecting after a drop: tries again 1 s, 2 s and 4 s apart, then every 10 s, and gives up once a try would
// start more than 2 minutes after the drop. A socket the server stays silent on (no WELCOME or TICK_END) for 10 s
// is dropped by the client: the bridge keeps a socket open to a server that is gone. Times are performance.now() ms.
export const STALL_MS = 3000, DEAD_MS = 10000;
const STEPS = [1000, 2000, 4000], EVERY = 10000, GIVE_UP = 120000;

export class Reconnect {
  constructor() {
    this.since = null; // when the connection dropped; null while connected
    this.tries = 0;
    this.gaveUp = false;
    this.open = false; // a socket is up or connecting
    this.heard = 0; // the last WELCOME or TICK_END, or when the socket opened
  }
  opened(now) { this.open = true; this.heard = now; }
  // The socket closed at `now`: ms until the next try, or null to give up.
  closed(now) {
    this.open = false;
    this.since ??= now;
    const wait = STEPS[this.tries] ?? EVERY;
    if (now + wait - this.since > GIVE_UP) { this.gaveUp = true; return null; }
    this.tries++;
    return wait;
  }
  // A WELCOME at `now`: true when it ends a drop.
  welcomed(now) {
    const back = this.since !== null;
    this.since = null; this.tries = 0; this.heard = now;
    return back;
  }
  // The banner at `now` ('' for none), and whether to drop a socket the server has gone silent on.
  status(now) {
    const quiet = now - this.heard;
    const banner = this.gaveUp ? "Couldn't reconnect. Reload the page to play again."
      : this.since !== null ? 'Reconnecting...'
        : this.open && quiet > STALL_MS ? `No word from the server for ${Math.floor(quiet / 1000)} s. Waiting...`
          : '';
    return { banner, drop: this.open && quiet > DEAD_MS };
  }
}
