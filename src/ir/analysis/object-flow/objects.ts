// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8869) The objects a file creates, one for each place that creates them, and what is stored in their properties.
import type ts from "typescript";
import { ts as api } from "../../../ts-api.js";
import type { AnalysisWork } from "./analysis-work.js";
import type { Audit } from "./audit.js";
import { AFTER_THE_FILE, BEFORE_THE_FILE, type Clock } from "./clock.js";
import type { Context } from "./contexts.js";
import { bothFields, type Fields, type Start, type StartOrder } from "./constructor-fields.js";
import { Answer, Fact, Growth } from "./facts.js";
import {
  isNothing,
  join,
  keep,
  type Known,
  NONE,
  objectsOf,
  type Open,
  openPart,
  textOf,
  type Type,
  UNDEFINED,
  wider,
} from "./known.js";
import {
  ANY,
  canNameSlot,
  type Certainty,
  INDEX,
  isIndexName,
  isPrivate,
  type Key,
  NUMBERED,
  PropertyValues,
  spells,
  SYMBOL,
} from "./property-values.js";
import { blurred, marksOf } from "./texts.js";

export { ANY, canNameSlot, INDEX, isIndexName, isPrivate, type Key, NUMBERED, SYMBOL };

/** An open value can be any object that code outside the file has, so it does not list them. */
const isListed = (type: Type): boolean => typeof type === "string" || !type.isHandedOut || type.isTracked;

/** A place that holds values. What it can hold only grows. */
export class Cell extends Fact implements Known {
  readonly #types = new Set<Type>();
  #open?: Open;

  constructor(growth = new Growth()) {
    super(growth);
  }

  get types(): ReadonlySet<Type> {
    this.read();
    return this.#types;
  }

  get open(): Open | undefined {
    this.read();
    return this.#open;
  }

