// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { FULL_DATA_DESCRIPTOR } from "../../shared/contracts/descriptor-word.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { STRING_ELEMENTS, arrayLikeReceiver, copyPresent, lengthOfArrayLike, setLength } from "./dynamic-array-like.js";
import { arraySpeciesCreate, isArrayValue } from "./dynamic-array-species.js";
import { indexLoop } from "./dynamic-index-loop.js";
import { relativeRange } from "./dynamic-number-steps.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { numberConst } from "./dynamic-value-types.js";

const METHOD = "slice";

/**
 * (#8070) Array.prototype.slice (§23.1.3.28): the relative start and end (an `undefined` end is the length), the result
 * of ArraySpeciesCreate of their distance, each present element defined at its offset from the start, then the
 * result's `length` Set to that distance.
 */
export function arraySlice(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const {
    instr,
    args: [start, end],
  } = call;
  const copy =
    (object: IrValueId) =>
    (out: IrValueId): IrInstr[] => {
      const length = b.fresh();
      const read = lengthOfArrayLike(b, instr, object, length);
      const range = relativeRange(b, instr, start, end, length);
      return [...read.instrs, ...range.instrs, ...copyRange(b, instr, METHOD, object, range, read.key, out)];
    };
  return arrayLikeReceiver(b, call, METHOD, STRING_ELEMENTS, copy, result);
}

/**
 * The elements of `object` from `from` before `to`, `count` of them, in the array of ArraySpeciesCreate(`object`,
 * `count`) into `out`: each present one at its distance from `from`, a hole as a hole, then `length` Set under
 * `lengthKey`. slice's answer and (#8518) splice's.
 */
export function copyRange(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  method: string,
  object: IrValueId,
  { from, to, count }: Readonly<Record<"from" | "to" | "count", IrValueId>>,
  lengthKey: IrValueId,
  out: IrValueId,
): IrInstr[] {
  const [isArray, descriptor] = [b.fresh(), b.fresh()];
  return [
    ...isArrayValue(b, instr, object, isArray),
    arraySpeciesCreate(b, instr, object, isArray, count, out),
    numberConst(FULL_DATA_DESCRIPTOR, descriptor),
    ...indexLoop(b, `${method} index`, from, to, (index) =>
      copyPresent(b, object, index, out, { op: "f64.sub", by: from }, descriptor),
    ),
    ...setLength(b, instr, method, out, lengthKey, count),
  ];
}
