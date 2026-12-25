// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Every write to a changeable object of the evaluated program, so that the evaluation can take it back or compare. */
import { Cells, type Value } from "./values.js";

interface Write {
  readonly cells: Cells;
  readonly name: string;
  readonly before: Value | undefined;
  /** All values before a deletion: their order is that of a dict. */
  readonly all?: readonly (readonly [string, Value])[];
}

export interface Change extends Write {
  readonly after: Value | undefined;
}

/** A point in time. Objects made after it are no part of what it knows, so their writes are neither changes nor undone. */
export interface Mark {
  readonly writes: number;
  readonly nextObject: number;
}

export class Heap {
  private writes: Write[] = [];

  set(cells: Cells, name: string, value: Value): void {
    this.writes.push({ cells, name, before: cells.get(name) });
    cells.set(name, value);
  }

  delete(cells: Cells, name: string): void {
    this.writes.push({ cells, name, before: cells.get(name), all: [...cells] });
    cells.delete(name);
  }

  mark(): Mark {
    return { writes: this.writes.length, nextObject: Cells.next };
  }

  /** What is different now, each place once. */
  changesSince({ writes, nextObject }: Mark): readonly Change[] {
    const seen = new Map<Cells, Set<string>>();
    return this.writes.slice(writes).flatMap(({ cells, name, before }): Change[] => {
      const names = seen.get(cells) ?? new Set();
      if (cells.born >= nextObject || names.has(name)) return [];
      seen.set(cells, names.add(name));
      const after = cells.get(name);
      return after === before ? [] : [{ cells, name, before, after }];
    });
  }

  undoTo({ writes, nextObject }: Mark): void {
    for (const { cells, name, before, all } of this.writes.splice(writes).reverse()) {
      if (cells.born >= nextObject) continue;
      if (all) {
        cells.clear();
        for (const [each, value] of all) cells.set(each, value);
      } else if (before) cells.set(name, before);
      else cells.delete(name);
    }
  }
}
