// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * ArrayAccumulation (§13.2.4.1) and ArgumentListEvaluation (§13.3.8.1) of a list with a spread on the Prepared path:
 * the elements from left to right into a new realm array, each spread's iterator exhausted before the next element.
 */
import { ts } from "../../ts-api.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irRuntimeFuncRef } from "../callable-bindings.js";
import { irDynamic, irVal, type IrValueId } from "../nodes.js";
import { ARRAY_APPEND_HELPER, ARRAY_LITERAL_HELPER, ARRAY_SPREAD_HELPER } from "../program/dynamic-realm-calls.js";

const F64 = irVal({ kind: "f64" });

/** The array and its length. `lower` answers the dynamic value of an element, or of the expression a spread iterates. */
export function accumulateArray(
  builder: IrFunctionBuilder,
  elements: readonly ts.Expression[],
  lower: (expression: ts.Expression, role: "array element" | "iterable") => IrValueId,
): { readonly array: IrValueId; readonly length: IrValueId } {
  let length = builder.emitConst({ kind: "f64", value: 0 }, F64);
  const array = builder.emitCall(irRuntimeFuncRef(ARRAY_LITERAL_HELPER), [length], irDynamic())!;
  for (const element of elements) {
    const spread = ts.isSpreadElement(element);
    const args = [array, length];
    if (spread) args.push(lower(element.expression, "iterable"));
    else if (!ts.isOmittedExpression(element)) args.push(lower(element, "array element"));
    length = builder.emitCall(irRuntimeFuncRef(spread ? ARRAY_SPREAD_HELPER : ARRAY_APPEND_HELPER), args, F64)!;
  }
  return { array, length };
}
