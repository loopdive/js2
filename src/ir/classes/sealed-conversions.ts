// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10199) Which instances can be structs although an operator, a key or a template turns them into text or a number. */
import type { ts } from "../../ts-api.js";
import type { KnownTypes } from "../analysis/object-flow/known-types.js";
import { only } from "../analysis/object-flow/known.js";
import { type AbstractObject, SYMBOL } from "../analysis/object-flow/objects.js";
import { isBesideFields } from "../analysis/object-flow/sealed-layouts.js";

export const VALUE_OF = "Object.prototype.valueOf";
/** The conversion methods that do not look into the object they get. */
const BUILT_IN: ReadonlySet<unknown> = new Set([VALUE_OF, "Object.prototype.toString"]);

/** Whether neither the instance nor a prototype can have a `Symbol.toPrimitive`. */
export const hasNoSymbol = (instance: AbstractObject): boolean =>
  [...instance.chain()].every((above) => above.namesBesideElements()?.includes(SYMBOL) === false);

/**
 * (#10199) Whether a conversion finds its methods from the prototype on (`program/sealed-method-holder.ts`): the
 * instance has none of its own, no getter runs, which would get the prototype as `this`, and no built-in one reads the
 * properties of the instance.
 */
export function convertsByPrototype(instance: AbstractObject, { flow }: KnownTypes): boolean {
  const own = instance.namesBesideElements();
  const isInherited = (name: string): boolean => {
    if (instance.runsCode(name)) return false;
    const { types, open } = flow.read(only(instance), name, instance.origin.at as ts.Node);
    // (#10886) A text under a symbol can be a `Symbol.toStringTag`, which the built-in `toString` reads.
    const isKnown = [...types].every((type) =>
      typeof type === "string"
        ? name !== SYMBOL || type === "undefined"
        : !type.isBuiltIn || BUILT_IN.has(type.origin.at),
    );
    const isOnlyAbove = own?.includes(name) === false && !isBesideFields(instance, name);
    return isKnown && !open && isOnlyAbove;
  };
  return ["toString", "valueOf", SYMBOL].every(isInherited);
}
