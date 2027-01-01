// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/** Those who listen for one kind of event of a compile: the tools and tests that watch it from inside. */
export function subscribers<Event>() {
  const listeners = new Set<(event: Event) => void>();
  return {
    /** Gives what ends the listening. */
    subscribe(listener: (event: Event) => void): () => void {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    tell: (event: Event): void => listeners.forEach((listener) => listener(event)),
  };
}
