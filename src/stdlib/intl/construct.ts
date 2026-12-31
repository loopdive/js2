// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9753 — the objects that the constructors of Intl make. A constructor extends null and answers its own receiver: one of
// the language would read `new.target.prototype` itself, and take `Object.prototype` where that is no object.
import { isObject } from "../shared/get-option.js";
import { createObject } from "../shared/intrinsics.js";

/** The base class of a type whose constructor makes its object itself. `defineType` gives the type's prototype one. */
export const nullClassBase = null;

/** A constructor, whose property `prototype` the program may have changed. */
export interface NewTarget extends Function {
  readonly prototype: unknown;
}

type DefaultPrototype = (newTarget: NewTarget, prototype: object) => object;

/** The prototype that stands for `prototype` in the realm of `newTarget`: itself, where the program has one realm. */
let defaultPrototype: DefaultPrototype = (_, prototype) => prototype;

/** other-realms.ts has the answer of a program with more realms. */
export function setDefaultPrototype(answer: DefaultPrototype): void {
  defaultPrototype = answer;
}

/** OrdinaryCreateFromConstructor, where `prototype` is the one that this realm's constructor has by default. */
export function createFromConstructor<Type extends object>(newTarget: NewTarget, prototype: Type): Type {
  const requested: unknown = newTarget.prototype;
  return createObject(isObject(requested) ? requested : defaultPrototype(newTarget, prototype)) as Type;
}
