// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9115) What holds of the proven arrays at the places of some code. */
import type { ts } from "../../ts-api.js";
import { ts as api } from "../../ts-api.js";
import { isVisiting, mostRead } from "../analysis/object-flow/array-methods.js";
import type { KnownTypes } from "../analysis/object-flow/known-types.js";
import { isNullish, type Known } from "../analysis/object-flow/known.js";
import { takenApart } from "../analysis/object-flow/pattern-parts.js";
import type { ProvenArrays } from "../analysis/object-flow/proven-arrays.js";
import { ANYTHING, type SealedLayouts } from "../analysis/object-flow/sealed-layouts.js";
import { arrayTestAt } from "./proven-array-tests.js";
import type { MadeArray, SealedArray, SealedArrayCall, SealedArrays, SealedMemory } from "./sealed-facts.js";
import { found, type Places } from "./sealed-places.js";
import type { Access } from "../analysis/object-flow/source-index.js";

/** `here` asks in the context whose code the places belong to. */
export function sealedArraysAt(
  { known, arrays, layouts }: { known: KnownTypes; arrays: ProvenArrays; layouts: SealedLayouts },
  { accesses, parts, calls }: Places,
  here: <A extends unknown[], V>(ask: (...of: A) => V) => (...of: A) => V,
): SealedArrays {
  const mayBeNullish = ({ types }: Known): boolean => [...types].some(isNullish);
  const arrayOf = (value: Known): SealedArray | undefined => {
    const kind = arrays.kindOf(value);
    if (!kind || kind.form === "typed") return undefined;
    return {
      ...kind,
      element: layouts.typeOfValue(arrays.elementOf(value)),
      leastLength: arrays.leastLength(value),
      mayBeNullish: mayBeNullish(value),
    };
  };
  const arrayAt = (node: ts.Expression) => arrayOf(known.expression(node));
  const arrayMadeAt = (node: ts.Expression): MadeArray | undefined => {
    const array = arrays.kindMadeAt(node) && arrayAt(node);
    return array && { ...array, canBeShared: array.form === "fixed" && !arrays.isCompared(node) };
  };
  const memoryAt = (node: ts.Expression): SealedMemory | undefined => {
    const value = known.expression(node);
    const kind = arrays.kindOf(value);
    return kind?.form === "typed" ? { element: kind.elements, mayBeNullish: mayBeNullish(value) } : undefined;
  };
  const arrayOfPart = ({ parent }: ts.BindingElement) => {
    const whole = api.isArrayBindingPattern(parent) ? takenApart(parent, known) : undefined;
    return whole && arrayOf(whole);
  };
  const callAt = (call: ts.CallExpression): SealedArrayCall | undefined => {
    const method = arrays.methodAt(call);
    const array = method && arrayAt((call.expression as Access).expression);
    const read =
      isVisiting(method) || (method === "sort" && call.arguments.length > 0)
        ? mostRead(known.expression(call.arguments[0]!))
        : 0;
    if (!array) return undefined;
    const made = arrayMadeAt(call);
    const answer = method === "map" ? (made?.element ?? ANYTHING) : layouts.typeOf(call);
    return { ...array, method, made, read, answer };
  };
  return {
    exist: arrays.exist,
    memoryOf: here(memoryAt),
    madeAt: here((node) => (api.isCallExpression(node) && arrays.methodAt(node) ? undefined : arrayMadeAt(node))),
    iterated: here(arrayAt),
    accesses: new Map<ts.Node, SealedArray>([
      ...found(
        accesses,
        here(({ expression }) => arrayAt(expression)),
      ),
      ...found(parts, here(arrayOfPart)),
    ]),
    calls: found(calls, here(callAt)),
    tests: found(
      calls,
      here((call) => arrayTestAt(call, known, arrays, arrayOf)),
    ),
  };
}
