// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9659) What is tested of the bounds of a loop in front of it, so that the ranges find the end of its counters. */
import { MAX_CHECKED_BOUND } from "../analysis/counter-bounds.js";
import type { IrLoop } from "../analysis/slot-ssa.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { NewValues } from "./new-values.js";

/** The index `(y * n + x) * 4` of two counters below a size `n` is an int32 for all sizes up to this. */
const GREATEST_SIZE = 2 ** 14 - 1;

/** The answer of a check, and what the checked copy of the loop reads in place of the bounds. */
export interface BoundCheck {
  readonly cond: IrValueId;
  readonly replaced: ReadonlyMap<IrValueId, IrValueId>;
}

/** Emits a check of `bounds` to `out`, in front of `loop`. */
export type EmitCheck = (bounds: readonly IrValueId[], loop: IrLoop, values: NewValues, out: IrInstr[]) => BoundCheck;

/** Each bound is finite, by a limit that `CheckedMagnitudes` finds behind this. */
export const areFinite: EmitCheck = (bounds, loop, values, out) => {
  const limit = values.constantNumber(MAX_CHECKED_BOUND, loop, out);
  const tests = bounds.map((rand) => {
    const lhs = values.number({ kind: "unary", op: "f64.abs", rand }, loop, out);
    return values.word({ kind: "binary", op: "f64.le", lhs, rhs: limit }, loop, out);
  });
  return { cond: values.all(tests, loop, out), replaced: new Map() };
};

/** Require bit equality so that uses in the copy can still distinguish -0 from 0. */
function checkedIntegers(small: boolean): EmitCheck {
  return (bounds, loop, values, out) => {
    const mask = small ? values.constantWord(GREATEST_SIZE, loop, out) : undefined;
    const replaced = new Map<IrValueId, IrValueId>();
    const tests = bounds.map((bound) => {
      const whole =
        mask === undefined
          ? values.number(
              {
                kind: "unary",
                op: "f64.convert_i32_s",
                rand: values.word({ kind: "unary", op: "i32.trunc_sat_f64_s", rand: bound }, loop, out),
              },
              loop,
              out,
            )
          : values.number({ kind: "binary", op: "js.bitand", lhs: bound, rhs: mask }, loop, out);
      replaced.set(bound, whole);
      return values.haveSameBits(whole, bound, loop, out);
    });
    return { cond: values.all(tests, loop, out), replaced };
  };
}

/** A size from 0 to GREATEST_SIZE keeps y * n + x within int32 too. */
export const areWhole = checkedIntegers(true);
/** Signed offsets and linear loop limits can be much larger than the sides of a square. */
export const areWords = checkedIntegers(false);
