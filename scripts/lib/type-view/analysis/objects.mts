// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8869) The objects a file creates, one for each place that creates them, and what is stored in their properties.
import type ts from "typescript";
import { join, type Known, NONE, objectsOf, type Open, openPart, type Type, UNDEFINED } from "./known.mts";

/** Counts every value that arrives at a place it had not reached: the analysis is done when a round adds none. */
export class Growth {
  count = 0;
}

/** A place that holds values. It only grows. */
export class Cell implements Known {
  readonly types = new Set<Type>();
  open?: Open;
  constructor(private readonly growth = new Growth()) {}

  add(value: Known): void {
    const before = this.types.size;
    for (const type of value.types) this.types.add(type);
    this.growth.count += this.types.size - before;
    if (this.open || !value.open) return;
    this.open = value.open;
    this.growth.count++;
  }
}

/** A property the file names, or one it does not: an array index, or any key at all. */
export type Key = string | typeof INDEX | typeof ANY;
export const INDEX: unique symbol = Symbol("index");
/** Taken to be no property that the language gives every object, such as `constructor`. */
export const ANY: unique symbol = Symbol("any key");
/** Symbols are not told apart. */
export const SYMBOL = "@@symbol";

export const isIndexName = (name: string): boolean => /^\d+$/.test(name);
/** Whether code that spells `key` can mean the property `name`. */
const spells = (key: Key, name: string): boolean =>
  key === ANY ? !name.startsWith("@@") : key === INDEX ? isIndexName(name) : key === name;

export type Accessor = "get" | "set";

/** How a property is read or written: `run` calls the accessors found on the way. */
type Run = (accessor: Known) => Known;

/** The arguments of a call: those with a known position, and the rest behind a spread. */
export interface Arguments {
  readonly listed: readonly Known[];
  readonly more?: Known;
}

export const argument = ({ listed, more }: Arguments, index: number): Known =>
  listed[index] ?? (more ? join(more, UNDEFINED) : UNDEFINED);

export const argumentsFrom = ({ listed, more }: Arguments, start: number): Known =>
  join(...listed.slice(start), more ?? NONE);

/** What a call of a function object, or `new` on it, does. */
export interface Code {
  call(self: Known, args: Arguments, at: ts.Node): Known;
  /** Runs it on an object that is made already. Without it, `new` throws. */
  construct?(self: Known, args: Arguments, at: ts.Node): Known;
  /** The object that `new` makes. */
  create?(at: ts.Node): AbstractObject;
  /** A class: a call without `new` throws. */
  readonly isClass?: boolean;
}

/** The property that the language gives an object, by name. */
export type Inherent = (name: string) => Known | undefined;

/** How an object starts out. */
export interface Shape {
  /** The type to show. */
  readonly name: string;
  readonly prototype?: Known;
  readonly code?: Code;
  readonly inherent?: Inherent;
  /** An array, or another object that the language iterates by itself. */
  readonly isIterable?: boolean;
  readonly isBuiltIn?: boolean;
}

export class AbstractObject {
  readonly #properties = new Map<string, Cell>();
  readonly #accessors: Record<Accessor, Map<string, Cell>> = { get: new Map(), set: new Map() };
  /** Values stored under an index, and under a key the file does not spell. */
  readonly elements: Cell;
  readonly #others: Cell;
  readonly prototypes: Cell;
  /** What iterating it gives besides its elements. */
  readonly iterated: Cell;
  /** Properties that every such object has before anything can read them. */
  readonly #always = new Set<string>();
  readonly #removed = new Set<Key>();

  constructor(
    /** The code that creates it, or the path of a built-in. */
    readonly at: ts.Node | string,
    private readonly shape: Shape,
    private readonly growth: Growth,
  ) {
    this.elements = new Cell(growth);
    this.#others = new Cell(growth);
    this.prototypes = new Cell(growth);
    this.iterated = new Cell(growth);
  }

  get name(): string {
    return this.shape.name;
  }

