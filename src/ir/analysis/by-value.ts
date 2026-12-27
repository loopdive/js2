// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrValueId } from "../core/nodes.js";

/** (#9868) A map from the values of a function, which are small numbers, in the order in which they were set first. */
export class ByValue<Entry> implements ReadonlyMap<IrValueId, Entry> {
  readonly #entries: (Entry | undefined)[];
  readonly #order: IrValueId[] = [];

  constructor(range: number) {
    this.#entries = new Array<Entry | undefined>(range).fill(undefined);
  }

  get size(): number {
    return this.#order.length;
  }

  get(value: IrValueId): Entry | undefined {
    return this.#entries[value];
  }

  has(value: IrValueId): boolean {
    return this.#entries[value] !== undefined;
  }

  set(value: IrValueId, entry: Entry): this {
    if (this.#entries[value] === undefined) this.#order.push(value);
    this.#entries[value] = entry;
    return this;
  }

  forEach(visit: (entry: Entry, value: IrValueId, map: ReadonlyMap<IrValueId, Entry>) => void): void {
    for (const value of this.#order) visit(this.#entries[value]!, value, this);
  }

  *entries(): MapIterator<[IrValueId, Entry]> {
    for (const value of this.#order) yield [value, this.#entries[value]!];
  }

  *values(): MapIterator<Entry> {
    for (const value of this.#order) yield this.#entries[value]!;
  }

  keys(): MapIterator<IrValueId> {
    return this.#order.values();
  }

  [Symbol.iterator](): MapIterator<[IrValueId, Entry]> {
    return this.entries();
  }
}
