// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8869) What code outside the file, and built-ins that no table describes, do with the values they get.
//
// Code outside the file calls the functions it is handed, with values of any type, and may return the objects it is
// handed. It stores nothing in them, and does not keep them for a later call.
import type ts from "typescript";
import { join, type Known, NONE, objectsOf, only, open, type Type } from "./known.mts";
import { type AbstractObject, ANY, type Cell, SYMBOL } from "./objects.mts";
import type { ProgramFlow } from "./program-flow.mts";

export const fromOutside = (at: ts.Node): Known => open("value from outside the file", at);

export class Outside {
  readonly anything: Known;
  /** With what `this` is, besides the objects that a function is stored in. */
  readonly #handedOut = new Map<AbstractObject, Cell>();
  readonly #inBuiltIns = new Set<AbstractObject>();
  readonly #touched = new Set<AbstractObject>();

  constructor(
    private readonly flow: ProgramFlow,
    private readonly source: ts.SourceFile,
  ) {
    this.anything = fromOutside(source);
  }

  /** Code that gets an object may read and write its properties, which runs the accessors. */
  touch(values: Known): void {
    for (const object of objectsOf(values)) {
      if (object.isBuiltIn || this.#touched.has(object)) continue;
      this.#touched.add(object);
      this.flow.growth.count++;
    }
  }

  /** A built-in that no table describes gets the values, and may call their methods. */
  giveToBuiltIn(values: Known): void {
    this.touch(values);
    this.handOut(values, this.anything);
    for (const object of objectsOf(values)) if (!object.isBuiltIn) this.#inBuiltIns.add(object);
  }

  /** Code outside the file, or one that does not spell it, may call every function among the values. */
  handOut(values: Known, self: Known = NONE): void {
    for (const object of objectsOf(values)) {
      if (object.isBuiltIn || !object.code) continue;
      if (!this.#handedOut.has(object)) {
        this.#handedOut.set(object, this.flow.cell());
        this.flow.growth.count++;
      }
      this.#handedOut.get(object)!.add(self);
    }
  }

  /** Runs what was handed out: a constructor with `new`, and a method on the objects that have it. */
  callFromOutside(): void {
    for (const object of this.#inBuiltIns)
      for (const key of [ANY, SYMBOL] as const)
        this.handOut(this.flow.read(only(object), key, this.source), this.anything);
    for (const object of this.#touched)
      for (const each of object.chain()) {
        this.handOut(this.flow.call(each.accessors("get"), only(object), { listed: [] }, this.source));
        this.flow.call(each.accessors("set"), only(object), { listed: [this.anything] }, this.source);
      }
    for (const [object, self] of this.#handedOut) {
      const { at, code } = object;
      const any = fromOutside(typeof at === "string" ? this.source : at);
      const args = { listed: [], more: any };
      const result = this.#isConstructor(object)
        ? this.flow.construct(only(object), args, this.source)
        : code!.call(join(self, this.#holdersOf(object) ?? any), args, this.source);
      if (self.open) this.giveToBuiltIn(result);
      else {
        this.touch(result);
        this.handOut(result);
      }
    }
  }

  /** The file makes objects with it, or gives it methods. */
  #isConstructor({ code, at }: AbstractObject): boolean {
    const methods = this.flow.madeAt(at, "prototype")?.names() ?? [];
    return code?.isClass === true || this.flow.madeAt(at, "instance") !== undefined || methods.length > 1;
  }

  /** The objects that a function is stored in, and those that inherit from them. */
  #holdersOf(fn: AbstractObject): Known | undefined {
    const holders = new Set<Type>();
    const all = [...this.flow.objects()];
    // Its own `prototype.constructor` is no place to call it from.
    const own = this.flow.madeAt(fn.at, "prototype");
    for (const object of all) if (object !== own && object.holds(fn)) holders.add(object);
    for (let size = 0; size !== holders.size; ) {
      size = holders.size;
      for (const object of all)
        if (objectsOf(object.prototypes).some((above) => holders.has(above))) holders.add(object);
    }
    return holders.size > 0 ? { types: holders } : undefined;
  }
}
