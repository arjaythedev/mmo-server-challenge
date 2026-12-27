// Commands: how anything (a key, a button, the menu, another feature) asks for something to be done, by name, without
// knowing which feature does it. The feature that owns a command registers it; if that feature isn't installed, running
// the command does nothing.
//
// Like events, every command is typed, and each module adds the ones it registers:
//
//   declare module '../../core/commands.js' {
//     interface GameCommands { 'quests.journal': () => void }
//   }
//
// Key bindings run the command of the same name as their action (input/bindings.ts, BINDABLE).

export interface GameCommands {}

export type CommandName = keyof GameCommands;
type Fn = (...args: never[]) => unknown;
type Args<F> = F extends (...args: infer A) => unknown ? A : never;
type Result<F> = F extends (...args: never[]) => infer R ? R : never;

export class Commands {
  private readonly table = new Map<CommandName, Fn>();

  register<K extends CommandName>(name: K, fn: GameCommands[K] & Fn): () => void {
    if (this.table.has(name)) throw new Error(`command ${String(name)} is registered twice`);
    this.table.set(name, fn);
    return () => { this.table.delete(name); };
  }

  has(name: CommandName): boolean { return this.table.has(name); }

  /** Runs a command; undefined when no feature has registered it. */
  run<K extends CommandName>(name: K, ...args: Args<GameCommands[K]>): Result<GameCommands[K]> | undefined {
    const fn = this.table.get(name) as ((...a: Args<GameCommands[K]>) => Result<GameCommands[K]>) | undefined;
    return fn?.(...args);
  }
}
