// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8944) What the properties of one object hold, and since when. A statement at the top of the file that stores a
// property replaces what earlier statements stored, for all code that can only run after it.
import { BEFORE_THE_FILE, type Clock } from "./clock.js";
import type { Known } from "./known.js";
import type { Cell } from "./objects.js";

interface Property {
  readonly all: Cell;
  /** The same by the moment of the store: a store in a function that can run again counts as one after the file. */
  readonly at: Map<number, Cell>;
  /** Moments of the statements that store it for sure, or false where that proved wrong. */
  readonly certain: Map<number, boolean>;
}

export class PropertyValues {
  readonly #properties = new Map<string, Property>();

  constructor(
    private readonly clock: Clock,
    private readonly cell: () => Cell,
  ) {}

  add(name: string, value: Known, moment = this.clock.stores): void {
    if (!this.#properties.has(name))
      this.#properties.set(name, { all: this.cell(), at: new Map(), certain: new Map() });
    const { all, at } = this.#properties.get(name)!;
    all.add(value);
    if (!at.has(moment)) at.set(moment, this.cell());
    at.get(moment)!.add(value);
  }

  /** After `add`: whether the statement that runs now stores `name` in this object and in no other; gives whether that is news. */
  settle(name: string, isCertain: boolean): boolean {
    const { certain } = this.#properties.get(name)!;
    const { stores } = this.clock;
    const before = certain.get(stores);
    if (before === false || before === isCertain) return false;
    certain.set(stores, isCertain);
    return before === true;
  }

  /** Whether a statement has stored `name` for sure before the code that is walked can run. */
  isSettled(name: string): boolean {
    return this.#lastBefore(name) > BEFORE_THE_FILE;
  }

  /** What the code that runs now can find, or later too where it can run again. `isSettled`: no store fails. */
  current(name: string, isSettled: boolean): readonly Cell[] {
    const last = isSettled ? this.#lastBefore(name) : BEFORE_THE_FILE;
    return [...(this.#properties.get(name)?.at ?? [])]
      .filter(([moment]) => moment >= last && !this.clock.isLater(moment))
      .map(([, cell]) => cell);
  }

  /** The last moment at which `name` can be stored. */
  lastStore(name: string): number {
    return Math.max(BEFORE_THE_FILE, ...(this.#properties.get(name)?.at.keys() ?? []));
  }

  get(name: string): Cell | undefined {
    return this.#properties.get(name)?.all;
  }

  names(): string[] {
    return [...this.#properties.keys()];
  }

  all(): Cell[] {
    return [...this.#properties.values()].map(({ all }) => all);
  }

  #lastBefore(name: string): number {
    const certain = [...(this.#properties.get(name)?.certain ?? [])];
    const earlier = certain.filter(([moment, isCertain]) => isCertain && moment < this.clock.now);
    return Math.max(BEFORE_THE_FILE, ...earlier.map(([moment]) => moment));
  }
}
