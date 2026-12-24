// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8940) What is done to the objects of a file besides reading and storing a property that is spelled out. The first
// such use of an object is kept: one is enough to need its general form.
import type { SealedLayoutRefusal } from "../../program/sealed-layouts.js";
import { type Known, objectsOf } from "./known.js";
import { type AbstractObject, argument, type Arguments } from "./objects.js";

export interface GeneralUse {
  readonly reason: SealedLayoutRefusal;
  readonly detail?: string;
}

const ALL = (): boolean => true;
const FIRST = (index: number): boolean => index === 0;
const FIRST_TWO = (index: number): boolean => index < 2;

/** Built-ins that keep, compare or hand on the arguments at these positions without looking into them. */
const PASSES_ON: readonly (readonly [paths: RegExp, isPassedOn: (index: number) => boolean])[] = [
  [/^Array\.prototype\.(push|unshift)$|^Array\.of$|^Function\.prototype\.(call|bind)$/, ALL],
  [/^Array\.prototype\.(splice|toSpliced)$/, (index) => index >= 2],
  [/^Array\.prototype\.(indexOf|lastIndexOf|includes|fill)$/, FIRST],
  [/^Array\.prototype\.with$/, (index) => index === 1],
  [/^Array\.prototype\.(forEach|map|filter|some|every|find\w*|reduce|reduceRight)$/, FIRST_TWO],
  [/^(Map|Set|WeakMap|WeakSet)\.prototype\.(get|set|has|add|delete|forEach)$/, FIRST_TWO],
  [/^(Array\.isArray|Function\.prototype\.apply|Object\.getPrototypeOf|Boolean)$/, FIRST],
  [/^Reflect\.apply$/, FIRST_TWO],
];

/** Built-ins that make a text of what they run on, and with it of what an array holds. */
const MAKES_TEXT = /\.(join|toString|toLocaleString)$/;
const SORTS = /\.(sort|toSorted)$/;
/** Others of these owners look at their arguments themselves, but not at what those hold. */
const LOOKS_AT_ARGUMENTS_ONLY = /^(Object|Reflect|Array|Map|Set|WeakMap|WeakSet|Function|Promise)\b/;

export class InstanceUses {
  readonly #uses = new Map<AbstractObject, GeneralUse>();

  of(object: AbstractObject): GeneralUse | undefined {
    return this.#uses.get(object);
  }

  /** The objects with such a use. */
  objects(): Iterable<AbstractObject> {
    return this.#uses.keys();
  }

  add(values: Known, reason: SealedLayoutRefusal, detail?: string): void {
    for (const object of objectsOf(values)) if (!this.#uses.has(object)) this.#uses.set(object, { reason, detail });
  }

  /** ToPrimitive of the values. That of an array makes a text of what it holds. */
  convert(values: Known): void {
    this.#addDeep(values, "converted to a primitive", undefined, (object) => object.isIterable);
  }

  /** The built-in at `path` runs. */
  builtIn(path: string, self: Known, args: Arguments): void {
    const isPassedOn = PASSES_ON.find(([paths]) => paths.test(path))?.[1] ?? (() => false);
    const reason = "built-in on an instance";
    this.add(self, reason, path);
    if (MAKES_TEXT.test(path) || (SORTS.test(path) && argument(args, 0).types.has("undefined"))) this.convert(self);
    const looked = [
      ...args.listed.filter((_, index) => !isPassedOn(index)),
      ...(args.more && isPassedOn !== ALL ? [args.more] : []),
    ];
    for (const value of looked)
      if (LOOKS_AT_ARGUMENTS_ONLY.test(path)) this.add(value, reason, path);
      else this.#addDeep(value, reason, path, () => true);
  }

  #addDeep(
    values: Known,
    reason: SealedLayoutRefusal,
    detail: string | undefined,
    looksInto: (object: AbstractObject) => boolean,
  ): void {
    const seen = new Set<AbstractObject>();
    const visit = (value: Known): void => {
      this.add(value, reason, detail);
      for (const object of objectsOf(value)) {
        if (seen.has(object)) continue;
        seen.add(object);
        if (object.isBuiltIn || !looksInto(object)) continue;
        visit(object.held());
        visit(object.iterated);
      }
    };
    visit(values);
  }
}
