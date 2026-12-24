// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8869) What code outside the file, and built-ins that no table describes, do with the values they get.
//
// Code outside the file calls the functions it is handed, and the methods of the objects it is handed, with values of
// any type and with whatever else it was handed. It may return those objects too, but it stores nothing in them.
//
// So an open value can be any object that was handed out. One object stands for all of them: what the file does to an
// open value happens to it, and each object that was handed out has its properties too.
import type { ts } from "../../../ts-api.js";
import { join, type Known, NONE, OBJECT, objectsOf, only, open } from "./known.js";
import { type Cell } from "./cell.js";
import { AbstractObject, ANY, SYMBOL } from "./objects.js";
import type { ProgramFlow } from "./program-flow.js";
import { earlierOf, type Time } from "./start-order.js";

const fromOutside = (at: ts.Node): Known => open("value from outside the file", at);

export class Outside {
  readonly anything: Known;
  /** With what `this` is in a call, besides the objects that the function is stored in. */
  readonly #handedOut = new Map<AbstractObject, { readonly self: Cell; since: Time }>();
  readonly #anyHandedOut: AbstractObject;
  readonly #touched = new Set<AbstractObject>();
  readonly #unseen = new Set<AbstractObject>();

  constructor(
    private readonly flow: ProgramFlow,
    private readonly source: ts.SourceFile,
  ) {
    this.anything = fromOutside(source);
    this.#anyHandedOut = new AbstractObject("outside", { name: OBJECT, isIterable: true }, flow.growth, flow.now);
  }

  /** Code that gets an object may read and write its properties, which runs the accessors. */
  touch(values: Known): void {
    for (const object of objectsOf(values)) {
      if (object.isBuiltIn || this.#touched.has(object)) continue;
      this.#touched.add(object);
      this.flow.growth.count++;
    }
  }

  /** The objects that a store into one of the values can change. */
  changed(values: Known): AbstractObject[] {
    return values.open ? [...objectsOf(values), this.#anyHandedOut] : objectsOf(values);
  }

  /** The values go where they may be called on any `this`, as in a built-in that no table describes. */
  handOutLoose(values: Known): void {
    this.handOut(values, this.anything);
  }

  /** Code outside the file, or one that does not spell it, gets the values. */
  handOut(values: Known, self: Known = NONE): void {
    this.touch(values);
    for (const object of objectsOf(values)) {
      if (object.isBuiltIn) continue;
      if (!this.#handedOut.has(object)) {
        this.#handedOut.set(object, { self: this.flow.cell(), since: "end" });
        object.release(this.#anyHandedOut);
        this.flow.growth.count++;
      }
      const known = this.#handedOut.get(object)!;
      known.self.add(self);
      const since = earlierOf(known.since, this.flow.now());
      if (since !== known.since) this.flow.growth.count++;
      known.since = since;
    }
  }

  /** The language itself may call the functions, as it does `toString`; what they give stays in the file. */
  callUnseen(functions: Known): void {
    for (const object of objectsOf(functions)) {
      if (object.isBuiltIn || !object.code || this.#unseen.has(object)) continue;
      this.#unseen.add(object);
      this.flow.growth.count++;
    }
  }

  /** Runs what was handed out: a constructor with `new`, and a method on the objects that have it. */
  callFromOutside(): void {
    if (this.flow.isWholeProgram) this.callUnseen(this.flow.primitiveMethods());
    const holdersOf = this.#holders();
    this.flow.at("start", () => this.#callUnseen(holdersOf));
    for (const [object, { self, since }] of this.#handedOut)
      this.flow.at(since, () => this.#callHandedOut(object, self, holdersOf(object)));
  }

  #callUnseen(holdersOf: (fn: AbstractObject) => Known | undefined): void {
    for (const object of this.#touched)
      for (const each of object.chain()) {
        this.handOut(this.flow.call(each.accessors("get"), only(object), { listed: [] }, this.source));
        this.flow.call(each.accessors("set"), only(object), { listed: [this.anything] }, this.source);
      }
    for (const object of this.#unseen) {
      const self = holdersOf(object) ?? this.anything;
      this.touch(object.code!.call(self, { listed: [], more: this.anything }, this.source));
    }
  }

  #callHandedOut(object: AbstractObject, self: Known, holders: Known | undefined): void {
    this.handOut(this.#readable(object), self);
    const { at, code } = object;
    if (!code) return;
    const any = fromOutside(typeof at === "string" ? this.source : at);
    const args = { listed: [], more: any };
    const isConstructor = this.#isConstructor(object);
    if (isConstructor) this.handOut(this.flow.construct(only(object), args, this.source), self);
    if (!isConstructor || self.open) this.handOut(code.call(join(self, holders ?? any), args, this.source), self);
  }

  /** What code outside the file can read off the object. A caller of a whole program does not use the built-ins it changed. */
  #readable(object: AbstractObject): Known {
    if (this.flow.isWholeProgram)
      return join(...[...object.chain()].filter(({ isBuiltIn }) => !isBuiltIn).map((each) => each.held()));
    return join(...([ANY, SYMBOL] as const).map((key) => this.flow.read(only(object), key, this.source)));
  }

  /** The file makes objects with it, or gives it methods. */
  #isConstructor(object: AbstractObject): boolean {
    const methods = this.flow.madeWith(object, "prototype")?.names() ?? [];
    return object.code?.isClass === true || this.flow.madeWith(object, "instance") !== undefined || methods.length > 1;
  }

  /** Gives the objects that a function is stored in, and those that inherit from them. */
  #holders(): (fn: AbstractObject) => Known | undefined {
    const holders = new Map<AbstractObject, AbstractObject[]>();
    const heirs = new Map<AbstractObject, AbstractObject[]>();
    const push = (map: typeof heirs, key: AbstractObject, value: AbstractObject): void => {
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push(value);
    };
    for (const object of this.flow.objects()) {
      for (const held of objectsOf(object.held())) push(holders, held, object);
      for (const above of objectsOf(object.prototypes)) push(heirs, above, object);
    }
    const unknown = new Set(objectsOf(this.#anyHandedOut.held()));
    return (fn) => {
      // Its own `prototype.constructor` is no place to call it from.
      const own = this.flow.madeWith(fn, "prototype");
      const found = new Set((holders.get(fn) ?? []).filter((object) => object !== own));
      for (const object of found) for (const heir of heirs.get(object) ?? []) found.add(heir);
      // Stored in an open value, it can be called on anything.
      if (found.size > 0) return { types: found, open: unknown.has(fn) ? this.anything.open : undefined };
      return undefined;
    };
  }
}
