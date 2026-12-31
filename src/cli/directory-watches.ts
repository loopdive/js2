// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { watch } from "node:fs";

interface Subscription {
  close(): void;
  on(event: "error", handler: () => void): unknown;
}

const RETRY_MS = 10_000;

/** An OS watch can fail after it has opened. Reopening immediately on every error would
 * turn each failed subscription into another full scan, even with no edits. */
export class DirectoryWatches {
  readonly #active = new Map<string, Subscription>();
  readonly #retryAt = new Map<string, number>();

  constructor(
    private readonly changed: () => void,
    private readonly open: (dir: string, changed: () => void) => Subscription = watch,
    private readonly now = () => performance.now(),
  ) {}

  get polling(): boolean {
    return this.#retryAt.size > 0;
  }

  subscribe(dir: string): void {
    if (this.#active.has(dir) || this.now() < (this.#retryAt.get(dir) ?? 0)) return;
    try {
      const current = this.open(dir, this.changed);
      this.#active.set(dir, current);
      this.#retryAt.delete(dir);
      current.on("error", () => {
        if (this.#active.get(dir) !== current) return;
        this.#active.delete(dir);
        current.close();
        this.#retryAt.set(dir, this.now() + RETRY_MS);
        this.changed();
      });
    } catch {
      this.#retryAt.set(dir, this.now() + RETRY_MS);
    }
  }

  follow(dirs: ReadonlySet<string>): void {
    for (const dir of dirs) this.subscribe(dir);
    for (const [dir, old] of this.#active) {
      if (dirs.has(dir)) continue;
      this.#active.delete(dir);
      old.close();
    }
    for (const dir of this.#retryAt.keys()) if (!dirs.has(dir)) this.#retryAt.delete(dir);
  }
}
