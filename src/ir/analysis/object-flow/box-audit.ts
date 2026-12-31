// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9655) Where the code of one box may change an object of another. A box is a group of files, such as a package. An
// object belongs to the box that makes it and to those of its classes. A value without known objects carries a bit for
// every box whose code had it, and all bits where nothing says whose it is. What the analysis does not follow, and each
// function of the language that is not listed here as harmless, counts as a change.
import type tsTypes from "typescript";
import { ts } from "../../../ts-api.js";
import { Audit, GLOBAL_OBJECT } from "./audit.js";
import { isBuffer } from "./built-ins/buffers-and-views.js";
import { isEngineMethod } from "./engine-properties.js";
import { BOXES, FIRST_BOX, From, join, type Known, NONE, objectsOf, open } from "./known.js";
import { type AbstractObject, ANY, argument, type Arguments, argumentsFrom, type Key } from "./objects.js";
import { reachable } from "./provenance.js";

/** What a box may change and did not make. */
export interface ForeignChange {
  readonly at: tsTypes.Node;
  readonly objects: Set<AbstractObject>;
  /** The boxes that had what is changed, where its objects are not known. */
  boxes: number;
  /** Code of another box makes the change, or could: the program does not show which. */
  isHidden: boolean;
}

const MOST_BOXES = 31 - FIRST_BOX;

const words = (text: string): ReadonlySet<string> => new Set(text.trim().split(/\s+/));

/**
 * Methods that change neither what they run on nor their arguments. Those of an iterator take its values. `subarray` is
 * none of them: what it gives has the same memory.
 */
const READING = words(`
  at charAt charCodeAt codePointAt concat endsWith entries every filter find findIndex findLast findLastIndex flat
  flatMap forEach get getDate getDay getFullYear getHours getMilliseconds getMinutes getMonth getSeconds getTime
  getTimezoneOffset getUTCDate getUTCDay getUTCFullYear getUTCHours getUTCMilliseconds getUTCMinutes getUTCMonth
  getUTCSeconds has hasOwnProperty includes indexOf isPrototypeOf isWellFormed join keys lastIndexOf localeCompare map
  normalize padEnd padStart propertyIsEnumerable reduce reduceRight repeat slice some startsWith substr substring
  toExponential toFixed toISOString toJSON toLocaleDateString toLocaleLowerCase toLocaleString
  toLocaleTimeString toLocaleUpperCase toLowerCase toPrecision toReversed toSorted toSpliced toString toUpperCase
  toWellFormed trim trimEnd trimStart valueOf values with
`);
/** Those that an iterator has too, where they take its values. */
const TAKING = words("every filter find flatMap forEach map reduce some");
const isReading = (method: string, canBeIterator: boolean): boolean =>
  READING.has(method) && !(canBeIterator && TAKING.has(method));
/** Methods that change what they run on and only keep their arguments. */
const FILLING = words("add clear copyWithin delete fill pop push reverse set shift sort splice unshift");
/** The other functions that change nothing, and those whose tables in `built-ins/` store what they change. */
const HARMLESS = [
  /^(new )?(Array|Boolean|Date|Map|Number|Promise|RegExp|Set|String|Symbol|WeakMap|WeakRef|WeakSet|\w*Error)$/,
  /^(BigInt|parseFloat|parseInt|isFinite|isNaN|structuredClone|(en|de)codeURI(Component)?|new Object|queueMicrotask)$/,
  /^(set|clear)(Timeout|Interval|Immediate)$/,
  /^(BigInt|Function\.prototype|JSON|Math|Number|Object|Object\.prototype|Promise|Promise\.prototype|Reflect|Symbol)\./,
  /^(console|performance)\./,
  /^(Array\.(isArray|of)|ArrayBuffer\.isView|Date\.\w+|String\.\w+|Symbol\.prototype\.\w+|Error\.prototype\.\w+)$/,
  /^(TextEncoder\.prototype\.encode|TextDecoder\.prototype\.decode|new Text(En|De)coder)$/,
  /^(Array|Map|Set|String)\.prototype\.@@symbol$/,
];
/** A spread or a loop takes the values out of it. */
export const isIterator = ({ name }: AbstractObject): boolean => /^(Async)?Generator$|^Iterator</.test(name);

