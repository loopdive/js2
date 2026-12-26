// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8944) What the properties of one object hold, and since when. A statement at the top of the file that stores a
// property replaces what earlier statements stored, for all code that can only run after it. One
// that stores it only where it is missing leaves them, but the property is there.
import { BEFORE_THE_FILE, type Clock } from "./clock.js";
import { Fact, type Growth } from "./facts.js";
import type { Known } from "./known.js";
import type { Cell } from "./objects.js";

/** After a statement, a property has the value that it stores, or that value or an earlier one. */
export type Certainty = "stored" | "present";

interface Property {
  /** When it is stored, and what is certain of it. */
  readonly moments: Fact;
  readonly all: Cell;
  /** The same by the moment of the store: a store in a function that can run again counts as one after the file. */
  readonly at: Map<number, Cell>;
  /** What the statements of the file make certain by their moment, or false where that proved wrong. */
  readonly certain: Map<number, Certainty | false>;
}

export class PropertyValues {
  readonly #properties = new Map<string, Property>();
  /** Which names there are. */
  readonly #named: Fact;

  constructor(
    private readonly clock: Clock,
    private readonly growth: Growth,
    private readonly cell: () => Cell,
  ) {
    this.#named = new Fact(growth);
  }

  add(name: string, value: Known, moment = this.clock.stores): void {
    if (!this.#properties.has(name)) {
      this.#properties.set(name, {
        moments: new Fact(this.growth),
        all: this.cell(),
        at: new Map(),
        certain: new Map(),
      });
      this.#named.changed();
    }
    const { moments, all, at } = this.#properties.get(name)!;
    all.add(value);
    if (!at.has(moment)) {
      at.set(moment, this.cell());
      moments.changed();
    }
    at.get(moment)!.add(value);
  }

  #at(name: string): Property | undefined {
    const property = this.#properties.get(name);
    (property?.moments ?? this.#named).read();
    return property;
  }

  /** After `add`: what the statement that runs now makes certain of `name`. */
  settle(name: string, certainty: Certainty | false): void {
    const { moments, certain } = this.#properties.get(name)!;
    const { stores } = this.clock;
    const before = certain.get(stores);
    if (before === false || before === certainty) return;
    certain.set(stores, certainty);
    moments.changed();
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
    return [...(this.#at(name)?.at ?? [])]
      .filter(([moment]) => moment >= last && !this.clock.isLater(moment))
      .map(([, cell]) => cell);
  }

  /** The last moment at which `name` can be stored. */
  lastStore(name: string): number {
    return Math.max(BEFORE_THE_FILE, ...(this.#at(name)?.at.keys() ?? []));
  }

  /** The one moment at which `name` is stored, or undefined where there are others. */
  onlyStore(name: string): number | undefined {
    const [moment, ...others] = this.#at(name)?.at.keys() ?? [];
    return others.length === 0 ? moment : undefined;
  }

  get(name: string): Cell | undefined {
    return this.#at(name)?.all;
  }

  names(): string[] {
    this.#named.read();
    return [...this.#properties.keys()];
  }

  all(): Cell[] {
    this.#named.read();
    return [...this.#properties.values()].map(({ all }) => all);
  }

  #certainBefore(name: string): [moment: number, Certainty][] {
    const certain = this.#at(name)?.certain;
    if (!certain?.size) return [];
    return [...certain].filter((each): each is [number, Certainty] => each[1] !== false && each[0] < this.clock.now);
  }
}
