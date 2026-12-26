// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8869) The objects a file creates, one for each place that creates them, and what is stored in their properties.
import type ts from "typescript";
import type { Audit } from "./audit.js";
import { AFTER_THE_FILE, BEFORE_THE_FILE, type Clock } from "./clock.js";
import type { Context } from "./contexts.js";
import { bothFields, type Fields, type Start, type StartOrder } from "./constructor-fields.js";
import { isIndexName } from "./slot-names.js";
import { join, type Known, NONE, objectsOf, type Open, openPart, type Type, UNDEFINED, wider } from "./known.js";

import { type Certainty, PropertyValues } from "./property-values.js";

/** Counts every value that arrives at a place it had not reached: the analysis is done when a round adds none. */
export class Growth {
  count = 0;
  /** Which walk over the code this is. */
  round = 0;
}

/** An open value can be any object that code outside the file has, so it does not list them. */
const isListed = (type: Type): boolean => typeof type === "string" || !type.isHandedOut;

/** A place that holds values. What it can hold only grows. */
export class Cell implements Known {
  readonly types = new Set<Type>();
  open?: Open;
  constructor(private readonly growth = new Growth()) {}

  add(value: Known): void {
    const widest = wider(this.open, value.open);
    if (widest !== this.open) {
      this.open = widest;
      this.growth.count++;
      for (const type of this.types) if (!isListed(type)) this.types.delete(type);
    }
    const before = this.types.size;
    for (const type of value.types) if (!this.open || isListed(type)) this.types.add(type);
    this.growth.count += this.types.size - before;
  }
}

/** A property the file names, or one it does not: an array index, or any key at all. */
export type Key = string | typeof INDEX | typeof ANY;
export const INDEX: unique symbol = Symbol("index");
/** Taken to be no property that the language gives every object, such as `constructor`. */
export const ANY: unique symbol = Symbol("any key");
/** The reasons to `list` an object where the file reads or stores an index, or a key that it does not spell. */
export const UNSPELLED = {
  read: "property whose name is not spelled",
  store: "store under a name that is not spelled",
} as const;
/** Symbols are not told apart. */
export const SYMBOL = "@@symbol";

/** The object that the value always is, where the analysis stands for no other one by it. */
export function oneObject({ types, open }: Known): AbstractObject | undefined {
  const [object, ...others] = types;
  const isOne = !open && others.length === 0 && typeof object === "object" && object.origin.isOnlyOne();
  return isOne ? object : undefined;
}

export const isIndex = (key: Key): boolean => typeof key !== "string" || isIndexName(key);
/** Whether code that spells `key` can mean the property `name`. */
const spells = (key: Key, name: string): boolean =>
  key === ANY ? !name.startsWith("@@") : key === INDEX ? isIndexName(name) : key === name;

export type Accessor = "get" | "set";

/** The function that a read runs and the one that a store runs, where there is one. */
export type OnlyAccessors = { readonly [accessor in Accessor]?: AbstractObject };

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
  /** What runs on that object. */
  readonly start?: Start;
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
  readonly unspelled?: () => Known | undefined;
  /** An array, or another object that the language iterates by itself. */
  readonly isIterable?: boolean;
  readonly isBuiltIn?: boolean;
}

/** What has been found so far, and when the code runs that is walked. */
export interface Progress {
  readonly growth: Growth;
  readonly clock: Clock;
  readonly audit?: Audit;
}

/** Where an object comes from. */
export interface Origin {
  /** The code that creates it, or the path of a built-in. */
  readonly at: ts.Node | string;
  /** The same, told apart by context. */
  readonly site: object | string;
  /** The call of start-up code that the creating code belongs to, where it is told apart by it. */
  readonly context?: Context;
  /** The code that creates it runs once. */
  isOnlyOne(): boolean;
}

