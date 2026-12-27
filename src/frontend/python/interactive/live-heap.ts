// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The objects of a session: what has happened stays, so nothing is noted down that could take it back. */
import { Heap } from "../staged/heap.js";
import { type Cells, type ListObject, tuple, type Value } from "../staged/values.js";

export class LiveHeap extends Heap {
  private readonly own = new WeakSet<readonly Value[]>();

  override set(cells: Cells, name: string, value: Parameters<Heap["set"]>[2]): void {
    cells.set(name, value as Value);
  }

  /** Only the list itself holds an array that was made here: whoever takes all elements gets a copy (`Evaluator.iterate`). */
  override change(list: ListObject, make: (items: Value[]) => void): void {
    if (!this.own.has(list.known!)) {
      const items = [...list.known!];
      this.own.add(items);
      this.set(list.cells, "items", tuple(items));
    }
    make(list.known as Value[]);
  }

  override delete(cells: Cells, name: string): void {
    cells.delete(name);
  }

  override reorder(cells: Cells, names: readonly string[]): void {
    const values = new Map(cells);
    cells.clear();
    for (const name of names) cells.set(name, values.get(name)!);
  }
}
