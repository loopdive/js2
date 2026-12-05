// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { arrayLikeReceiver, indexKey, lengthOfArrayLike, wherePositive } from "./dynamic-array-like.js";
import { indexSearch } from "./dynamic-index-loop.js";
import { nonNegative, truncatedNumber } from "./dynamic-number-steps.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall } from "./dynamic-realm-calls.js";
import { BOOLEAN, CARRIER, F64, booleanConst, numberConst } from "./dynamic-value-types.js";

const METHOD = "indexOf";
/** The run-time abort on a String or String object: the realm lacks a String's own index properties. */
const STRING_INDICES = "Array.prototype.indexOf on a String: the realm lacks its index properties";

/**
 * Array.prototype.indexOf (§23.1.3.17): the first index from ToIntegerOrInfinity(fromIndex) (from the end where it is
 * negative) whose element is present and strictly equal to the search element, else -1; an empty receiver answers -1
 * before fromIndex is converted.
 */
export function arrayIndexOf(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const {
    instr,
    args: [search, fromIndex],
  } = call;
  const notFound = (r: IrValueId): IrInstr[] => {
    const number = b.fresh();
    return [numberConst(-1, number), b.intrinsic(instr, "js.number.box", [number], r)];
  };
  const find =
    (object: IrValueId) =>
    (r: IrValueId): IrInstr[] => {
      const [length, start, stopped, hit] = Array.from({ length: 4 }, b.fresh);
      const element = search ?? b.fresh();
      const matches = (index: IrValueId, found: IrValueId): IrInstr[] => {
        const [key, present] = [b.fresh(), b.fresh()];
        return [
          ...indexKey(b, index, key),
          realmCall("js.object.has", [object, key], present),
          b.branch(
            present,
            (s) => {
              const value = b.fresh();
              return [
                realmCall("js.object.get", [object, key, object], value),
                b.intrinsic(instr, "js.value.strict_eq", [value, element], s),
              ];
            },
            (s) => [booleanConst(false, s)],
            found,
            BOOLEAN,
          ),
        ];
      };
      return [
        ...lengthOfArrayLike(b, instr, object, length).instrs,
        ...wherePositive(
          b,
          length,
          (s) => [
            ...(search === undefined ? [b.intrinsic(instr, "js.value.undefined", [], element)] : []),
            ...startIndex(b, instr, fromIndex, length, start),
            ...indexSearch(b, `${METHOD} index`, start, length, matches, stopped),
            { kind: "binary", op: "f64.lt", lhs: stopped, rhs: length, result: hit, resultType: BOOLEAN },
            b.branch(hit, (t) => [b.intrinsic(instr, "js.number.box", [stopped], t)], notFound, s, CARRIER),
          ],
          notFound,
          r,
        ),
      ];
    };
  const onString = (r: IrValueId) => b.abort(instr, STRING_INDICES, r);
  return arrayLikeReceiver(b, call, METHOD, onString, find, result);
}

/**
 * The start index of the search into `result`: ToIntegerOrInfinity(`fromIndex`) where it is at least 0, else counted
 * from `length`; at least 0 either way ({@link nonNegative}: the clamp {@link truncatedNumber} leaves to its caller,
 * which also makes a -0 or NaN fromIndex start at +0).
 */
function startIndex(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  fromIndex: IrValueId | undefined,
  length: IrValueId,
  result: IrValueId,
): IrInstr[] {
  if (fromIndex === undefined) return [numberConst(0, result)];
  const [whole, zero, forward] = Array.from({ length: 3 }, b.fresh);
  return [
    ...truncatedNumber(b, instr, fromIndex, whole),
    numberConst(0, zero),
    { kind: "binary", op: "f64.ge", lhs: whole, rhs: zero, result: forward, resultType: BOOLEAN },
    b.branch(
      forward,
      (r) => nonNegative(b, whole, r),
      (r) => {
        const fromEnd = b.fresh();
        return [
          { kind: "binary", op: "f64.add", lhs: length, rhs: whole, result: fromEnd, resultType: F64 },
          ...nonNegative(b, fromEnd, r),
        ];
      },
      result,
      F64,
    ),
  ];
}
