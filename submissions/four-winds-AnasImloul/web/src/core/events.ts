// The event bus: how one part of the game tells the others that something happened, without knowing who listens.
//
// Every event is typed. The catalog is this interface, and each module adds the events it emits next to its code:
//
//   declare module '../../core/events.js' {
//     interface GameEvents { 'quest:done': { quest: number } }
//   }
//
// An event with no payload is typed `void`.

export interface GameEvents {}

export type EventName = keyof GameEvents;
export type Listener<K extends EventName> = (payload: GameEvents[K]) => void;
type Payload<K extends EventName> = GameEvents[K] extends void ? [] : [payload: GameEvents[K]];

export class Bus {
  private readonly listeners = new Map<EventName, Set<(payload: unknown) => void>>();
  /** Set in developer mode to see every event go by. */
  trace: ((name: EventName, payload: unknown, listeners: number) => void) | null = null;

  /** Calls fn on every `name` event until the returned function is called. */
  on<K extends EventName>(name: K, fn: Listener<K>): () => void {
    let set = this.listeners.get(name);
    if (!set) this.listeners.set(name, (set = new Set()));
    const f = fn as (payload: unknown) => void;
    set.add(f);
    return () => { set.delete(f); };
  }

  /** Tells every listener, in the order they started listening. One that throws is logged and the rest still hear it. */
  emit<K extends EventName>(name: K, ...[payload]: Payload<K>): number {
    const set = this.listeners.get(name);
    this.trace?.(name, payload, set?.size ?? 0);
    if (!set) return 0;
    for (const fn of [...set]) {
      try { fn(payload); } catch (e) { console.error(`while handling ${String(name)}:`, e); }
    }
    return set.size;
  }
}