export class AbstractObject {
  readonly #properties: PropertyValues;
  readonly #accessors: Record<Accessor, Map<string, Cell>> = { get: new Map(), set: new Map() };
  /** Values stored under an index, and under a key the file does not spell. */
  readonly elements: Cell;
  readonly #others: Cell;
  readonly prototypes: Cell;
  readonly #iterated: Cell;
  /** Properties that every such object has before anything can read them. */
  readonly #always = new Set<string>();
  /** Whether every definition of the property is certain, where there is one. */
  readonly #defined = new Map<string, boolean>();
  /** (#9664) The one define that gives each such object the property, or "several" where other code stores it too. */
  readonly #definitions = new Map<string, ts.Node | "several">();
  #start?: Fields;
  /** (#9664) What each constructor stores first, to be asked once the analysis is at its end. */
  readonly starts = new Map<AbstractObject, () => StartOrder | undefined>();
  readonly #removed = new Set<Key>();
  readonly #fixed = new Set<string>();
  #isFrozen = false;
  /** The first code that needs more than its properties by name. */
  listed?: Pick<Open, "reason" | "at">;
  /** Something needs all of its properties, and not only those under some index. */
  enumerated = false;
  /** The first moment at which it can exist. */
  born = AFTER_THE_FILE;
  #shortest = Number.POSITIVE_INFINITY;
  /** Stands for every object that code outside the file has, once this is one of them. */
  #anyHandedOut?: AbstractObject;

