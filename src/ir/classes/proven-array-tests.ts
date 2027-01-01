// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Array.isArray on a proven array or on an element of a fixed literal. */
import { ts } from "../../ts-api.js";
import { askedForArray } from "../analysis/object-flow/array-uses.js";
import { isNumber, onlyHolds, type Known } from "../analysis/object-flow/known.js";
import type { KnownTypes } from "../analysis/object-flow/known-types.js";
import type { ProvenArrays } from "../analysis/object-flow/proven-arrays.js";
import type { IrFunctionBuilder } from "../builder.js";
import { emitNullishTest } from "../control-flow/logical-select.js";
import type { IrValueId } from "../core/nodes.js";
import { isPrimitiveValue } from "../objects/descriptor-literal.js";
import { irBool } from "../numeric/boolean-brand.js";
import { indexBelow, word } from "./proven-array-keys.js";
import type { SealedCallSource } from "./sealed-calls.js";
import type { SealedArray, SealedArrays } from "./sealed-facts.js";
import { I32 } from "./sealed-shapes.js";
import { numberOf } from "./sealed-values.js";

export type ArrayTest =
  | { readonly mayBeNullish: boolean }
  /** (#10800) A typed array, which is no array, or none. */
  | { readonly isNever: true }
  | { readonly access: ts.ElementAccessExpression; readonly mask: number };

/** A fixed vector excludes indexed prototype properties, so a hole also answers false.
 * Unknown entries may be revocable proxies. Never test them ahead of the actual read. */
function arrayBits(literal: ts.ArrayLiteralExpression): number | undefined {
  if (literal.elements.length > 32) return undefined;
  let mask = 0;
  for (const [i, entry] of literal.elements.entries()) {
    if (ts.isArrayLiteralExpression(entry)) mask |= 1 << i;
    else if (!ts.isObjectLiteralExpression(entry) && !ts.isOmittedExpression(entry) && !isPrimitiveValue(entry))
      return undefined;
  }
  return mask;
}

export function arrayTestAt(
  call: ts.CallExpression,
  known: KnownTypes,
  arrays: ProvenArrays,
  arrayOf: (value: Known) => SealedArray | undefined,
): ArrayTest | undefined {
  const asked = askedForArray(call, known);
  if (!asked) return undefined;
  if (arrays.kindOf(known.expression(asked))?.form === "typed") return { isNever: true };
  const direct = arrayOf(known.expression(asked));
  if (direct || !ts.isElementAccessExpression(asked) || ts.isOptionalChain(asked)) return direct;
  const table = known.expression(asked.expression);
  if (arrays.kindOf(table)?.form !== "fixed") return undefined;
  const [object, ...others] = table.types;
  if (typeof object !== "object") return undefined;
  const { at } = object.origin;
  if (others.some((other) => typeof other !== "object" || other.origin.at !== at)) return undefined;
  if (typeof at === "string" || !ts.isArrayLiteralExpression(at)) return undefined;
  if (!onlyHolds(known.expression(asked.argumentExpression), isNumber)) return undefined;
  const mask = arrayBits(at);
  return mask === undefined ? undefined : { access: asked, mask };
}

export function lowerArrayTest(
  call: ts.CallExpression,
  builder: IrFunctionBuilder,
  { tests }: SealedArrays,
  { value }: SealedCallSource,
): IrValueId | undefined {
  const test = tests.get(call);
  if (!test) return undefined;
  if ("mask" in test) {
    value(test.access.expression);
    const key = numberOf(builder, value(test.access.argumentExpression), false);
    // Shifts wrap modulo 32. Unused bits are zero, but larger or non-integral keys must still miss.
    const { index, isBelow } = indexBelow(builder, key, (i) =>
      builder.emitBinary("i32.lt_u", i, word(builder, 32), I32),
    );
    const shifted = builder.emitBinary("js.shr_u", word(builder, test.mask), index, I32);
    return builder.emitBinary("i32.and", shifted, isBelow, irBool());
  }
  const asked = value(call.arguments[0]!);
  if ("isNever" in test) return builder.emitConst({ kind: "bool", value: false }, irBool());
  return test.mayBeNullish
    ? builder.emitUnary("i32.eqz", emitNullishTest(builder, asked), irBool())
    : builder.emitConst({ kind: "bool", value: true }, irBool());
}
