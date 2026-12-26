// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8944) Which objects can be turned into text or a number: only those run a `toString` or `valueOf` that no call in
// the file spells.
import type { ts } from "../../../ts-api.js";
import { join, type Known, NONE, objectsOf } from "./known.js";
import { type AbstractObject, argument, type Arguments, argumentsFrom, Cell, type Key } from "./objects.js";
import { printedWith } from "./printing.js";
import type { ProgramFlow } from "./program-flow.js";
import { isFunction } from "./source-index.js";
import { hasNoText, textMethodsIn, writesItself } from "./text-methods.js";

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

/** What the built-in function at `path` converts, or reads the properties of. */
export function convertedBy(path: string, self: Known, args: Arguments): Known {
  // The prototype stays as it is.
  if (path === "Object.create") return argumentsFrom(args, 1);
  // It takes the descriptors apart, and leaves alone what they hold.
  if (path === "Object.defineProperty") return argument(args, 1);
  if (path === "Object.defineProperties") return NONE;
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

export class Conversions {
  readonly #roots: Cell;
  readonly #addends: Cell;
  readonly #printed: Cell;
  /** What the console may call on what it prints, from the first thing that it prints on. */
  #textMethods: Set<string> | undefined;

  constructor(
    private readonly flow: ProgramFlow,
    private readonly sources: Iterable<ts.SourceFile>,
  ) {
    this.#roots = new Cell(flow.growth);
    this.#addends = new Cell(flow.growth);
    this.#printed = new Cell(flow.growth);
  }

  add(values: Known): void {
    this.#roots.add(values);
  }

  /** (#9117) The operands of `+`, which runs their own `toString` or `valueOf` and takes nothing else out of them. */
  addAddends(values: Known): void {
    this.#addends.add(values);
  }

  /** (#9664) What the console prints, which only reads the fields where no code of the file says otherwise. */
  addPrinted(values: Known): void {
    this.#printed.add(values);
    this.#textMethods ??= textMethodsIn(this.sources);
    // An unknown value can be a format with `%j`.
    if (values.open) this.#textMethods.add("toJSON");
  }

  printed(): ReadonlySet<AbstractObject> {
    return printedWith(this.#printed);
  }

  get addends(): ReadonlySet<AbstractObject> {
    return new Set(objectsOf(this.#addends));
  }

  /**
   * What is converted, with all that a built-in could take out of it: what it holds, and what its functions give.
   * `isApart`: leaves out such an object as long as only `+` converts it, by default one whose text shows nothing of it.
   */
  reached(isApart: (object: AbstractObject) => boolean = hasNoText): ReadonlySet<AbstractObject> {
    const found = new Set(objectsOf(join(this.#roots, this.flow.thrown)));
    for (const object of this.addends) if (!isApart(object)) found.add(object);
    for (const object of this.printed()) if (writesItself(object, this.#textMethods!)) found.add(object);
    for (const object of found)
      if (!object.isBuiltIn)
        for (const held of objectsOf(join(object.held(), this.#resultsOf(object)))) found.add(held);
    return found;
  }

  #resultsOf({ origin: { at } }: AbstractObject): Known {
    if (typeof at === "string" || !isFunction(at)) return NONE;
    const { contexts, functions } = this.flow;
    const resultHere = (): Known => (functions.isReached(at) ? functions.activation(at).result : NONE);
    return join(...contexts.within(undefined, () => contexts.each(at, resultHere)));
  }
}
