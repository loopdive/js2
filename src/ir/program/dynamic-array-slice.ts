// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { FULL_DATA_DESCRIPTOR } from "../../shared/contracts/descriptor-word.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import {
  STRING_ELEMENTS,
  arrayLikeReceiver,
  defineIndex,
  indexKey,
  lengthOfArrayLike,
  setLength,
} from "./dynamic-array-like.js";
import { arraySpeciesCreate, isArrayValue } from "./dynamic-array-species.js";
import { indexLoop } from "./dynamic-index-loop.js";
import { nonNegative, relativeEnd, relativeIndex } from "./dynamic-number-steps.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall } from "./dynamic-realm-calls.js";
import { F64, numberConst, statementIf } from "./dynamic-value-types.js";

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
      const [length, from, distance, count, isArray, descriptor] = Array.from({ length: 6 }, b.fresh);
      const read = lengthOfArrayLike(b, instr, object, length);
      const to = relativeEnd(b, instr, end, length);
      const visit = (index: IrValueId): IrInstr[] => {
        const [key, present, value, offset] = Array.from({ length: 4 }, b.fresh);
        return [
          ...indexKey(b, index, key),
          realmCall("js.object.has", [object, key], present),
          statementIf(present, [
            realmCall("js.object.get", [object, key, object], value),
            { kind: "binary", op: "f64.sub", lhs: index, rhs: from, result: offset, resultType: F64 },
            ...defineIndex(b, out, offset, value, descriptor),
          ]),
        ];
      };
      return [
        ...read.instrs,
        ...relativeIndex(b, instr, start, length, from),
        ...to.instrs,
        { kind: "binary", op: "f64.sub", lhs: to.end, rhs: from, result: distance, resultType: F64 },
        ...nonNegative(b, distance, count),
        ...isArrayValue(b, instr, object, isArray),
        arraySpeciesCreate(b, instr, object, isArray, count, out),
        numberConst(FULL_DATA_DESCRIPTOR, descriptor),
        ...indexLoop(b, `${METHOD} index`, from, to.end, visit),
        ...setLength(b, instr, METHOD, out, read.key, count),
      ];
    };
  return arrayLikeReceiver(b, call, METHOD, STRING_ELEMENTS, copy, result);
}
