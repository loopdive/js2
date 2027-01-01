// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7313) The position a relative index names, as the array methods read one (§23.1.3.17 steps 4-9): ToIntegerOrInfinity,
 * and a negative one counts from the end.
 */
import type { IrFunctionBuilder } from "../builder.js";
import { irVal, type IrType, type IrValueId } from "../nodes.js";

const I32: IrType = irVal({ kind: "i32" });
const F64: IrType = irVal({ kind: "f64" });

/**
 * The first index a scan visits from the f64 `index` of an array of the i32 `length`, saturated to i32: upward it is not
 * negative and may lie past the end; `downward` (§23.1.3.20 steps 4-7) it is below the length and may be negative.
 */
export function emitRelativeIndex(
  b: IrFunctionBuilder,
  index: IrValueId,
  length: IrValueId,
  downward = false,
): IrValueId {
  const end = () => b.emitUnary("f64.convert_i32_s", length, F64);
  return b.emitUnary("i32.trunc_sat_f64_s", emitRelativePlace(b, index, end, downward), I32);
}

/** (#9888) The same as a number, for an array of any `length`. */
export function emitRelativePlace(
  b: IrFunctionBuilder,
  index: IrValueId,
  length: () => IrValueId,
  downward = false,
): IrValueId {
  const zero = b.emitConst({ kind: "f64", value: 0 }, F64);
  const notANumber = b.emitBinary("f64.ne", index, index, I32);
  // Adding 0 makes -0 a 0: a search answers with the place that it started at.
  const integer = b.emitBinary("f64.add", b.emitUnary("f64.trunc", index, F64), zero, F64);
  const n = b.emitSelect(notANumber, zero, integer, F64);
  const end = length();
  const fromEnd = b.emitBinary("f64.add", end, n, F64);
  const nonNegative = b.emitBinary("f64.ge", n, zero, I32);
  if (downward) {
    const last = b.emitBinary("f64.sub", end, b.emitConst({ kind: "f64", value: 1 }, F64), F64);
    const clamped = b.emitSelect(b.emitBinary("f64.lt", n, last, I32), n, last, F64);
    return b.emitSelect(nonNegative, clamped, fromEnd, F64);
  }
  const clamped = b.emitSelect(b.emitBinary("f64.lt", fromEnd, zero, I32), zero, fromEnd, F64);
  return b.emitSelect(nonNegative, n, clamped, F64);
}

/** The places from the f64 `start` to `end` of an array of the i32 `length`: all, where neither is given. */
export function emitRelativeRange(
  b: IrFunctionBuilder,
  { start, end }: { readonly start: IrValueId | undefined; readonly end: IrValueId | undefined },
  length: IrValueId,
): readonly [start: IrValueId, end: IrValueId] {
  const placeOf = (index: IrValueId): IrValueId => {
    const place = emitRelativeIndex(b, index, length);
    return b.emitSelect(b.emitBinary("i32.lt_s", place, length, I32), place, length, I32);
  };
  const first = start === undefined ? b.emitConst({ kind: "i32", value: 0 }, I32) : placeOf(start);
  return [first, end === undefined ? length : placeOf(end)];
}

/** (#10831) The same as numbers, for an array of any `length`. */
export function emitRelativePlaces(b: IrFunctionBuilder, bounds: readonly IrValueId[], length: IrValueId) {
  const [start = b.emitConst({ kind: "f64", value: 0 }, F64), end = length] = bounds.map((bound) => {
    const place = emitRelativePlace(b, bound, () => length);
    return b.emitSelect(b.emitBinary("f64.lt", place, length, I32), place, length, F64);
  });
  return { start, end };
}
