// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Every write to a changeable object of the evaluated program, so that the evaluation can take it back or compare. */
import type { Node } from "../syntax.js";
import { Cells, DictCells, ListCells, type ListObject, type Stored, tuple, type Value } from "./values.js";

interface Write {
  readonly cells: Cells;
  readonly name: string;
  readonly before: Stored | undefined;
  /** A deletion needs only its original index. A permutation needs the original keys. */
  readonly order?: number | readonly string[];
}

// An empty cell has the same value before and after every rollback.
const DISCARDED: Write = { cells: new Cells(), name: "", before: undefined };

export interface Change extends Write {
  readonly after: Stored | undefined;
}

/** A point in time. Objects made after it are no part of what it knows, so their writes are neither changes nor undone. */
export interface Mark {
  readonly writes: number;
  readonly nextObject: number;
}

/** Only the heap puts something else than a value into cells, whose readers never see it. */
const store = (cells: Cells, name: string, value: Stored): void => {
  cells.set(name, value as Value);
};

/** A suspended host generator cannot rewind with its Python-visible cursor. */
export class SuspensionCells extends Cells {}

export class Heap {
  canReplay({ writes, nextObject }: Mark): boolean {
    for (let i = writes; i < this.writes.length; i++) {
      const { cells } = this.writes[i]!;
      if (cells.born < nextObject && cells instanceof SuspensionCells) return false;
    }
    return true;
  }

  private writes: Write[] = [];

  /** The program cannot use what is under `name`; `at` is what made it so. */
  blur(cells: Cells, name: string, detail: string, at: Node, loop?: Node): void {
    this.set(cells, name, { kind: "unclear", detail, at, loop });
  }

  set(cells: Cells, name: string, value: Stored): void {
    this.writes.push({ cells, name, before: cells.peek(name) });
    store(cells, name, value);
  }

  /** `make` changes the items of `list`, which are known. */
  change(list: ListObject, make: (items: Value[]) => void): void {
    const items = [...list.known!];
    make(items);
    this.set(list.cells, "items", tuple(items));
  }

  delete(cells: Cells, name: string, ordered = true): void {
    const before = cells.peek(name);
    if (!before) return;
    this.writes.push({ cells, name, before, order: ordered ? indexOfKey(cells, name) : undefined });
    cells.delete(name);
  }

  /** Only mutable containers can close a reference cycle after construction. */
  *containers(since: number): Iterable<Cells> {
    for (let i = since; i < this.writes.length; i++) {
      const { cells } = this.writes[i]!;
      if (cells instanceof DictCells || cells instanceof ListCells) yield cells;
    }
  }

  /** Give a dict's keys the order of `names`. */
  reorder(cells: Cells, names: readonly string[]): void {
    const order = [...cells.keys()];
    if (order.every((name, index) => name === names[index])) return;
    this.writes.push({ cells, name: "", before: undefined, order });
    arrange(cells, names);
  }

  /** Whether the keys of a dict are those that it had at `mark`, in the same order. */
  hasOrderOf(cells: Cells, { writes }: Mark): boolean {
    for (let i = writes; i < this.writes.length; i++) {
      const w = this.writes[i]!;
      if (w.cells === cells && (!w.before || w.order !== undefined)) return false;
    }
    return true;
  }

  mark(): Mark {
    return { writes: this.writes.length, nextObject: Cells.next };
  }

  /** A finished pass can no longer be retried on its own. Only the first
   * list snapshot in this loop can be observed by an enclosing rollback.
   * Fresh local cells cannot belong to any enclosing mark. Clear their
   * entries in place so buffer export offsets stay valid. Container writes
   * remain roots for the resize check even when the container is new. */
  loopHistory(): (mark: Mark) => void {
    let first: Map<Cells, Write> | undefined;
    return ({ writes, nextObject }) => {
      for (let i = writes; i < this.writes.length; i++) {
        const w = this.writes[i]!;
        if (w.cells.born >= nextObject && w.cells.constructor === Cells) {
          this.writes[i] = DISCARDED;
          continue;
        }
        if (!(w.cells instanceof ListCells) || w.name !== "items") continue;
        const prior = first?.get(w.cells);
        if (prior) this.writes[i] = prior;
        else (first ??= new Map()).set(w.cells, w);
      }
    };
  }

  /** What is different now, each place once. */
  changesSince({ writes, nextObject }: Mark): readonly Change[] {
    const seen = new Map<Cells, Set<string>>();
    return this.writes.slice(writes).flatMap(({ cells, name, before }): Change[] => {
      const names = seen.get(cells) ?? new Set();
      if (cells.born >= nextObject || names.has(name)) return [];
      seen.set(cells, names.add(name));
      const after = cells.peek(name);
      return after === before ? [] : [{ cells, name, before, after }];
    });
  }

  undoTo({ writes, nextObject }: Mark): void {
    for (const { cells, name, before, order } of this.writes.splice(writes).reverse()) {
      if (cells.born >= nextObject) continue;
      if (order !== undefined && typeof order !== "number") arrange(cells, order);
      else if (!before) cells.delete(name);
      else {
        store(cells, name, before);
        if (order !== undefined && order < cells.size - 1) {
          const keys = [...cells.keys()];
          keys.pop();
          keys.splice(order, 0, name);
          arrange(cells, keys);
        }
      }
    }
  }
}

function indexOfKey(cells: Cells, name: string): number {
  let index = 0;
  for (const key of cells.keys()) {
    if (key === name) break;
    index++;
  }
  return index;
}

function arrange(cells: Cells, names: readonly string[]): void {
  const values = new Map(cells);
  cells.clear();
  for (const name of names) store(cells, name, values.get(name)!);
}
