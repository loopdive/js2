// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7914) The arguments of an Array.prototype algorithm's call, read either way a call reaches it: fixed at a method
 * call's site, or off the argument vector of the realm's built-in caller (and of a shared algorithm's function,
 * `dynamic-array-algorithms.ts`).
 */
import type { IrInstr, IrType, IrValueId } from "../core/nodes.js";
import type { ReceiverCall } from "./builtin-method-algorithms.js";
import { forEachArgument } from "./dynamic-index-loop.js";
import { nonNegative } from "./dynamic-number-steps.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { argumentCount } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import { booleanOf, numberConst, numberOf } from "./dynamic-value-types.js";

/**
 * (#7914) `present` over the argument `call` passes at `index`, else `absent`, into `result` of `type`: for an argument
 * whose absence differs from `undefined` (reduce's initial value, lastIndexOf's fromIndex, splice's counts). Known at
 * a method call's site; the vector's count decides in the realm's caller.
 */
export function whereArgument(
  b: ObjectStaticBuilders,
  call: ReceiverCall,
  index: number,
  present: (value: IrValueId) => Arm,
  absent: Arm,
  result: IrValueId,
  type: IrType,
): IrInstr[] {
  const vector = call.argumentVector;
  const value = call.args[index];
  if (vector === undefined) return value === undefined ? absent(result) : present(value)(result);
  // The realm's caller reads every leading argument off its vector (`undefined` past its end).
  const [count, position, passes] = [b.fresh(), b.fresh(), b.fresh()];
  return [
    argumentCount(vector, count),
    numberConst(index, position),
    booleanOf("f64.gt", count, position, passes),
    b.branch(passes, present(value!), absent, result, type),
  ];
}

/** The arguments a call passes from a position on: their `count` (its `instrs`), and a visit of each. */
export interface PassedArguments {
  readonly instrs: IrInstr[];
  readonly count: IrValueId;
  /** `visit` of each argument and its position from the first, in order; a vector's in the loop named `name`. */
  readonly each: (name: string, visit: (value: IrValueId, position: IrValueId) => IrInstr[]) => IrInstr[];
}

/**
 * (#7914) The arguments `call` passes from `from` on (push's, splice's items): known at a method call's site, read off
 * the vector in the realm's caller.
 */
export function argumentsFrom(b: ObjectStaticBuilders, call: ReceiverCall, from: number): PassedArguments {
  const count = b.fresh();
  const vector = call.argumentVector;
  if (vector === undefined) {
    const values = call.args.slice(from);
    return {
      instrs: [numberConst(values.length, count)],
      count,
      each: (_name, visit) =>
        values.flatMap((value, position) => {
          const at = b.fresh();
          return [numberConst(position, at), ...visit(value, at)];
        }),
    };
  }
  // From the first argument, the vector's count and index are the count and position themselves.
  if (from === 0)
    return {
      instrs: [argumentCount(vector, count)],
      count,
      each: (name, visit) => {
        const zero = b.fresh();
        return [numberConst(0, zero), ...forEachArgument(b, name, vector, zero, count, visit)];
      },
    };
  const [total, first, rest] = [b.fresh(), b.fresh(), b.fresh()];
  return {
    instrs: [
      argumentCount(vector, total),
      numberConst(from, first),
      numberOf("f64.sub", total, first, rest),
      ...nonNegative(b, rest, count),
    ],
    count,
    each: (name, visit) =>
      forEachArgument(b, name, vector, first, total, (value, index) => {
        const position = b.fresh();
        return [numberOf("f64.sub", index, first, position), ...visit(value, position)];
      }),
  };
}
