// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8944) Which objects can be turned into text or a number: only those run a `toString` or `valueOf` that no call in
// the file spells.
import { isPrimitive, join, type Known, NONE, objectsOf, only, type Type } from "./known.js";
import {
  type AbstractObject,
  argument,
  type Arguments,
  argumentsFrom,
  Cell,
  hasNoSymbols,
  type Key,
} from "./objects.js";
import type { ProgramFlow } from "./program-flow.js";
import { isFunction } from "./source-index.js";

/** Methods that only a conversion calls without the file spelling it. */
export const CONVERSIONS: ReadonlySet<Key> = new Set(["toString", "toLocaleString", "valueOf"]);

/** Properties of built-in objects that hold a number whatever is stored. */
export const NUMBERS: ReadonlySet<Key> = new Set(["length", "lastIndex"]);

/** Functions that only hand their arguments on, keep them or compare them. For any other, all they get counts. */
const KEEPS =
  /^Function\.prototype\.(apply|bind|call)$|^Array\.(isArray|of)$|^Array\.prototype\.(at|concat|every|fill|filter|find|findIndex|forEach|includes|indexOf|lastIndexOf|map|pop|push|reduce|reduceRight|reverse|shift|slice|some|splice|unshift)$|^(Weak)?(Map|Set)(\.prototype\.(add|delete|get|has|set|forEach))?$|^Promise$|^Object\.is$|^Object\.prototype\.(isPrototypeOf|toString|valueOf)$|^Boolean$/;

/** The position of the first argument that is an index, for those of them that take one. */
const FIRST_INDEX: Readonly<Record<string, number>> = {
  at: 0,
  fill: 1,
  includes: 1,
  indexOf: 1,
  lastIndexOf: 1,
  slice: 0,
};

/** Functions that convert the key, and read the other arguments as objects. */
export const DEFINES = /^(Object|Reflect)\.defineProperty$/;

/** What the built-in function at `path` converts, or reads the properties of. */
export function convertedBy(path: string, self: Known, args: Arguments): Known {
  // The prototype stays as it is.
  if (path === "Object.create") return argumentsFrom(args, 1);
  if (DEFINES.test(path)) return argument(args, 1);
  if (!KEEPS.test(path)) return join(self, argumentsFrom(args, 0));
  const [, method] = /^Array\.prototype\.(.*)$/.exec(path) ?? [];
  if (!method) return NONE;
  // The length of an object that is only like an array can be anything.
  const likeArray = { types: new Set(objectsOf(self).filter(({ isIterable }) => !isIterable)) };
  const indexes =
    method === "splice"
      ? join(...args.listed.slice(0, 2), args.more ?? NONE)
      : method in FIRST_INDEX
        ? argumentsFrom(args, FIRST_INDEX[method]!)
        : NONE;
  return join(likeArray, indexes);
}

/** (#9674) What the built-in function at `path` can read or write the properties of, whose accessors run then. */
export function accessedBy(path: string, self: Known, args: Arguments): Known {
  if (path === "Function.prototype.call") return NONE;
  // It reads the list; the function and its `this` stay as they are.
  if (path === "Function.prototype.apply") return argumentsFrom(args, 1);
  // It reads the descriptor, and replaces a property of the object without reading or writing it.
  if (DEFINES.test(path)) return argumentsFrom(args, 2);
  return path === "Array.prototype.push" ? self : join(self, argumentsFrom(args, 0));
}

/** The conversions of ordinary objects and functions, which take nothing out of them. */
const PLAIN = new Set(["Object.prototype.toString", "Object.prototype.valueOf", "Function.prototype.toString"]);

export class Conversions {
  readonly #taken: Cell;
  readonly #converted: Cell;
  readonly #addends: Cell;

  constructor(private readonly flow: ProgramFlow) {
    this.#taken = new Cell(flow.growth);
    this.#converted = new Cell(flow.growth);
    this.#addends = new Cell(flow.growth);
  }

  /** What a built-in converts, or reads the properties of. */
  add(values: Known): void {
    this.#taken.add(values);
  }

  /** (#9646) What an operator, a key or a text turns into a primitive value. */
  addConverted(values: Known): void {
    this.#converted.add(values);
  }

  /** (#9117) The same for the operands of `+`, `<` and the like, where instances can stay structs. */
  addAddends(values: Known): void {
    this.#addends.add(values);
  }

  get addends(): ReadonlySet<AbstractObject> {
    return new Set(objectsOf(this.#addends));
  }

  /**
   * What is converted, with all that a built-in could take out of it: what it holds, and what its functions give.
   * `isApart`: leaves out such an object as long as only `+` and its like convert it.
   */
  reached(isApart: (object: AbstractObject) => boolean = () => false): ReadonlySet<AbstractObject> {
    const converted = objectsOf(this.#converted);
    for (const object of this.addends) if (!isApart(object)) converted.push(object);
    const taken = objectsOf(join(this.#taken, this.flow.thrown));
    const found = new Set([...taken, ...converted.filter((object) => !this.#isPlain(object))]);
    for (const object of found)
      if (!object.isBuiltIn)
        for (const held of objectsOf(join(object.held(), this.#resultsOf(object)))) found.add(held);
    for (const object of converted) found.add(object);
    return found;
  }

  /** Whether only code of the file, or a plain conversion, gives its text and number: one of an array would take its elements. */
  #isPlain(object: AbstractObject): boolean {
    if (object.isIterable || !hasNoSymbols(object)) return false;
    const { at } = this.flow;
    return ["toString", "valueOf"].every((key) => {
      const { types, open } = this.flow.read(only(object), key, at);
      const isOwn = (type: Type): boolean =>
        typeof type === "string" ? isPrimitive(type) : !type.isBuiltIn || PLAIN.has(String(type.origin.at));
      return !open && [...types].every(isOwn);
    });
  }

  #resultsOf({ origin: { at } }: AbstractObject): Known {
    if (typeof at === "string" || !isFunction(at)) return NONE;
    const { contexts, functions } = this.flow;
    const resultHere = (): Known => (functions.isReached(at) ? functions.activation(at).result : NONE);
    return join(...contexts.within(undefined, () => contexts.each(at, resultHere)));
  }
}
