// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { IR_CLOSURE_ARGUMENT, IR_CLOSURE_ARGUMENT_COUNT } from "../core/closure-invocation-callables.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import {
  arrayLikeReceiver,
  failure,
  indexKey,
  lengthOfArrayLike,
  setLength,
  setOrThrow,
  stringMutation,
} from "./dynamic-array-like.js";
import { closureCall } from "./dynamic-function-methods.js";
import { indexLoop } from "./dynamic-index-loop.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { BOOLEAN, CARRIER, F64, numberConst } from "./dynamic-value-types.js";

const METHOD = "push";

/**
 * Array.prototype.push (§23.1.3.23) Sets each argument at the next index, in order, then `length`, and answers the new
 * length; a length past 2^53 - 1 is the TypeError before any Set. A call through the realm's built-in caller reads its
 * arguments from the caller's vector.
 */
export function arrayPush(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const { instr, args, argumentVector } = call;
  const push =
    (object: IrValueId) =>
    (r: IrValueId): IrInstr[] => {
      const [length, count, end, max, fits] = Array.from({ length: 5 }, b.fresh);
      const setAt = (position: IrValueId, value: IrValueId): IrInstr[] => {
        const [index, key] = [b.fresh(), b.fresh()];
        return [
          { kind: "binary", op: "f64.add", lhs: length, rhs: position, result: index, resultType: F64 },
          ...indexKey(b, index, key),
          ...setOrThrow(b, METHOD, object, key, value),
        ];
      };
      const setArguments = (): IrInstr[] => {
        if (argumentVector === undefined)
          return args.flatMap((value, position) => {
            const offset = b.fresh();
            return [numberConst(position, offset), ...setAt(offset, value)];
          });
        const zero = b.fresh();
        return [
          numberConst(0, zero),
          ...indexLoop(b, "pushIndex", zero, count, (position) => {
            const value = b.fresh();
            return [closureCall(IR_CLOSURE_ARGUMENT, [argumentVector, position], value), ...setAt(position, value)];
          }),
        ];
      };
      return [
        ...lengthOfArrayLike(b, instr, object, length),
        argumentVector === undefined
          ? numberConst(args.length, count)
          : closureCall(IR_CLOSURE_ARGUMENT_COUNT, [argumentVector], count, F64),
        { kind: "binary", op: "f64.add", lhs: length, rhs: count, result: end, resultType: F64 },
        numberConst(Number.MAX_SAFE_INTEGER, max),
        { kind: "binary", op: "f64.le", lhs: end, rhs: max, result: fits, resultType: BOOLEAN },
        b.branch(
          fits,
          (s) => [
            ...setArguments(),
            ...setLength(b, instr, METHOD, object, end),
            b.intrinsic(instr, "js.number.box", [end], s),
          ],
          (s) => failure(b, instr, "Array.prototype.push would make the length exceed 2^53 - 1", s),
          r,
          CARRIER,
        ),
      ];
    };
  return arrayLikeReceiver(b, call, METHOD, stringMutation(b, instr, METHOD), push, result);
}
