// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/** Those who listen for one kind of event of a compile: the tools and tests that watch it from inside. */
export interface Subscribers<Event> {
  /** Gives what ends the listening. */
  subscribe(listener: (event: Event) => void): () => void;
  tell(event: Event): void;
}

export function subscribers<Event>(): Subscribers<Event> {
  const listeners = new Set<(event: Event) => void>();
  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    tell(event) {
      for (const listener of listeners) listener(event);
    },
  };
}
