// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { Plugin } from "vite";

/** Ends when no other worker's script is being built. */
let last: Promise<void> = Promise.resolve();

/**
 * (#10223) Builds the scripts of the workers one after the other. Vite starts them together, and as several hold a
 * compiler of their own, the build ran out of memory. A worker's script must not start a worker itself: the outer
 * build would wait for the inner one, which waits for its turn.
 */
export function oneWorkerAtATime(): Plugin {
  let finish = (): void => {};
  return {
    name: "one-worker-at-a-time",
    apply: "build",
    async buildStart() {
      const before = last;
      last = new Promise((resolve) => (finish = resolve));
      await before;
    },
    closeBundle: () => finish(),
  };
}
