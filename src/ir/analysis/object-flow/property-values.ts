// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8944) What the properties of one object hold, and since when. A statement at the top of the file that stores a
// property replaces what earlier statements stored, for all code that can only run after it. One
// that stores it only where it is missing leaves them, but the property is there.
import { BEFORE_THE_FILE, type Clock } from "./clock.js";
import { Fact, type Growth } from "./facts.js";
import { type Known, type Open, type Type, wider } from "./known.js";
import type { Cell } from "./objects.js";

/** A property the file names, or one it does not: an array index, a name that ends in a digit, or any key at all. */
export type Key = string | typeof INDEX | typeof NUMBERED | typeof ANY;
export const INDEX: unique symbol = Symbol("index");
/** (#10154) What `text + i` spells, where `i` is an int32. The language calls no method of such a name by itself. */
export const NUMBERED: unique symbol = Symbol("name that ends in a digit");
/** Taken to be no property that the language gives every object, such as `constructor`. */
export const ANY: unique symbol = Symbol("any key");
/** Symbols are not told apart: what is stored under one can be missing under another. */
export const SYMBOL = "@@symbol";
/** Of all names, few start like a number, `NaN` and `Infinity` among them. */
const STARTS_AS_NUMBER = /^[-0-9IN]/;
/** The name of a property that a number spells. */
export const isIndexName = (name: string): boolean => STARTS_AS_NUMBER.test(name) && String(Number(name)) === name;

/** The key is the private name of a class, which only its own code can spell. */
export const isPrivate = (key: Key): boolean => typeof key === "string" && key.startsWith("#");
/** Whether an ordinary key can be that of a slot: no index, nor `__proto__`, nor (#9530) one that a private name has, nor any symbol. */
export const canNameSlot = (key: string): boolean =>
  key !== "__proto__" && key !== SYMBOL && !isIndexName(key) && !isPrivate(key);
/** Whether code that spells `key` can mean the property `name`. */
export function spells(key: Key, name: string): boolean {
  if (typeof key === "string") return key === name;
  if (key === INDEX) return isIndexName(name);
  // `i` can be undefined where the analysis does not say so.
  return !name.startsWith("@@") && !isPrivate(name) && (key === ANY || /(\d|undefined)$/.test(name));
}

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

/** Replay only the first contribution of each type and open reason. A single joined value would
 * change how many times the destination grows, and when it drops objects that escaped. */
function contributions(cells: readonly Cell[]): Cell[] {
  const seen = new Set<Type>();
  let open: Open | undefined;
  return cells.filter((cell) => {
    const before = seen.size;
    for (const type of cell.types) seen.add(type);
    const previous = open;
    open = wider(open, cell.open);
    return before !== seen.size || open !== previous;
  });
}

export class PropertyValues {
  readonly #properties = new Map<string, Property>();
  /** Which names there are. */
  readonly #named: Fact;
  /** A read of any ordinary key also depends on the cells it did not need last time. */
  #unknown?: { cells: readonly Cell[]; readers: Fact };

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
    const before = this.growth.count;
    all.add(value);
    if (!at.has(moment)) {
      at.set(moment, this.cell());
      moments.changed();
    }
    if (before !== this.growth.count) this.#invalidate(name);
    at.get(moment)!.add(value);
  }

  #invalidate(name: string): void {
    if (!this.#unknown || !spells(ANY, name)) return;
    this.#unknown.readers.invalidate();
    this.#unknown = undefined;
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
    this.#invalidate(name);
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

  /** Across all moments, in insertion order. An unknown key can name any ordinary property. */
  matching(key: Exclude<Key, string>): readonly Cell[] {
    this.#named.read();
    if (key === ANY && this.#unknown) {
      this.#unknown.readers.read();
      return this.#unknown.cells;
    }
    const cells: Cell[] = [];
    for (const [name, { all, moments }] of this.#properties) {
      if (!spells(key, name)) continue;
      moments.read();
      cells.push(all);
    }
    if (key !== ANY || cells.length < 2) return cells;
    this.#unknown = { cells: contributions(cells), readers: new Fact(this.growth) };
    return this.#unknown.cells;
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
