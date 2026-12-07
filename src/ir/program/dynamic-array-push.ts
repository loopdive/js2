// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { ReceiverCall } from "./builtin-method-algorithms.js";
import {
  argumentsFrom,
  arrayLikeReceiver,
  indexKey,
  lengthOfArrayLike,
  setLength,
  setOrThrow,
  stringMutation,
  wherePositive,
} from "./dynamic-array-like.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { argumentCount, typeErrorAnswer } from "./dynamic-realm-calls.js";
import { BOOLEAN, CARRIER, F64, numberConst, numberOf } from "./dynamic-value-types.js";

const METHOD = "push";
/** The run-time abort of push with arguments on a String or String object. */
const STRING_INDEX =
  "Array.prototype.push on a String: it would define an index on its String object, then fail to set its length";

/**
 * Array.prototype.push (§23.1.3.23) Sets each argument at the next index, in order, then `length`, and answers the new
 * length; a length past 2^53 - 1 is the TypeError before any Set. A call through the realm's built-in caller reads its
 * arguments from the caller's vector. On a String, push without arguments is the TypeError of its Set of `length`; with
 * arguments it would first define an index on the String object, which the realm cannot: the run-time abort
 * ({@link STRING_INDEX}).
 */
export function arrayPush(b: ObjectStaticBuilders, call: ReceiverCall, result: IrValueId): IrInstr[] {
  const { instr } = call;
  const push =
    (object: IrValueId) =>
    (r: IrValueId): IrInstr[] => {
      const [length, end, max, fits] = Array.from({ length: 4 }, b.fresh);
      const passed = argumentsFrom(b, call, 0);
      const read = lengthOfArrayLike(b, instr, object, length);
      const setAt = (position: IrValueId, value: IrValueId): IrInstr[] => {
        const [index, key] = [b.fresh(), b.fresh()];
        return [
          numberOf("f64.add", length, position, index),
          ...indexKey(b, index, key),
          ...setOrThrow(b, METHOD, object, key, value),
        ];
      };
      return [
        ...read.instrs,
        ...passed.instrs,
        numberOf("f64.add", length, passed.count, end),
        numberConst(Number.MAX_SAFE_INTEGER, max),
        { kind: "binary", op: "f64.le", lhs: end, rhs: max, result: fits, resultType: BOOLEAN },
        b.branch(
          fits,
          (s) => [
            ...passed.each(`${METHOD} index`, (value, position) => setAt(position, value)),
            ...setLength(b, instr, METHOD, object, read.key, end),
            b.intrinsic(instr, "js.number.box", [end], s),
          ],
          (s) => typeErrorAnswer(b, instr, "Array.prototype.push would make the length exceed 2^53 - 1", s),
          r,
          CARRIER,
        ),
      ];
    };
  return arrayLikeReceiver(b, call, METHOD, onString(b, call), push, result);
}

/** push on a String: the TypeError without arguments, else the abort; a vector's count decides at run time. */
function onString(b: ObjectStaticBuilders, { instr, args, argumentVector }: ReceiverCall) {
  const mutation = stringMutation(b, instr, METHOD);
  const indices = (r: IrValueId) => b.abort(instr, STRING_INDEX, r);
  if (argumentVector === undefined) return args.length === 0 ? mutation : indices;
  return (r: IrValueId): IrInstr[] => {
    const count = b.fresh();
    return [argumentCount(argumentVector, count), ...wherePositive(b, count, indices, mutation, r)];
  };
}
