// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8581) Array.prototype.fill and copyWithin: the methods that overwrite a relative range and answer the receiver. */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { arrayLikeReceiver, indexKey, lengthOfArrayLike, setOrThrow, unlessStringWrite } from "./dynamic-array-like.js";
import { moveElement } from "./dynamic-array-shift.js";
import { DOWN, descending, indexLoop } from "./dynamic-index-loop.js";
import { relativeIndex, relativeRange } from "./dynamic-number-steps.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { operand } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import { booleanOf, carried, difference, numberConst, statementIf, sum } from "./dynamic-value-types.js";

/** The writes of a method: the instructions that find them, their number, and their steps. */
interface Writes {
  readonly instrs: IrInstr[];
  readonly count: IrValueId;
  readonly steps: IrInstr[];
}

/**
 * The method `method`: ToObject of the receiver and its length, then the writes `writesOf` answers; the object is the
 * result. A String object's elements cannot be written, so one with any to write is the TypeError.
 */
const overwriting =
  (
    method: string,
    writesOf: (b: ObjectStaticBuilders, call: BuiltinCall, object: IrValueId, length: IrValueId) => Writes,
  ) =>
  (b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] => {
    const { instr } = call;
    const overwrite =
      (object: IrValueId): Arm =>
      (r) => {
        const length = b.fresh();
        const { instrs, count, steps } = writesOf(b, call, object, length);
        const any = (some: IrValueId): IrInstr[] => {
          const zero = b.fresh();
          return [numberConst(0, zero), booleanOf("f64.lt", zero, count, some)];
        };
        const written: Arm = (s) => [...steps, carried(object, s)];
        return [
          ...lengthOfArrayLike(b, instr, object, length).instrs,
          ...instrs,
          ...unlessStringWrite(b, instr, method, object, any, written)(r),
        ];
      };
    return arrayLikeReceiver(b, call, method, undefined, overwrite, result);
  };

/** Array.prototype.fill (§23.1.3.7): the value Set at each index of the relative range, holes included. */
export const arrayFill = overwriting("fill", (b, call, object, length) => {
  const [value, start, end] = call.args;
  const filled = operand(b, call.instr, value);
  const range = relativeRange(b, call.instr, start, end, length);
  const steps = indexLoop(b, "fill index", range.from, range.to, (index) => {
    const key = b.fresh();
    return [...indexKey(b, index, key), ...setOrThrow(b, "fill", object, key, filled.value)];
  });
  return { instrs: [...filled.instrs, ...range.instrs], count: range.count, steps };
});

/**
 * Array.prototype.copyWithin (§23.1.3.4): the elements of the relative range move to the relative target, as many as
 * fit, from the last one down where the target lies inside the range, so that none is overwritten before it is read.
 */
export const arrayCopyWithin = overwriting("copyWithin", (b, call, object, length) => {
  const [target, start, end] = call.args;
  const [to, room, count, zero, behind, copied, inside, overlaps] = Array.from({ length: 8 }, b.fresh);
  const range = relativeRange(b, call.instr, start, end, length);
  const last = descending(b, count);
  const move = (offset: IrValueId): IrInstr[] => {
    const [source, destination] = [b.fresh(), b.fresh()];
    return [
      sum(range.from, offset, source),
      sum(to, offset, destination),
      ...moveElement(b, "copyWithin", object, source, destination),
    ];
  };
  return {
    count,
    instrs: [
      ...relativeIndex(b, call.instr, target, length, to),
      ...range.instrs,
      difference(length, to, room),
      b.intrinsic(call.instr, "math.min", [range.count, room], count),
    ],
    steps: [
      sum(range.from, count, copied),
      booleanOf("f64.lt", range.from, to, behind),
      booleanOf("f64.lt", to, copied, inside),
      booleanOf("i32.and", behind, inside, overlaps),
      statementIf(
        overlaps,
        [...last.instrs, ...indexLoop(b, "copyWithin index down", last.first, last.end, move, DOWN)],
        [numberConst(0, zero), ...indexLoop(b, "copyWithin index", zero, count, move)],
      ),
    ],
  };
});