  constructor(
    readonly origin: Origin,
    private readonly shape: Shape,
    private readonly progress: Progress,
  ) {
    const { growth } = progress;
    this.#properties = new PropertyValues(progress.clock, () => new Cell(growth));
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

  store(key: Key, value: Known, run: Run): void {
    // An index past the end leaves a hole.
    if (this.isIterable && (isIndex(key) || key === "length")) this.#iterated.add(UNDEFINED);
    if (typeof key === "string") this.#properties.add(key, value);
    else (key === INDEX ? this.elements : this.#others).add(value);
    for (const each of this.chain()) for (const setter of each.#found(each.#accessors.set, key)) run(setter);
  }

  /** Holds `value` at `index` from the start, which leaves no hole. */
  put(index: number, value: Known): void {
    this.#properties.add(String(index), value);
  }

  /** It is the `arguments` of a call with these. */
  pass({ listed, more }: Arguments): void {
    listed.forEach((value, index) => this.put(index, value));
    if (more) this.elements.add(more);
    if (this.#shortest <= listed.length) return;
    this.#shortest = listed.length;
    this.progress.growth.count++;
  }

  /** How many arguments every call passed at least, where it is an `arguments`. */
  get shortest(): number | undefined {
    return this.#shortest === Number.POSITIVE_INFINITY ? undefined : this.#shortest;
  }

  define(accessor: Accessor, key: Key, fn: Known): void {
    if (fn.types.size === 0 && !fn.open) return;
    this.#cellIn(this.#accessors[accessor], typeof key === "string" ? key : "").add(fn);
  }

  /**
   * Code creates the property in the object itself, also where a prototype has an accessor that a store would run.
   * `isCertain`: the code can create no other one instead.
   */
  definesItself(name: string, isCertain: boolean): void {
    this.#defined.set(name, isCertain && this.#defined.get(name) !== false);
  }

  isDefined(name: string): boolean {
    return this.#defined.has(name);
  }

  isDefinedForCertain(name: string): boolean {
    return this.#defined.get(name) === true;
  }

  /** `at` gives the property to each such object, and only once. */
  defineOnce(name: string, at: ts.Node | "several"): void {
    const before = this.#definitions.get(name);
    if (before === at || before === "several") return;
    this.#definitions.set(name, before ? "several" : at);
    this.progress.growth.count++;
  }

  /** Whether one define gives the property, so that it is a plain field although a store would fail. */
  isDefinedOnce(name: string): boolean {
    const definition = this.#definitions.get(name);
    return definition !== undefined && definition !== "several" && !this.#hasAccessor(name);
  }

  /** The property is defined from the start, whatever a prototype has: a read does not give undefined. */
  always(name: string): void {
    this.#always.add(name);
  }

  /** The language gives the object the property when it creates it. */
  startWithValue(name: string, value: Known): void {
    this.#properties.add(name, value, BEFORE_THE_FILE);
    this.always(name);
  }

  /**
   * The same for all that a constructor stores first, which can turn out to be less than it looked like. Two calls in one
   * round can give different fields; only those of both stay, or the rounds would go on for ever.
   */
  startWith(names: Fields): void {
    const before = this.#start ?? "all";
    const start = bothFields(before, names);
    if (start !== "all" && (before === "all" || start.size < before.size)) this.progress.growth.count++;
    this.#start = start;
  }

  /** What the statement that runs now makes certain of the property: nothing where it may store in another object. */
  settle(name: string, certainty: Certainty | false): void {
    if (this.#properties.settle(name, certainty)) this.progress.growth.count++;
  }

  remove(key: Key): void {
    if (this.#removed.has(key)) return;
    this.#removed.add(key);
    if (this.isIterable && isIndex(key)) this.#iterated.add(UNDEFINED);
    this.progress.growth.count++;
  }

  /** `at` needs the list of its properties, or one whose name the file does not spell there. */
  list(reason: string, at: ts.Node): void {
    this.enumerated ||= reason !== UNSPELLED.read && reason !== UNSPELLED.store;
    if (this.listed) return;
    this.listed = { reason, at };
    this.progress.growth.count++;
  }

  /** A property that a store does not change, or not in the usual way. */
  fix(name: string): void {
    if (this.#fixed.has(name)) return;
    this.#fixed.add(name);
    this.progress.growth.count++;
  }

  /** The same for all of its properties, and none can be added. */
  freeze(): void {
    if (this.#isFrozen) return;
    this.#isFrozen = true;
    this.progress.growth.count++;
  }

  /** Can keep a store from creating or changing the property, here or in an object that inherits from it. */
  isFixed(name: string): boolean {
    return this.#isFrozen || this.#fixed.has(name) || this.#hasAccessor(name);
  }

  /** What the object itself holds under `name`, with undefined where that can be read before it is stored. */
  own(name: string): Known {
    return join(this.#properties.get(name) ?? NONE, this.isAlways(name) ? NONE : UNDEFINED);
  }

  /** What stores give the object under `name`. */
  stored(name: string): Known {
    return this.#properties.get(name) ?? NONE;
  }

  /** What they give it under some index. */
  storedElements(): Known {
    return join(...this.#held(INDEX), this.elements, this.#others);
  }

  /** The last moment at which the object can get another value for `name`. */
  lastStore(name: string): number {
    return this.origin.isOnlyOne() ? this.#properties.lastStore(name) : AFTER_THE_FILE;
  }

  /** The one moment at which this object gets a value for `name`, as a plain property and from the file's own code. */
  onlyStore(name: string): number | undefined {
    return this.#isOnlyFromStores(name) ? this.#properties.onlyStore(name) : undefined;
  }

  /** (#9454) The one object that every store under `name` gives. */
  onlyStoredObject(name: string): AbstractObject | undefined {
    return this.#isOnlyFromStores(name) ? oneObject(this.#properties.get(name) ?? NONE) : undefined;
  }

  /** Whether this is one object, and a read of `name` finds what the file's own code has stored in it or nothing. */
  #isOnlyFromStores(name: string): boolean {
    const isPlain = !this.isHandedOut && !this.isFixed(name) && this.names() !== undefined;
    return isPlain && this.origin.isOnlyOne() && !this.#isGiven(name);
  }

  /** Whether a read can find `name` without a store in this object: a store then fails where that is read-only. */
  #isGiven(name: string): boolean {
    const isAbove = [...this.chain()].some((above) => above !== this && above.offers(name));
    return isAbove || this.prototypes.open !== undefined || this.shape.inherent?.(name) !== undefined;
  }

  /** Whether a read of `name` can find something, in the object or above it. */
  canHave(name: string): boolean {
    return this.isHandedOut || this.stores(name) || this.#isGiven(name);
  }

  /** Whether an object that inherits from this one can find something here under `name`. */
  offers(name: string): boolean {
    return this.stores(name) || this.isFixed(name) || this.shape.inherent?.(name) !== undefined;
  }

  /** Whether the file can have given the object something under `name`. */
  stores(name: string): boolean {
    const unspelled = isIndexName(name) ? [this.#others, this.elements] : [this.#others];
    const others = unspelled.some(({ types, open }) => types.size > 0 || open !== undefined);
    return others || this.#properties.get(name) !== undefined || this.#hasAccessor(name);
  }

  /** Code outside the file has it, so what happens to `anyHandedOut` can happen to it. */
  release(anyHandedOut: AbstractObject): void {
    this.#anyHandedOut = anyHandedOut;
  }

  get isHandedOut(): boolean {
    return this.#anyHandedOut !== undefined;
  }

  isAlways(name: string): boolean {
    if (this.isRemoved(name) || this.#anyHandedOut?.isRemoved(name)) return false;
    if (this.#always.has(name)) return true;
    // What only later statements store is not there yet, also where the constructor seems never to come to its end.
    const isStarted = this.#start === "all" ? this.#properties.current(name, false).length > 0 : this.#start?.has(name);
    // A store runs an inherited accessor instead of creating the property.
    return (
      (isStarted || this.#isSettled(name)) && ![...this.chain()].some((above) => above !== this && above.isFixed(name))
    );
  }

  /** A statement has seen to it that the object itself has the property, which nothing can have kept from doing so. */
  #isSettled(name: string): boolean {
    const certainty = this.#properties.certainty(name);
    if (!certainty || this.shape.inherent?.(name) !== undefined) return false;
    // A condition that finds the value of a prototype keeps the statement from storing one in the object itself.
    const isFound = (each: AbstractObject): boolean =>
      certainty === "present" && (each.prototypes.open !== undefined || (each !== this && each.offers(name)));
    return ![...this.chain()].some((each) => each.isFixed(name) || isFound(each));
  }

  isRemoved(name: string): boolean {
    return [...this.#removed].some((key) => spells(key, name));
  }

  /** Reading or storing the property can call a function. */
  runsCode(name: string): boolean {
    return [...this.chain()].some((each) => each.#hasAccessor(name));
  }

  #hasAccessor(name: string): boolean {
    const { get, set } = this.#accessors;
    return this.#found(get, name).length > 0 || this.#found(set, name).length > 0;
  }

  /** Adds to `found` the values a read can give, from the object or its prototypes, or `absent`. */
  read(key: Key, run: Run, found: Cell, absent = UNDEFINED, seen = new Set<AbstractObject>()): void {
    if (seen.has(this)) return;
    seen.add(this);
    for (const cell of this.#held(key)) found.add(cell);
    const [getters, setters] = [this.#found(this.#accessors.get, key), this.#found(this.#accessors.set, key)];
    for (const getter of getters) found.add(run(getter));
    if (setters.length > getters.length) found.add(UNDEFINED);
    found.add(this.#others);
    if (isIndex(key)) found.add(this.elements);
    if (key === ANY) found.add(this.shape.unspelled?.() ?? NONE);
    this.#anyHandedOut?.read(key, run, found, NONE, seen);
    if (typeof key === "string" && this.isAlways(key)) return;
    const inherent = typeof key === "string" ? this.shape.inherent?.(key) : undefined;
    if (inherent) {
      found.add(inherent);
      if (!this.isRemoved(key as string)) return;
    }
    const above = objectsOf(this.prototypes);
    for (const prototype of above) prototype.read(key, run, found, absent, seen);
    const unknown = openPart(this.prototypes);
    found.add(this.progress.audit?.propertyOf(unknown, key) ?? unknown);
    if (above.length === 0 || this.prototypes.types.has("null") || typeof key !== "string") found.add(absent);
  }

  /** `object.__proto__ = …` gives it another prototype. */
  get hasSetPrototype(): boolean {
    return (
      this.prototypes.open !== undefined || [...this.chain()].some(({ origin: { at } }) => at === "Object.prototype")
    );
  }

  /** The object and those it inherits from. */
  chain(found = new Set<AbstractObject>()): ReadonlySet<AbstractObject> {
    if (found.has(this)) return found;
    found.add(this);
    this.#anyHandedOut?.chain(found);
    for (const prototype of objectsOf(this.prototypes)) prototype.chain(found);
    return found;
  }

  /** The getter and the setter, or the one of them, that are all the object ever has under `name`. */
  onlyAccessors(name: string): OnlyAccessors | undefined {
    const stored = join(this.#properties.get(name) ?? NONE, this.#others);
    if (stored.types.size > 0 || stored.open !== undefined) return undefined;
    const found: { [accessor in Accessor]?: AbstractObject } = {};
    for (const accessor of ["get", "set"] as const) {
      const { types, open } = join(...this.#found(this.#accessors[accessor], name));
      const [fn, ...others] = types;
      if (open || others.length > 0 || typeof fn === "string") return undefined;
      if (fn) found[accessor] = fn;
    }
    return found.get || found.set ? found : undefined;
  }

  /** The names it has accessors under, with "" for one that the file does not spell. */
  accessorNames(): ReadonlySet<string> {
    return new Set([...this.#accessors.get.keys(), ...this.#accessors.set.keys()]);
  }

  /** Whether each object of the chain has one known prototype for good, or none. */
  get hasOneChain(): boolean {
    return [...this.chain()].every(({ prototypes }) => prototypes.types.size <= 1 && !prototypes.open);
  }

  accessors(accessor: Accessor): Known {
    return join(...this.#accessors[accessor].values());
  }

  /** All that is stored in its properties. */
  held(): Known {
    return join(...this.#properties.all(), ...this.#accessors.get.values(), this.#others, this.elements);
  }

  /** What is stored under keys that are not spelled. */
  get storedAnywhere(): Known {
    return this.#others;
  }

  /** What the object itself can hold under some index. */
  indexed(): Known {
    return join(this.storedElements(), this.iterated);
  }

  /** All that is stored, with the key of each. */
  *entries(): Iterable<[Key, Known]> {
    for (const name of this.#properties.names()) yield [name, this.#properties.get(name)!];
    yield [ANY, join(this.#others, ...this.#accessors.get.values())];
    yield [INDEX, this.elements];
  }

  /** The names of the properties the file stores, or undefined where it does not spell them all. */
  names(): string[] | undefined {
    const isSpelled = [this.#others, this.elements].every(({ types, open }) => types.size === 0 && !open);
    const names = [...this.#properties.names(), ...this.#accessors.get.keys()];
    const others = this.#anyHandedOut ? this.#anyHandedOut.names() : [];
    return isSpelled && others && !names.includes("")
      ? [...names, ...others].filter((name) => name === SYMBOL || !name.startsWith("@@"))
      : undefined;
  }

  #held(key: Key): readonly Cell[] {
    if (typeof key !== "string")
      return this.#properties.names().flatMap((name) => (spells(key, name) ? [this.#properties.get(name)!] : []));
    return this.#properties.current(key, this.#isSettled(key));
  }

  #cellIn(cells: Map<string, Cell>, name: string): Cell {
    if (!cells.has(name)) cells.set(name, new Cell(this.progress.growth));
    return cells.get(name)!;
  }

  #found(cells: ReadonlyMap<string, Cell>, key: Key): Cell[] {
    if (typeof key === "string") {
      return [cells.get(key), cells.get("")].filter((cell) => cell !== undefined);
    }
    return [...cells].filter(([name]) => name === "" || spells(key, name)).map(([, cell]) => cell);
  }
}