  get code(): Code | undefined {
    return this.shape.code;
  }

  get isIterable(): boolean {
    return this.shape.isIterable === true;
  }

  get isBuiltIn(): boolean {
    return this.shape.isBuiltIn === true;
  }

  store(key: Key, value: Known, run: Run): void {
    // An index past the end leaves a hole.
    if (this.isIterable && spells(key, "0")) this.iterated.add(UNDEFINED);
    this.#cellFor(key).add(value);
    for (const each of this.chain()) for (const setter of each.#found(each.#accessors.set, key)) run(setter);
  }

  define(accessor: Accessor, key: Key, fn: Known): void {
    if (fn.types.size === 0 && !fn.open) return;
    this.#cellIn(this.#accessors[accessor], typeof key === "string" ? key : "").add(fn);
  }

  /** The property is there from the start, so a read does not give undefined. */
  always(name: string): void {
    this.#always.add(name);
  }

  remove(key: Key): void {
    if (this.#removed.has(key)) return;
    this.#removed.add(key);
    this.growth.count++;
  }

  #isAlways(name: string): boolean {
    return this.#always.has(name) && ![...this.#removed].some((key) => spells(key, name));
  }

  /** Adds to `found` the values a read can give, from the object or its prototypes, or `absent`. */
  read(key: Key, run: Run, found: Cell, absent = UNDEFINED, seen = new Set<AbstractObject>()): void {
    if (seen.has(this)) return;
    seen.add(this);
    for (const cell of this.#found(this.#properties, key)) found.add(cell);
    const [getters, setters] = [this.#found(this.#accessors.get, key), this.#found(this.#accessors.set, key)];
    for (const getter of getters) found.add(run(getter));
    if (setters.length > getters.length) found.add(UNDEFINED);
    found.add(this.#others);
    if (key === INDEX || key === ANY || isIndexName(key)) found.add(this.elements);
    if (typeof key === "string" && this.#isAlways(key)) return;
    const inherent = typeof key === "string" ? this.shape.inherent?.(key) : undefined;
    if (inherent) return found.add(inherent);
    for (const prototype of objectsOf(this.prototypes)) prototype.read(key, run, found, absent, seen);
    found.add(openPart(this.prototypes));
    found.add(absent);
  }

  /** The object and those it inherits from. */
  chain(found = new Set<AbstractObject>()): ReadonlySet<AbstractObject> {
    if (found.has(this)) return found;
    found.add(this);
    for (const prototype of objectsOf(this.prototypes)) prototype.chain(found);
    return found;
  }

  accessors(accessor: Accessor): Known {
    return join(...this.#accessors[accessor].values());
  }

  /** The file stores `value` in a property. */
  holds(value: Type): boolean {
    const cells = [...this.#properties.values(), ...this.#accessors.get.values(), this.#others, this.elements];
    return cells.some(({ types }) => types.has(value));
  }

  /** The names of the properties the file stores, or undefined where it does not spell them all. */
  names(): string[] | undefined {
    const isSpelled = [this.#others, this.elements].every(({ types, open }) => types.size === 0 && !open);
    const names = [...this.#properties.keys(), ...this.#accessors.get.keys()];
    return isSpelled && !names.includes("") ? names.filter((name) => !name.startsWith("@@")) : undefined;
  }

  #cellFor(key: Key): Cell {
    if (key === INDEX) return this.elements;
    return key === ANY ? this.#others : this.#cellIn(this.#properties, key);
  }

  #cellIn(cells: Map<string, Cell>, name: string): Cell {
    if (!cells.has(name)) cells.set(name, new Cell(this.growth));
    return cells.get(name)!;
  }

  #found(cells: ReadonlyMap<string, Cell>, key: Key): Cell[] {
    if (typeof key === "string") {
      return [cells.get(key), cells.get("")].filter((cell) => cell !== undefined);
    }
    return [...cells].filter(([name]) => name === "" || spells(key, name)).map(([, cell]) => cell);
  }
}
