// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9377, #9393) The IR of `new Array(n)`, where the array is a vector of numbers. */
import type { ts } from "../../ts-api.js";
import { isFilledAtOnce, isSizedArray } from "../../shared/sized-arrays.js";
import { irTypedArrayNewSymbol } from "../core/vector-runtime.js";
import { irIntrinsicFuncRef } from "../callable-bindings.js";
import type { SourceNumberVectors } from "../dynamic/source-number-vectors.js";
import { type IrType, irVal, irVec, type IrValueId } from "../nodes.js";
import type { InPlaceContext, InPlaceHost } from "../lowering/in-place-callback-lowering.js";
import { emitThrowRangeErrorIf } from "../realm/throw-type-error.js";
import { toF64, toNumber } from "./number-buffer-lowering.js";
import { I32, i32 } from "./place-loops.js";
import { callVectorHelper } from "./vector-method-lowering.js";
import { lowerCheckedLength } from "./typed-array-allocation-lowering.js";

const F64: IrType = irVal({ kind: "f64" });
const LENGTHS = { longest: 2 ** 32 - 1, message: "Invalid array length" };

/** Holes, which are NaN, or zeros where a `fill` follows, and a RangeError for a length that no array has. `undefined` for a node that allocates no number vector. */
export function lowerSizedVector<C extends InPlaceContext<C>>(
  node: ts.NewExpression | ts.CallExpression,
  cx: C & { readonly resolver?: { readonly numberVectors?: Pick<SourceNumberVectors, "isVector"> } },
  host: InPlaceHost<C>,
): IrValueId | undefined {
  if (!isSizedArray(node) || !cx.resolver?.numberVectors?.isVector(node)) return undefined;
  const b = cx.builder;
  // The length of an array of the realm is a number in a box.
  const length = toF64(toNumber(host.lowerExpr(node.arguments![0]!, cx, F64), b), b);
  const isFraction = b.emitBinary("f64.ne", length, b.emitUnary("f64.trunc", length, F64), I32);
  emitThrowRangeErrorIf(b, isFraction, LENGTHS.message);
  const places = lowerCheckedLength(length, LENGTHS, b);
  const vector = b.emitCall(irIntrinsicFuncRef(irTypedArrayNewSymbol("f64")), [places], irVec(F64, true))!;
  if (!isFilledAtOnce(node)) {
    const hole = b.emitConst({ kind: "f64", value: NaN }, F64);
    callVectorHelper("fill", [vector, hole, i32(b, 0), places], null, b);
  }
  return vector;
}
