// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { ReceiverCall } from "./builtin-method-algorithms.js";
import {
  arrayLikeReceiver,
  indexKey,
  lengthOfArrayLike,
  relativeIndex,
  whereArgument,
  wherePositive,
} from "./dynamic-array-like.js";
import { indexSearch, type Direction } from "./dynamic-index-loop.js";
import { bySign, fromEnd, nonNegative } from "./dynamic-number-steps.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import { BOOLEAN, CARRIER, F64, booleanConst, numberConst, numberOf } from "./dynamic-value-types.js";

/** The method that searches in each direction. */
const METHOD = { up: "indexOf", down: "lastIndexOf" } as const;

/**
 * Array.prototype.indexOf (§23.1.3.17) and (#7914) lastIndexOf (§23.1.3.20): the first index from the start index,
 * counting up or down, whose element is present and strictly equal to the search element, else -1. An empty receiver
 * answers -1 before fromIndex is converted, so its `valueOf` never runs. On a String or String object the realm lacks
 * the String's own index properties: the run-time abort.
 */
export const arraySearch =
  (direction: Direction) =>
  (b: ObjectStaticBuilders, call: ReceiverCall, result: IrValueId): IrInstr[] => {
    const { instr } = call;
    const method = METHOD[direction];
    const search = call.args[0];
    const notFound: Arm = (r) => {
      const number = b.fresh();
      return [numberConst(-1, number), b.intrinsic(instr, "js.number.box", [number], r)];
    };
    const find =
      (object: IrValueId): Arm =>
      (r) => {
        const [length, start, stopped, zero, hit] = Array.from({ length: 5 }, b.fresh);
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
        // Up, a miss leaves the index at or past the length; down, below 0.
        const end = direction === "up" ? length : zero;
        return [
          ...lengthOfArrayLike(b, instr, object, length).instrs,
          ...wherePositive(
            b,
            length,
            (s) => [
              ...(search === undefined ? [b.intrinsic(instr, "js.value.undefined", [], element)] : []),
              numberConst(0, zero),
              ...START_INDEX[direction](b, call, length, start),
              ...indexSearch(b, `${method} index`, start, end, matches, stopped, direction),
              {
                kind: "binary",
                op: direction === "up" ? "f64.lt" : "f64.ge",
                lhs: stopped,
                rhs: end,
                result: hit,
                resultType: BOOLEAN,
              },
              b.branch(hit, (t) => [b.intrinsic(instr, "js.number.box", [stopped], t)], notFound, s, CARRIER),
            ],
            notFound,
            r,
          ),
        ];
      };
    const onString: Arm = (r) =>
      b.abort(instr, `Array.prototype.${method} on a String: the realm lacks its index properties`, r);
    return arrayLikeReceiver(b, call, method, onString, find, result);
  };

type StartIndex = (b: ObjectStaticBuilders, call: ReceiverCall, length: IrValueId, result: IrValueId) => IrInstr[];

const START_INDEX: Record<Direction, StartIndex> = {
  /** indexOf (steps 4–9): absent or not, a relative index (from 0 where absent: ToIntegerOrInfinity(undefined)). */
  up: (b, { instr, args: [, fromIndex] }, length, result) =>
    fromIndex === undefined ? [numberConst(0, result)] : relativeIndex(b, instr, fromIndex, length, result),
  /**
   * lastIndexOf (steps 4–6): absent (not `undefined`) is len - 1; else min(n, len - 1) where n ≥ 0 (NaN and -0 are
   * +0), len + n where n < 0 (-∞ and any start below 0 search nothing).
   */
  down: (b, call, length, result) => {
    const absent: Arm = (r) => {
      const minusOne = b.fresh();
      return [numberConst(-1, minusOne), fromEnd(minusOne, length, r)];
    };
    const given =
      (fromIndex: IrValueId): Arm =>
      (r) => {
        const [one, last] = [b.fresh(), b.fresh()];
        return [
          numberConst(1, one),
          numberOf("f64.sub", length, one, last),
          ...bySign(
            b,
            call.instr,
            fromIndex,
            (whole, s) => [fromEnd(whole, length, s)],
            (whole, s) => {
              const positive = b.fresh();
              return [...nonNegative(b, whole, positive), b.intrinsic(call.instr, "math.min", [positive, last], s)];
            },
            r,
          ),
        ];
      };
    return whereArgument(b, call, 1, given, absent, result, F64);
  },
};
