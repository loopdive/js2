// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { arrayLikeReceiver, indexKey, lengthOfArrayLike } from "./dynamic-array-like.js";
import { nonNegative } from "./dynamic-function-methods.js";
import { indexLoop } from "./dynamic-index-loop.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall } from "./dynamic-realm-calls.js";
import { booleanConst } from "./dynamic-value-chains.js";
import { BOOLEAN, CARRIER, F64, numberConst } from "./dynamic-value-types.js";

const METHOD = "indexOf";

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
  const answer = (value: number, r: IrValueId): IrInstr[] => {
    const number = b.fresh();
    return [numberConst(value, number), b.intrinsic(instr, "js.number.box", [number], r)];
  };
  const find =
    (object: IrValueId) =>
    (r: IrValueId): IrInstr[] => {
      const [length, zero, nonempty, start, stopped, hit] = Array.from({ length: 6 }, b.fresh);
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
        ...lengthOfArrayLike(b, instr, object, length),
        numberConst(0, zero),
        { kind: "binary", op: "f64.gt", lhs: length, rhs: zero, result: nonempty, resultType: BOOLEAN },
        b.branch(
          nonempty,
          (s) => [
            ...(search === undefined ? [b.intrinsic(instr, "js.value.undefined", [], element)] : []),
            ...startIndex(b, instr, fromIndex, length, start),
            ...indexLoop(b, "indexOfIndex", start, length, () => [], { test: matches, stopped }),
            { kind: "binary", op: "f64.lt", lhs: stopped, rhs: length, result: hit, resultType: BOOLEAN },
            b.branch(
              hit,
              (t) => [b.intrinsic(instr, "js.number.box", [stopped], t)],
              (t) => answer(-1, t),
              s,
              CARRIER,
            ),
          ],
          (s) => answer(-1, s),
          r,
          CARRIER,
        ),
      ];
    };
  const onString = (r: IrValueId) =>
    b.abort(instr, "Array.prototype.indexOf on a String: the realm lacks its index properties", r);
  return arrayLikeReceiver(b, call, METHOD, onString, find, result);
}

/** ToIntegerOrInfinity(`fromIndex`), counted from `length` where it is negative and then at least 0, into `result`. */
function startIndex(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  fromIndex: IrValueId | undefined,
  length: IrValueId,
  result: IrValueId,
): IrInstr[] {
  if (fromIndex === undefined) return [numberConst(0, result)];
  const [converted, whole, zero, negative, relative] = Array.from({ length: 5 }, b.fresh);
  return [
    ...b.toNumber(instr, fromIndex, converted),
    { kind: "unary", op: "f64.trunc", rand: converted, result: whole, resultType: F64 },
    numberConst(0, zero),
    { kind: "binary", op: "f64.lt", lhs: whole, rhs: zero, result: negative, resultType: BOOLEAN },
    b.branch(
      negative,
      (r) => [{ kind: "binary", op: "f64.add", lhs: length, rhs: whole, result: r, resultType: F64 }],
      (r) => [{ kind: "binary", op: "f64.add", lhs: whole, rhs: zero, result: r, resultType: F64 }],
      relative,
      F64,
    ),
    // A NaN fromIndex starts at 0.
    ...nonNegative(b, relative, result),
  ];
}