/** A class of one box for such an object does not make the memory behind it that of the box. */
const showsMemory = (object: AbstractObject): boolean =>
  object.isTypedArray || isBuffer(object) || object.inheritsFrom("DataView.prototype");

export class BoxAudit extends Audit {
  override readonly tracksObjects = true;
  #isSettled = false;
  readonly #changes = new Map<tsTypes.Node, ForeignChange>();
  readonly #bits = new Map<string, number>();
  /** Calls whose result can hold what any box has thrown. */
  readonly #settling = new Set<tsTypes.Node>();
  /** Calls of methods that the language gives a value whose objects are not known. */
  readonly #methods = new Set<tsTypes.Node>();

  constructor(private readonly boxOf: (node: tsTypes.Node) => string) {
    super(true);
  }

  get changes(): ForeignChange[] {
    return [...this.#changes.values()];
  }

  bitOf(node: tsTypes.Node): number {
    const box = this.boxOf(node);
    if (!this.#bits.has(box)) {
      if (this.#bits.size === MOST_BOXES) throw new Error(`A program can have ${MOST_BOXES} boxes in one memory`);
      this.#bits.set(box, 1 << (FIRST_BOX + this.#bits.size));
    }
    return this.#bits.get(box)!;
  }

  /** The boxes that may change the object; none for one that no code of the program makes. */
  ownersOf(object: AbstractObject): number {
    if (!object.madeBy) return 0;
    const ofMaker = this.bitOf(object.madeBy);
    return object.isOfClass || showsMemory(object) ? ofMaker : ofMaker | this.#classesOf(object);
  }

  /** The boxes of its classes. A place can make objects of different classes: only a box that all have counts. */
  #classesOf({ prototypes }: AbstractObject, below = new Set<AbstractObject>()): number {
    if (prototypes.open || prototypes.types.size === 0) return 0;
    const ofClass = (each: string | AbstractObject): number => {
      if (typeof each === "string" || !each.isOfClass || below.has(each)) return 0;
      return this.bitOf(each.madeBy!) | this.#classesOf(each, new Set([...below, each]));
    };
    return [...prototypes.types].reduce((common, each) => common & ofClass(each), BOXES);
  }

  override settle(): boolean {
    const isFirst = !this.#isSettled;
    this.#isSettled = true;
    return isFirst;
  }

  /** The program is compiled with `freezeBuiltIns`. */
  override isFrozen({ isBuiltIn, origin }: AbstractObject): boolean {
    return isBuiltIn && origin.at !== GLOBAL_OBJECT;
  }

  override seen(node: tsTypes.Node, value: Known): Known {
    // The code runs, and the analysis does not follow where its value comes from.
    if (this.#isSettled && value.types.size === 0 && !value.open && ts.isExpression(node))
      return withBoxes(open("value that does not arrive", node), BOXES);
    const from = value.open?.from ?? 0;
    if (!value.open || from & BOXES || from & (From.host | From.loader)) return this.fresh(value, node);
    return withBoxes(value, BOXES);
  }

  override fresh(value: Known, at: tsTypes.Node): Known {
    return withBoxes(value, this.bitOf(at));
  }

  // ── Changes ─────────────────────────────────────────────────────────────────────────────────────────────────────

  /** The engine makes one error for all that wait for a promise. */
  override shared(at: tsTypes.Node): Known {
    return open("error that others can have", at, BOXES);
  }

  override change(changed: Known, _key: Key | undefined, at: tsTypes.Node): void {
    this.#changeAs(this.bitOf(at), changed, at);
  }

  /** The code of the boxes `own` changes the values at a place that may belong to another one. */
  #changeAs(own: number, changed: Known, at: tsTypes.Node): void {
    const isForeign = (object: AbstractObject): boolean => {
      const owners = object.isBuiltIn ? 0 : this.ownersOf(object);
      return owners !== 0 && (owners & own) === 0;
    };
    const objects = objectsOf(changed).filter(isForeign);
    const boxes = (changed.open?.from ?? 0) & BOXES & ~own;
    if (objects.length === 0 && boxes === 0) return;
    const change = this.#changeAt(at);
    for (const object of objects) change.objects.add(object);
    change.boxes |= boxes;
    change.isHidden ||= own !== this.bitOf(at);
  }

  #changeAt(at: tsTypes.Node): ForeignChange {
    if (!this.#changes.has(at)) this.#changes.set(at, { at, objects: new Set(), boxes: 0, isHidden: false });
    return this.#changes.get(at)!;
  }

  /** What happens to a value in an object that is not known does not show. */
  override giving(values: Known, at: tsTypes.Node): void {
    this.handOver(values, at);
  }

  override handOver(values: Known, at: tsTypes.Node): void {
    this.change(reachable(values), undefined, at);
  }

  override running(path: string, self: Known, args: Arguments, at: tsTypes.Node): void {
    if (path === "Promise.allSettled") this.#settling.add(at);
    const method = /\.prototype\.(\w+)$/.exec(path)?.[1] ?? "";
    if (path === "Object.groupBy") this.iterating(argument(args, 0), at);
    // Its second argument can take the memory of a buffer away.
    if (path === "structuredClone") this.handOver(argumentsFrom(args, 1), at);
    if (isReading(method, path.startsWith("Iterator.")) || HARMLESS.some((harmless) => harmless.test(path))) return;
    if (!path.startsWith("new ")) this.change(self, undefined, at);
    if (!FILLING.has(method)) this.handOver(argumentsFrom(args, 0), at);
  }

  override reportMethod(self: Known, key: Key, at: tsTypes.Node): void {
    const isOfLanguage = typeof key === "string" && isEngineMethod(key) && !(self.open!.from & NOT_DATA);
    if (isOfLanguage) this.#methods.add(at);
    if (!isOfLanguage || !isReading(key, true)) this.change({ types: NONE.types, open: self.open }, key, at);
  }

  override iterating({ types, open }: Known, at: tsTypes.Node): void {
    // Code that is not known runs it: `giving` has reported that.
    if (ts.isSourceFile(at)) return;
    const iterators = objectsOf({ types }).filter(isIterator);
    if (iterators.length > 0 || open) this.change({ types: new Set(iterators), open }, undefined, at);
  }

  /** `buffer` gives the memory that a view shows, and a key that is not spelled may be that. */
  override reading({ types, open }: Known, key: Key, at: tsTypes.Node): void {
    if (key !== "buffer" && key !== ANY) return;
    const views = objectsOf({ types }).filter(showsMemory);
    if (views.length > 0 || open) this.change({ types: new Set(views), open }, key, at);
  }

  // ── What unknown functions give ─────────────────────────────────────────────────────────────────────────────────

  /** `running` has seen to what the function changes. */
  protected override passToBuiltIn(): void {}

  override madeOf(given: Known, at: tsTypes.Node, run: Parameters<Audit["madeOf"]>[2]): number {
    const boxes = this.#settling.has(at) ? BOXES : this.#from(given) | this.bitOf(at);
    return super.madeOf(given, at, run) | boxes;
  }

  override reportCall(callee: Known, self: Known, args: Arguments, at: tsTypes.Node): Known {
    const given = this.#pass(callee, args, at, self);
    return withBoxes(super.reportCall(callee, self, args, at), this.#from(join(callee, given)));
  }

  override reportNew(callee: Known, args: Arguments, at: tsTypes.Node): Known {
    const given = this.#pass(callee, args, at);
    return withBoxes(super.reportNew(callee, args, at), this.#from(join(callee, given)));
  }

  /** The boxes that the values, or what they hold, come from. */
  #from(values: Known): number {
    const held = reachable(values);
    return objectsOf(held).reduce((boxes, each) => boxes | this.ownersOf(each), (held.open?.from ?? 0) & BOXES);
  }

  /** An unknown function may change what it gets. */
  #pass(callee: Known, args: Arguments, at: tsTypes.Node, ...self: readonly Known[]): Known {
    const given = join(...self, argumentsFrom(args, 0));
    this.handOver(given, at);
    // The code of another box, by a name that the analysis does not follow.
    const others = (callee.open?.from ?? 0) & BOXES & ~this.bitOf(at);
    if (others !== 0 && !this.#methods.has(at)) this.#changeAs(others, reachable(given), at);
    return given;
  }
}

/** Where a value comes from that can have methods of the program, by the names of those of the language. */
const NOT_DATA = From.host | From.loader | From.code;

const withBoxes = ({ types, open }: Known, boxes: number): Known => ({
  types,
  open: open && { ...open, from: open.from | boxes },
});
