// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8944) What the properties of one object hold, and since when. A statement at the top of the file that stores a
// property replaces what earlier statements stored, for all code that can only run after it. One
// that stores it only where it is missing leaves them, but the property is there.
import { BEFORE_THE_FILE, type Clock } from "./clock.js";
import { Cell, Found, FoundMap, type Growth } from "./growth.js";
import type { Known } from "./known.js";

/** After a statement, a property has the value that it stores, or that value or an earlier one. */
export type Certainty = "stored" | "present";

interface Property {
  readonly all: Cell;
  /** The same by the moment of the store: a store in a function that can run again counts as one after the file. */
  readonly at: FoundMap<number, Cell>;
  /** What the statements of the file make certain by their moment, or false where that proved wrong. */
  readonly certain: FoundMap<number, Found<Certainty | false>>;
}

export class PropertyValues {
  readonly #properties: FoundMap<string, Property>;

  constructor(
    private readonly clock: Clock,
    private readonly growth: Growth,
  ) {
    this.#properties = new FoundMap(growth);
  }

  add(name: string, value: Known, moment = this.clock.stores): void {
    const { growth } = this;
    const { all, at } = this.#properties.at(name, () => ({
      all: new Cell(growth),
      at: new FoundMap(growth),
      certain: new FoundMap(growth),
    }));
    all.add(value);
    at.at(moment, () => new Cell(growth)).add(value);
  }

  /** After `add`: what the statement that runs now makes certain of `name`; gives whether less than before. */
  settle(name: string, certainty: Certainty | false): boolean {
    const { certain } = this.#properties.get(name)!;
    const { stores } = this.clock;
    const found = certain.at(stores, () => new Found(this.growth, certainty));
    if (found.value === false || found.value === certainty) return false;
    found.value = certainty;
    return true;
  }

  /** What earlier statements make certain of `name` for the code that is walked. */
  certainty(name: string): Certainty | undefined {
    const earlier = this.#certainBefore(name).map(([, certainty]) => certainty);
    return earlier.includes("stored") ? "stored" : earlier[0];
  }

  /** What the code that runs now can find, or later too where it can run again. `isSettled`: no store fails. */
  current(name: string, isSettled: boolean): readonly Cell[] {
    const stores = this.#certainBefore(name).filter(([, certainty]) => isSettled && certainty === "stored");
    const last = Math.max(BEFORE_THE_FILE, ...stores.map(([moment]) => moment));
    return [...(this.#properties.get(name)?.at.entries ?? [])]
      .filter(([moment]) => moment >= last && !this.clock.isLater(moment))
      .map(([, cell]) => cell);
  }

  /** The last moment at which `name` can be stored. */
  lastStore(name: string): number {
    return Math.max(BEFORE_THE_FILE, ...(this.#properties.get(name)?.at.entries.keys() ?? []));
  }

  /** The one moment at which `name` is stored, or undefined where there are others. */
  onlyStore(name: string): number | undefined {
    const [moment, ...others] = this.#properties.get(name)?.at.entries.keys() ?? [];
    return others.length === 0 ? moment : undefined;
  }

  get(name: string): Cell | undefined {
    return this.#properties.get(name)?.all;
  }

  names(): string[] {
    return [...this.#properties.entries.keys()];
  }

  all(): Cell[] {
    return [...this.#properties.entries.values()].map(({ all }) => all);
  }

  #certainBefore(name: string): [moment: number, Certainty][] {
    const certain = this.#properties.get(name)?.certain.entries;
    if (!certain?.size) return [];
    return [...certain].flatMap(([moment, { value }]) => (value && moment < this.clock.now ? [[moment, value]] : []));
  }
}
