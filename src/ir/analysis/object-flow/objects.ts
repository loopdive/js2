// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8869) The objects a file creates, one for each place that creates them, and what is stored in their properties.
import type { ts } from "../../../ts-api.js";
import { Cell, type Growth } from "./cell.js";
import type { Copy } from "./copies.js";
import { Property, type StoreAt } from "./property.js";
import type { Time } from "./start-order.js";
import { join, type Known, NONE, objectsOf, type Open, openPart, type Type, UNDEFINED } from "./known.js";

/** A property the file names, or one it does not: an array index, or any key at all. */
export type Key = string | typeof INDEX | typeof ANY;
export const INDEX: unique symbol = Symbol("index");
/** Taken to be no property that the language gives every object, such as `constructor`. */
export const ANY: unique symbol = Symbol("any key");
/** Symbols are not told apart. */
export const SYMBOL = "@@symbol";

/** The name of a property that a number spells. */
export const isIndexName = (name: string): boolean => String(Number(name)) === name;
const isIndex = (key: Key): boolean => typeof key !== "string" || isIndexName(key);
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
type Inherent = (name: string) => Known | undefined;

/** How an object starts out. */
export interface Shape {
  /** The type to show. */
  readonly name: string;
  readonly prototype?: Known;
  readonly code?: Code;
  readonly inherent?: Inherent;
  /** What a key that the file does not spell can give of those properties. */
  readonly unspelled?: Known;
  /** An array, or another object that the language iterates by itself. */
  readonly isIterable?: boolean;
  readonly isBuiltIn?: boolean;
}

export class AbstractObject {
  readonly #properties = new Map<string, Property>();
  readonly #accessors: Record<Accessor, Map<string, Cell>> = { get: new Map(), set: new Map() };
  /** Values stored under an index, and under a key the file does not spell. */
  readonly elements: Cell;
  readonly #others: Cell;
  readonly prototypes: Cell;
  readonly #iterated: Cell;
  /** Properties that every such object has before anything can read them. */
  readonly #always = new Set<string>();
  /** No call of its constructor is known to end. Undefined for an object without one. */
  #isUnfinished?: boolean;
  readonly #removed = new Set<Key>();
  /** Stands for every object that code outside the file has, once this is one of them. */
  #anyHandedOut?: AbstractObject;

