// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10123) The listeners of a `Worker` and of a `MessagePort`: what programs use of node's EventEmitter. */

type Listener = (...args: unknown[]) => unknown;
interface Entry {
  readonly listener: Listener;
  readonly isOnce: boolean;
}

export class Emitter {
  readonly #entries = new Map<string, Entry[]>();

  /** Called after the listeners of `event` changed. */
  protected listenersChanged(_event: string): void {}

  #add(event: string, listener: Listener, isOnce: boolean): this {
    if (typeof listener !== "function") throw new TypeError('The "listener" argument must be of type function.');
    this.#entries.set(event, [...this.#of(event), { listener, isOnce }]);
    this.listenersChanged(event);
    return this;
  }

  #of(event: string): readonly Entry[] {
    return this.#entries.get(event) ?? [];
  }

  on(event: string, listener: Listener): this {
    return this.#add(event, listener, false);
  }

  addListener(event: string, listener: Listener): this {
    return this.on(event, listener);
  }

  once(event: string, listener: Listener): this {
    return this.#add(event, listener, true);
  }

  off(event: string, listener: Listener): this {
    const entries = [...this.#of(event)];
    const at = entries.map((entry) => entry.listener).lastIndexOf(listener);
    if (at < 0) return this;
    entries.splice(at, 1);
    this.#entries.set(event, entries);
    this.listenersChanged(event);
    return this;
  }

  removeListener(event: string, listener: Listener): this {
    return this.off(event, listener);
  }

  removeAllListeners(event?: string): this {
    for (const name of event === undefined ? [...this.#entries.keys()] : [event]) {
      this.#entries.delete(name);
      this.listenersChanged(name);
    }
    return this;
  }

  listenerCount(event: string): number {
    return this.#of(event).length;
  }

  emit(event: string, ...args: unknown[]): boolean {
    const entries = this.#of(event);
    // As in node, an error that nobody listens for ends the program.
    if (event === "error" && entries.length === 0) throw args[0];
    for (const { listener, isOnce } of entries) {
      if (isOnce) this.off(event, listener);
      Reflect.apply(listener, this, args);
    }
    return entries.length > 0;
  }
}