  /** (#10885) Keeps the texts apart only while they are few. */
  #blur(): void {
    const types = blurred(this.#types, this.growth.everywhere);
    if (types === this.#types) return;
    for (const type of this.#types) if (!types.has(type)) this.#types.delete(type);
    for (const type of types) this.#types.add(type);
  }

  add(value: Known): void {
    const widest = wider(this.#open, value.open);
    if (widest !== this.#open) {
      this.#open = widest;
      this.changed();
      for (const type of this.#types) if (!isListed(type)) this.#types.delete(type);
    }
    const before = this.#types.size;
    const isAnyText = this.#types.has("string");
    for (const type of value.types) {
      if (this.#types.has(type) || (widest && !isListed(type))) continue;
      if (!isAnyText || textOf(type) === undefined) this.#types.add(type);
      else for (const mark of marksOf(type, this.growth.everywhere)) this.#types.add(mark);
    }
    if (this.#types.size === before) return;
    this.growth.values += this.#types.size - before;
    this.#blur();
    this.changed();
  }
}

/** The reasons to `list` an object where the file reads or stores an index, or a key that it does not spell. */
export const UNSPELLED = {
  read: "property whose name is not spelled",
  store: "store under a name that is not spelled",
} as const;

/** What code can spell with a key that is any text or any symbol. */
export const UNKNOWN_KEYS: readonly Key[] = [ANY, SYMBOL];

/** The object that the value always is, where the analysis stands for no other one by it. */
export function oneObject({ types, open }: Known): AbstractObject | undefined {
  const [object, ...others] = types;
  const isOne = !open && others.length === 0 && typeof object === "object" && object.origin.isOnlyOne();
  return isOne ? object : undefined;
}

/** The key of an ordinary property. One that looks like a private name counts as one that the file does not spell. */
export const ordinaryKey = (key: Key): Key => (isPrivate(key) ? ANY : key);

/** Whether it can be the key of an element. */
export const isIndex = (key: Key): boolean => typeof key !== "string" || isIndexName(key);

/** (#10751) Whether the key only means elements, or names that end like one. */
export const meansOnlyElements = (key: Key): boolean =>
  typeof key === "string" ? isIndexName(key) : key === INDEX || key === NUMBERED;

/** Whether code that spells the one and code that spells the other can mean the same property. */
export function canMeet(one: Key, other: Key): boolean {
  if (typeof one === "string") return one === other || (typeof other !== "string" && canMeet(other, one));
  return one === ANY || typeof other !== "string" || spells(one, other);
}

export type Accessor = "get" | "set";

/** The function that a read runs and the one that a store runs, where there is one. */
export type OnlyAccessors = { readonly [accessor in Accessor]?: AbstractObject };

/** How a property is read or written: `run` calls the accessors found on the way. */
export type Run = (accessor: Known) => Known;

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
  /** (#9674) It does not name that object, which nothing gets where the code always returns another one. */
  readonly ignoresThis?: boolean;
  /** A class: a call without `new` throws. */
  readonly isClass?: boolean;
  /** (#10700) Whether one call on `self` and other such objects says no less than a call on each. */
  canShareCall?(self: Known, at: ts.Node): boolean;
}

/** A property the language gives the object. Only a read supplies `run` to invoke a getter on the receiver. */
type Inherent = (name: string, run?: Run) => Known | undefined;

/** How an object starts out. */
export interface Shape {
  /** The type to show. */
  readonly name: string;
  readonly prototype?: Known;
  readonly code?: Code;
  readonly inherent?: Inherent;
  /** Names that can be such properties, where the language gives only these. */
  readonly inherentNames?: readonly string[];
  /** What a key that the file does not spell can give of those properties. */
  readonly unspelled?: (key: typeof ANY | typeof NUMBERED, run: Run) => Known | undefined;
  /** An array, or another object that the language iterates by itself. */
  readonly isIterable?: boolean;
  /**
   * (#9765) All that a typed array can hold: what is stored in it is converted to this. An instance of a class of the
   * file has none, because the parent of the class can be another one from time to time.
   */
  readonly element?: Known;
  readonly isBuiltIn?: boolean;
  readonly isOfClass?: boolean;
  /** (#10161) It stands for one of several objects of the language, and what is stored in one is not in the other. */
  readonly isOneOfMany?: boolean;
  /** (#9859) The global object as `this` of a sloppy function that other code calls without an object. */
  readonly isByMistake?: boolean;
}

/** What has been found so far, and when the code runs that is walked. */
export interface Progress {
  readonly growth: Growth;
  readonly clock: Clock;
  readonly audit?: Audit;
  readonly work?: AnalysisWork;
  readonly outside: { alsoIn(builtIn: AbstractObject): readonly AbstractObject[] };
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
  /** All that it is besides the values in its cells. */
  readonly #state: Fact;
  readonly #properties: PropertyValues;
  readonly #accessors: Record<Accessor, Map<string, Cell>> = { get: new Map(), set: new Map() };
  /** Values stored under an index or, where `#elementKey` says so, a name that ends in a digit. */
  readonly elements: Cell;
  #elementKey: typeof INDEX | typeof NUMBERED = INDEX;
  /** Values stored under a key the file does not spell. */
  readonly #others: Cell;
  readonly prototypes: Cell;
  readonly #firstParents = new Set<AbstractObject>();
  readonly #iterated: Cell;
  /** Properties that every such object has before anything can read them. */
  readonly #always = new Set<string>();
  /** When the last definition of the property has run for certain, where there is one. */
  readonly #defined = new Map<string, number>();
  /** (#9664) The one define that gives each such object the property, or "several" where other code stores it too. */
  readonly #definitions = new Map<string, ts.Node | "several">();
  /** Those of them that no store changes. */
  readonly #readOnly = new Set<string>();
  #start?: Fields;
  /** (#9664) What each constructor stores first, to be asked once the analysis is at its end. */
  readonly starts = new Map<AbstractObject, () => StartOrder | undefined>();
  readonly #removed = new Set<Key>();
  /** The accesses that store a property, or undefined where something else does too. */
  readonly #accesses = new Map<string, Set<ts.PropertyAccessExpression> | undefined>();
  /** The names that code stores otherwise than under a key in brackets. */
  readonly #spelled = new Set<string>();
  /** (#10886) Properties for which its struct has no slot, so that they are with the elements: `sealedLayouts` says which. */
  beside: ReadonlySet<string> = new Set();
  readonly #fixed = new Set<string>();
  #isFrozen = false;
  /** The first code that needs more than its properties by name. */
  listed?: Pick<Open, "reason" | "at">;
  /** Something needs all of its properties, and not only those under some index. */
  enumerated = false;
  /** The keys without a name under which the file's own accesses store. */
  readonly #indexedBy = new Set<Key>();
  /** Something else than such stores needs more than its properties by name. */
  #isListedOtherwise = false;
  /** (#10751) An access of the file reads it under a key that can be any name. */
  isReadUnderAny = false;
  /** The first moment at which it can exist. */
  born = AFTER_THE_FILE;
  #shortest = Number.POSITIVE_INFINITY;
  isHandedOut = false;
  /** Where a file can make any object the prototype of any other, it is long, and every access asks for it. */
  readonly #chain: Answer<ReadonlySet<AbstractObject>>;
  /** Stands for every other object that code outside the file has, once this is one of them. */
  #anyHandedOut?: AbstractObject;

  constructor(
    readonly origin: Origin,
    private readonly shape: Shape,
    private readonly progress: Progress,
  ) {
    const { growth } = progress;
    this.#state = new Fact(growth);
    this.#chain = new Answer(growth);
    this.#properties = new PropertyValues(progress.clock, growth, () => new Cell(growth));
    this.elements = new Cell(growth);
    this.#others = new Cell(growth);
    this.prototypes = new Cell(growth);
    this.#iterated = new Cell(growth);
    if (shape.element) this.elements.add(shape.element);
  }

  get name(): string {
    return this.shape.name;
  }

  get code(): Code | undefined {
    return this.shape.code;
  }

  /** (#9655) The `prototype` that a function or a class of the program starts with. */
  get isOfClass(): boolean {
    return this.shape.isOfClass === true;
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

  get isOneOfMany(): boolean {
    return this.shape.isOneOfMany === true;
  }

  get isByMistake(): boolean {
    return this.shape.isByMistake === true;
  }

  /** What iterating it gives besides its elements. */
  get iterated(): Known {
    if (this.shape.element) return NONE;
    this.#state.read();
    return this.#anyHandedOut ? join(this.#iterated, this.#anyHandedOut.iterated) : this.#iterated;
  }

  inheritsFrom(path: string): boolean {
    for (const { origin } of this.chain()) if (origin.at === path) return true;
    return false;
  }

  /** (#9765) A typed array, or an object that inherits from what they do, as an instance of a class of the file. */
  get isTypedArray(): boolean {
    return this.shape.element !== undefined || this.inheritsFrom("%TypedArray%.prototype");
  }

  /** What a method puts into an array, a Map or a Set. */
  insert(value: Known): void {
    if (!this.shape.element) this.elements.add(value);
  }

  /** The key is that of an element of a typed array and nothing else, whatever the prototypes have. */
  #isOfElement(key: Key): boolean {
    return this.shape.element !== undefined && (key === INDEX || (typeof key === "string" && isIndexName(key)));
  }

  /**
   * `run`: absent where the property is created, which runs no setter. `access`: the target, where an assignment of the
   * file stores the value.
   */
  store(key: Key, value: Known, run?: Run, access?: ts.Node): void {
    if (this.#isOfElement(key)) return;
    if (typeof key === "string") {
      this.#noteAccess(key, access);
      if (!access || !api.isElementAccessExpression(access)) this.#noteSpelled(key);
    }
    // An index past the end leaves a hole.
    if (this.isIterable && (isIndex(key) || key === "length")) this.#iterated.add(UNDEFINED);
    if (key === NUMBERED) this.#nameElements();
    if (typeof key === "string") this.#properties.add(key, value);
    else (key === ANY ? this.#others : this.elements).add(value);
    if (run) this.runSetters(key, run);
  }

  #noteAccess(name: string, access: ts.Node | undefined): void {
    const accesses = this.#accesses.has(name) ? this.#accesses.get(name) : new Set<ts.PropertyAccessExpression>();
    const isSpelled = access && api.isPropertyAccessExpression(access);
    this.#accesses.set(name, isSpelled ? accesses?.add(access) : undefined);
  }

  #noteSpelled(name: string): void {
    if (this.#spelled.has(name)) return;
    this.#spelled.add(name);
    this.#state.changed();
  }

  /** Whether only stores under a key in brackets, which nothing says to be meant, give the object the property. */
  isOnlyUnderKeys(name: string): boolean {
    this.#state.read();
    return !this.#spelled.has(name) && !this.isFixed(name) && !this.isDefined(name) && !this.isRemoved(name);
  }

  #nameElements(): void {
    if (this.#elementKey === NUMBERED) return;
    this.#elementKey = NUMBERED;
    this.#state.changed();
  }

  runSetters(key: Key, run: Run): void {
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
    this.#state.changed();
  }

  /** How many arguments every call passed at least, where it is an `arguments`. */
  get shortest(): number | undefined {
    this.#state.read();
    return this.#shortest === Number.POSITIVE_INFINITY ? undefined : this.#shortest;
  }

  define(accessor: Accessor, key: Key, fn: Known, at: ts.Node): void {
    if (isNothing(fn)) return;
    const cell = this.#cellIn(this.#accessors[accessor], typeof key === "string" ? key : "");
    cell.add(fn);
    this.progress.work?.defines(cell, fn, key, at);
  }

  /**
   * Code creates the property in the object itself, also where a prototype has an accessor that a store would run.
   * By `moment` it has done so: before the file where the object never lacks it, and after the file where the code can
   * create another one instead.
   */
  definesItself(name: string, moment: number): void {
    this.#defined.set(name, Math.max(moment, this.#defined.get(name) ?? BEFORE_THE_FILE));
  }

  isDefined(name: string): boolean {
    return this.#defined.has(name);
  }

  isDefinedBefore(name: string, moment: number): boolean {
    return (this.#defined.get(name) ?? AFTER_THE_FILE) < moment;
  }

  /** `at` gives the property to each such object, and only once. */
  defineOnce(name: string, at: ts.Node | "several", isReadOnly = false): void {
    const before = this.#definitions.get(name);
    if (before === at || before === "several") return;
    this.#definitions.set(name, before ? "several" : at);
    if (isReadOnly) this.#readOnly.add(name);
    this.#state.changed();
  }

  /**
   * (#10886) Whether every such object has the property from the start, and no store changes it: code throws there, or
   * goes on as if nothing was.
   */
  isReadOnly(name: string): boolean {
    this.#state.read();
    return this.#readOnly.has(name) && !this.isHandedOut && this.isDefinedOnce(name) && this.isAlways(name);
  }

  /** Whether one define gives the property, so that it is a plain field although a store would fail. */
  isDefinedOnce(name: string): boolean {
    const definition = this.#definitions.get(name);
    return definition !== undefined && definition !== "several" && !this.#hasAccessor(name);
  }

  /** The property is defined from the start, whatever a prototype has: a read does not give undefined. */
  always(name: string): void {
    if (this.#always.has(name)) return;
    this.#always.add(name);
    this.#state.changed();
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
    if (this.#start && (start === "all" || (before !== "all" && start.size === before.size))) return;
    this.#start = start;
    this.#state.changed();
  }

  /** What the statement that runs now makes certain of the property: nothing where it may store in another object. */
  settle(name: string, certainty: Certainty | false): void {
    this.#properties.settle(name, certainty);
  }

  remove(key: Key): void {
    if (this.#removed.has(key)) return;
    this.#removed.add(key);
    if (this.isIterable && isIndex(key)) this.#iterated.add(UNDEFINED);
    this.#state.changed();
  }

  /**
   * `at` needs the list of its properties, or one whose name the file does not spell there. `key`: what an access of the
   * file's own code spells.
   */
  list(reason: string, at: ts.Node, key?: Key): void {
    this.enumerated ||= reason !== UNSPELLED.read && reason !== UNSPELLED.store;
    if (key === INDEX || key === NUMBERED) this.#indexedBy.add(key);
    else this.#isListedOtherwise = true;
    if (this.listed) return;
    this.listed = { reason, at };
    this.#state.changed();
  }

  /** (#10751) An access of the file's own code reads it under `key`, which has no name. */
  readUnder(key: Key): void {
    if (this.isReadUnderAny || meansOnlyElements(key)) return;
    this.isReadUnderAny = true;
    this.#state.changed();
  }

  /**
   * (#10187) Whether each name that it is stored under is spelled or that of an element, which no spelled one of `names`
   * can be. (#10751) A read under any name could tell where a struct has its elements.
   */
  tellsElementsFrom(names: readonly string[]): boolean {
    return !this.#isListedOtherwise && !this.isReadUnderAny && !names.some((name) => this.isIndexedUnder(name));
  }

  /** Whether a store that spells no name can mean `name`. */
  isIndexedUnder(name: string): boolean {
    return [...this.#indexedBy].some((key) => canMeet(key, name));
  }

  /** A property that a store does not change, or not in the usual way. */
  fix(name: string): void {
    if (this.#fixed.has(name)) return;
    this.#fixed.add(name);
    this.#state.changed();
  }

  /** The same for all of its properties, and none can be added. */
  freeze(): void {
    if (this.#isFrozen) return;
    this.#isFrozen = true;
    this.#state.changed();
  }

  /** Can keep a store from creating or changing the property, here or in an object that inherits from it. */
  isFixed(name: string): boolean {
    this.#state.read();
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

  /** The accesses that store `name`, where this is one object and only they give or take the property. */
  onlyStoringAccesses(name: string): Iterable<ts.PropertyAccessExpression> | undefined {
    return this.#isOnlyFromStores(name) && !this.#always.has(name) && !this.isRemoved(name)
      ? this.#accesses.get(name)
      : undefined;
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

  /** Whether an object that inherits from this one can find something here under `name`. */
  offers(name: string): boolean {
    return this.stores(name) || this.isFixed(name) || this.shape.inherent?.(name) !== undefined;
  }

  /** Whether the file can have given the object something under `name`. */
  stores(name: string): boolean {
    const unspelled = canMeet(this.#elementKey, name) ? [this.#others, this.elements] : [this.#others];
    return !unspelled.every(isNothing) || this.#properties.get(name) !== undefined || this.#hasAccessor(name);
  }

  /** Code outside the file has it, so what happens to `anyHandedOut` can happen to it. */
  release(anyHandedOut: AbstractObject): void {
    if (this.isHandedOut) return;
    this.isHandedOut = true;
    if (anyHandedOut !== this) this.#anyHandedOut = anyHandedOut;
    this.#state.changed();
  }

  /** The code of the program that makes it. */
  get madeBy(): ts.Node | undefined {
    const { at } = this.origin;
    return typeof at === "string" ? undefined : at;
  }

  /** An audit wants to know of it in an open value too. */
  get isTracked(): boolean {
    return this.progress.audit?.tracksObjects === true;
  }

  isAlways(name: string): boolean {
    this.#state.read();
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
    this.#state.read();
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
    if (this.#isOfElement(key)) {
      found.add(join(this.elements, absent));
      return;
    }
    this.#state.read();
    for (const cell of this.#held(key)) found.add(cell);
    // (#10715) The language gives it to a class for good.
    if (key === "prototype" && this.code?.isClass) return;
    const [getters, setters] = [this.#found(this.#accessors.get, key), this.#found(this.#accessors.set, key)];
    for (const getter of getters) found.add(run(getter));
    if (setters.length > getters.length) found.add(UNDEFINED);
    found.add(this.#others);
    if (canMeet(this.#elementKey, key)) found.add(this.elements);
    if (key === ANY || key === NUMBERED) found.add(this.shape.unspelled?.(key, run) ?? NONE);
    const others = this.#standIns();
    for (const other of others) other.read(key, run, found, NONE, seen);
    if (typeof key === "string" && this.isAlways(key)) return;
    const inherent = typeof key === "string" ? this.shape.inherent?.(key, run) : undefined;
    if (inherent) {
      found.add(inherent);
      // Where even the name is unknown, as on the global object, it can be a prototype's.
      if (!inherent.open && ![this, ...others].some((each) => each.isRemoved(key as string))) return;
    }
    const above = this.#parentsWith(key);
    for (const prototype of above) prototype.read(key, run, found, absent, seen);
    const unknown = openPart(this.prototypes);
    found.add(this.progress.audit?.propertyOf(unknown, key) ?? unknown);
    if (above.length === 0 || this.prototypes.types.has("null") || typeof key !== "string") found.add(absent);
  }

  /** What is stored in these can be in this object too. */
  #standIns(): readonly AbstractObject[] {
    if (this.isBuiltIn) return this.progress.outside.alsoIn(this);
    return this.#anyHandedOut ? [this.#anyHandedOut] : [];
  }

  /** `object.__proto__ = …` gives it another prototype. */
  get hasSetPrototype(): boolean {
    return this.prototypes.open !== undefined || this.inheritsFrom("Object.prototype");
  }

  /** What a read of `name` can find that the file stored, and not the language; `run` says what a getter counts as. */
  added(name: string, run?: Run): Known {
    return join(...[...this.chain()].map((each) => each.gained(name, run)));
  }

  /** The same without what the object inherits. */
  gained(name: string, run: Run = (getter) => getter): Known {
    const places = this.isBuiltIn ? [this, ...this.#standIns()] : [this];
    return join(
      ...places.flatMap((each) => [
        ...each.#held(name),
        each.#others,
        ...each.#found(each.#accessors.get, name).map(run),
      ]),
    );
  }

  /** The object and those it inherits from, each right before its own prototypes: the first with a property gives it. */
  chain(): ReadonlySet<AbstractObject> {
    return this.#chain.get(() => {
      const found = new Set<AbstractObject>();
      this.#addChain(found);
      return found;
    });
  }

  #addChain(found: Set<AbstractObject>): void {
    if (found.has(this)) return;
    found.add(this);
    this.#state.read();
    if (this.#anyHandedOut) this.#anyHandedOut.#addChain(found);
    for (const type of this.prototypes.types) if (typeof type !== "string") type.#addChain(found);
  }

  /** The chain without the object, and without what code outside the file may have stored in it. */
  inherited(): readonly AbstractObject[] {
    return [...this.chain()].filter((each) => each !== this && each !== this.#anyHandedOut);
  }

  /**
   * The prototypes on which a read looks for the property. (#10715) An open cell does not list what other code has. That
   * code cannot call private methods, which are found on the prototype that the object was made with.
   */
  #parentsWith(key: Key): readonly AbstractObject[] {
    const known = objectsOf(this.prototypes);
    return isPrivate(key) && this.prototypes.open ? [...new Set([...known, ...this.#firstParents])] : known;
  }

  /** It is made with this prototype, or with one of these. */
  inherit(prototype: Known): void {
    for (const each of objectsOf(prototype)) {
      if (this.#firstParents.has(each)) continue;
      this.#firstParents.add(each);
      this.#state.changed();
    }
    this.addPrototype(prototype);
  }

  /** What is no object and not null leaves an object the prototype that it has. */
  addPrototype(value: Known): void {
    this.prototypes.add(keep(value, (type) => typeof type !== "string" || type === "null"));
  }

  /** Whether each object of the chain has one known prototype for good, or none. */
  get hasOneChain(): boolean {
    return [...this.chain()].every(({ prototypes }) => prototypes.types.size <= 1 && !prototypes.open);
  }

  /** The getter and the setter, or the one of them, that are all the object ever has under `name`. */
  onlyAccessors(name: string): OnlyAccessors | undefined {
    const stored = join(this.#properties.get(name) ?? NONE, this.#others);
    if (!isNothing(stored)) return undefined;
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

  /** All its getters or setters, or those with names that the caller uses; one without a known name can have any. */
  accessors(accessor: Accessor, isUsed: (name: string) => boolean = () => true): Known {
    this.#state.read();
    const found = [...this.#accessors[accessor]].filter(([name]) => name === "" || isUsed(name));
    return join(...found.map(([, functions]) => functions));
  }

  /** All that is stored in its properties. */
  held(): Known {
    this.#state.read();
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
    this.#state.read();
    for (const name of this.#properties.names()) yield [name, this.#properties.get(name)!];
    yield [ANY, join(this.#others, ...this.#accessors.get.values())];
    yield [this.#elementKey, this.elements];
  }

  /** The names of the properties the file stores, or undefined where it does not spell them all. */
  names(): string[] | undefined {
    return isNothing(this.elements) ? this.namesBesideElements() : undefined;
  }

  /** The same where only elements can have other names. */
  namesBesideElements(): string[] | undefined {
    this.#state.read();
    const names = [...this.#properties.names(), ...this.#accessors.get.keys()];
    const others = this.#anyHandedOut ? this.#anyHandedOut.names() : [];
    return isNothing(this.#others) && others && !names.includes("")
      ? [...names, ...others].filter((name) => name === SYMBOL || !name.startsWith("@@"))
      : undefined;
  }

  /**
   * (#9698) Whether the file spells `name` for a property of the object itself. `isAll`: or the language gives it one,
   * which `for … in` leaves out.
   */
  isNamed(name: string, isAll: boolean): boolean {
    this.#state.read();
    const { get, set } = this.#accessors;
    const isStored = this.#properties.get(name) !== undefined || get.has(name) || set.has(name);
    if (isAll) return isStored || this.shape.inherent?.(name) !== undefined;
    return isStored && !this.isBuiltIn && !(this.isOfClass && name === "constructor");
  }

  /**
   * What names its own properties but those under symbols, where the file spells all but those of the elements. The
   * language gives some objects more.
   */
  spelledKeys(): ReadonlySet<Key> | undefined {
    const names = this.namesBesideElements();
    // What only has a setter is not among the names.
    const setters = [...this.#accessors.set.keys()];
    if (!names || setters.includes("")) return undefined;
    const keys = new Set<Key>([...names, ...setters].filter((name) => name !== SYMBOL));
    return isNothing(this.elements) ? keys : keys.add(this.#elementKey);
  }

  /** The same for all names it has, also those that `for … in` leaves out: undefined where the language gives it many. */
  ownKeys(): ReadonlySet<Key> | undefined {
    const { inherent, inherentNames } = this.shape;
    const isListed = !inherent || inherentNames !== undefined;
    const isPlain = isListed && !this.isBuiltIn && !this.isIterable && isNothing(this.elements);
    const spelled = isPlain ? this.spelledKeys() : undefined;
    return spelled && new Set([...spelled, ...(inherentNames ?? [])]);
  }

  #held(key: Key): readonly Cell[] {
    return typeof key === "string"
      ? this.#properties.current(key, this.#isSettled(key))
      : this.#properties.matching(key);
  }

  #cellIn(cells: Map<string, Cell>, name: string): Cell {
    if (!cells.has(name)) {
      cells.set(name, new Cell(this.progress.growth));
      this.#state.changed();
    }
    return cells.get(name)!;
  }

  #found(cells: ReadonlyMap<string, Cell>, key: Key): Cell[] {
    this.#state.read();
    if (typeof key === "string") {
      return [cells.get(key), cells.get("")].filter((cell) => cell !== undefined);
    }
    return [...cells].filter(([name]) => name === "" || spells(key, name)).map(([, cell]) => cell);
  }
}