  constructor(
    /** The code that creates it, or the path of a built-in. */
    readonly at: ts.Node | string,
    private readonly shape: Shape,
    private readonly growth: Growth,
    /** When the code that is walked runs. */
    private readonly now: () => Time,
    /** The copy of the code around it that creates it. */
    readonly copy?: Copy,
    /** It is one object, and not all that a place makes one after the other. */
    readonly isMadeOnce = false,
  ) {
    this.elements = new Cell(growth);
    this.#others = new Cell(growth);
    this.prototypes = new Cell(growth);
    this.#iterated = new Cell(growth);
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

  /** Its built-in methods change what it holds. */
  get isContainer(): boolean {
    return this.isIterable || /Map|Set/.test(this.name);
  }

  get isBuiltIn(): boolean {
    return this.shape.isBuiltIn === true;
  }

  /** What iterating it gives besides its elements. */
  get iterated(): Known {
    return this.#anyHandedOut ? join(this.#iterated, this.#anyHandedOut.iterated) : this.#iterated;
  }

  store(key: Key, value: Known, run: Run, at: StoreAt = {}): void {
    // An index past the end leaves a hole.
    if (this.isIterable && (isIndex(key) || key === "length")) this.#iterated.add(UNDEFINED);
    if (key === INDEX) this.elements.add(value);
    else if (key === ANY) this.#others.add(value);
    else {
      if (!this.#properties.has(key)) this.#properties.set(key, new Property(this.growth));
      this.#properties.get(key)!.add(value, at);
    }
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

  /** `always` for what its constructor stores first in each call, undefined where no call is known to end yet. */
  startWith(names: ReadonlySet<string> | undefined): void {
    if (!names) {
      this.#isUnfinished ??= true;
      return;
    }
    const isFirst = this.#isUnfinished !== false;
    this.#isUnfinished = false;
    if (isFirst) for (const name of names) this.#always.add(name);
    const less = [...this.#always].filter((name) => !names.has(name));
    for (const name of less) this.#always.delete(name);
    if (isFirst || less.length > 0) this.growth.count++;
  }

  remove(key: Key): void {
    if (this.#removed.has(key)) return;
    this.#removed.add(key);
    if (this.isIterable && isIndex(key)) this.#iterated.add(UNDEFINED);
    this.growth.count++;
  }

  /** Code outside the file has it, so what happens to `anyHandedOut` can happen to it. */
  release(anyHandedOut: AbstractObject): void {
    this.#anyHandedOut = anyHandedOut;
  }

  get isHandedOut(): boolean {
    return this.#anyHandedOut !== undefined;
  }

  /** Every such object has the property before anything can read it. */
  isAlways(name: string): boolean {
    return this.#always.has(name) && this.#isLeftAlone(name);
  }

  /** Nothing takes the property away, and no accessor stands in its place. */
  #isLeftAlone(name: string): boolean {
    if (this.isRemoved(name) || this.#anyHandedOut?.isRemoved(name)) return false;
    // A store runs an inherited accessor instead of creating the property.
    return ![...this.chain()].some((above) => above !== this && above.#hasAccessor(name));
  }

  isRemoved(name: string): boolean {
    return [...this.#removed].some((key) => spells(key, name));
  }

  #hasAccessor(name: string): boolean {
    const { get, set } = this.#accessors;
    return this.#found(get, name).length > 0 || this.#found(set, name).length > 0;
  }

  /** Adds to `found` the values a read can give, from the object or its prototypes, or `absent`. */
  read(key: Key, run: Run, found: Cell, absent = UNDEFINED, seen = new Set<AbstractObject>()): void {
    if (seen.has(this)) return;
    seen.add(this);
    const property = typeof key === "string" ? this.#properties.get(key)?.at(this.now()) : undefined;
    if (property) found.add(property.value);
    else for (const { all } of this.#found(this.#properties, key)) found.add(all);
    const [getters, setters] = [this.#found(this.#accessors.get, key), this.#found(this.#accessors.set, key)];
    for (const getter of getters) found.add(run(getter));
    if (setters.length > getters.length) found.add(UNDEFINED);
    found.add(this.#others);
    if (isIndex(key)) found.add(this.elements);
    if (key === ANY && this.shape.unspelled) found.add(this.shape.unspelled);
    this.#anyHandedOut?.read(key, run, found, NONE, seen);
    if (typeof key === "string" && (property?.isThere ? this.#isLeftAlone(key) : this.isAlways(key))) return;
    const inherent = typeof key === "string" ? this.shape.inherent?.(key) : undefined;
    if (inherent) {
      found.add(inherent);
      return;
    }
    const missing = this.#isUnfinished ? NONE : absent;
    for (const prototype of objectsOf(this.prototypes)) prototype.read(key, run, found, missing, seen);
    found.add(openPart(this.prototypes));
    found.add(missing);
  }

  /** The object and those it inherits from. */
  chain(found = new Set<AbstractObject>()): ReadonlySet<AbstractObject> {
    if (found.has(this)) return found;
    found.add(this);
    this.#anyHandedOut?.chain(found);
    for (const prototype of objectsOf(this.prototypes)) prototype.chain(found);
    return found;
  }

  accessors(accessor: Accessor): Known {
    return join(...this.#accessors[accessor].values());
  }

  /** All that is stored in its properties. */
  held(): Known {
    return join(...this.#stored(), ...this.#accessors.get.values(), this.#others, this.elements);
  }

  /** What is stored under each name that the file spells. */
  own(): ReadonlyMap<string, Known> {
    return new Map([...this.#properties].map(([name, { all }]) => [name, all]));
  }

  /** Code stores something under a key that the file does not spell, or takes a property away. */
  get isOpenEnded(): boolean {
    return [this.#others, this.elements].some(({ types, open }) => types.size > 0 || open) || this.#removed.size > 0;
  }

  get hasAccessors(): boolean {
    return this.#accessors.get.size + this.#accessors.set.size > 0;
  }

  /** The names of the properties the file stores, or undefined where it does not spell them all. */
  names(): string[] | undefined {
    const isSpelled = [this.#others, this.elements].every(({ types, open }) => types.size === 0 && !open);
    const names = [...this.#properties.keys(), ...this.#accessors.get.keys()];
    const others = this.#anyHandedOut ? this.#anyHandedOut.names() : [];
    return isSpelled && others && !names.includes("")
      ? [...names, ...others].filter((name) => name === SYMBOL || !name.startsWith("@@"))
      : undefined;
  }

  #stored = (): Known[] => [...this.#properties.values()].map(({ all }) => all);

  #cellIn(cells: Map<string, Cell>, name: string): Cell {
    if (!cells.has(name)) cells.set(name, new Cell(this.growth));
    return cells.get(name)!;
  }

  #found<T>(cells: ReadonlyMap<string, T>, key: Key): T[] {
    if (typeof key === "string") {
      return [cells.get(key), cells.get("")].filter((cell) => cell !== undefined);
    }
    return [...cells].filter(([name]) => name === "" || spells(key, name)).map(([, cell]) => cell);
  }
}
