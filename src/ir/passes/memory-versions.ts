// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrMemory } from "../analysis/memory-kinds.js";
import type { IrMemoryKind } from "../core/call-effects.js";

/**
 * Which contents each kind of memory has at the point a walk in program order has come to. Two reads of one location see
 * the same value if the memory they read was in the same state at both.
 */
export class MemoryVersions {
  private last = 0;
  private allSince = 0;
  private since = new Map<IrMemoryKind, number>();

  overwrite(memory: IrMemory): void {
    this.last++;
    if (memory === "any") this.allSince = this.last;
    else for (const kind of memory) this.since.set(kind, this.last);
  }

  /** A name for the state of `memory`. */
  stateOf(memory: ReadonlySet<IrMemoryKind>): string {
    return [...memory].map((kind) => Math.max(this.allSince, this.since.get(kind) ?? 0)).join();
  }

  /** Answers a function that brings back the state memory has now, for another way that goes on from here. */
  mark(): () => void {
    const { allSince } = this;
    const since = new Map(this.since);
    return () => {
      this.allSince = allSince;
      this.since = new Map(since);
    };
  }
}
