// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Divides integers as integers (#9224). `a % b` comes with a test at run time whether both are integers, and
 * `Math.trunc(a / b)` divides as f64. Where the ranges answer the test and the result is an int32, it is computed as one,
 * so that `narrowIntegers` can go on with it. Any other branch between two values that the ranges decide goes too.
 */
import { int32Range } from "../analysis/integer-range.js";
import { convertedBy, roundedQuotientOf, signedRemainderOf } from "../analysis/integer-divisions.js";
import type { IntegerRanges } from "../analysis/value-ranges.js";
import type { IrFunction, IrInstr, IrInstrBinary, IrInstrUnary, IrValueId } from "../core/nodes.js";
import { irVal } from "../core/types.js";
import { FreshValues, rewriteBlocks, type Computation } from "./rewriting.js";

const I32 = irVal({ kind: "i32" });

export function divideIntegers(fn: IrFunction, ranges: IntegerRanges): IrFunction {
  if (fn.asyncPlan) return fn;
  const fresh = new FreshValues(fn.valueCount);
  const { defs } = ranges;
  const isInt32 = (value: IrValueId): boolean => int32Range(ranges.rangeOf(value)) !== undefined;

  const answer = (computation: Computation, user: IrInstr, out: IrInstr[]): IrValueId =>
    fresh.answer(computation, I32, user, out);

  const wordOf = (rand: IrValueId, user: IrInstr, out: IrInstr[]): IrValueId =>
    answer({ kind: "unary", op: "i32.trunc_sat_f64_s", rand }, user, out);

  /** The i32 of an i64 operand: a constant, or converted from an f64. */
  const lowHalfOf = (rand: IrValueId, user: IrInstr, out: IrInstr[]): IrValueId => {
    const number = convertedBy("i64.trunc_f64_s", rand, defs);
    return number === undefined
      ? answer({ kind: "unary", op: "i32.wrap_i64", rand }, user, out)
      : wordOf(number, user, out);
  };

  /** The i32 of what `instr` divides, if that and its operands are known to be integers in range. */
  const dividedBy = (instr: IrInstrUnary | IrInstrBinary, out: IrInstr[]): IrValueId | undefined => {
    const isRemainder = instr.kind === "binary";
    const division = isRemainder ? signedRemainderOf(instr, defs) : roundedQuotientOf(instr, defs);
    if (!division || !isInt32(instr.result!)) return undefined;
    const { lhs, rhs, result } = division;
    // The integer division rounds towards zero.
    const roundsDown = "rounding" in division && division.rounding === "f64.floor";
    if (isInt32(lhs) && isInt32(rhs) && (!roundsDown || ranges.rangeOf(lhs)!.min >= 0)) {
      const [op, toWord] = isRemainder ? (["i32.rem_s", lowHalfOf] as const) : (["i32.div_s", wordOf] as const);
      return answer({ kind: "binary", op, lhs: toWord(lhs, instr, out), rhs: toWord(rhs, instr, out) }, instr, out);
    }
    return isRemainder ? answer({ kind: "unary", op: "i32.wrap_i64", rand: result! }, instr, out) : undefined;
  };

  const blocks = rewriteBlocks(fn, (instr, out) => {
    const taken = instr.kind === "if" ? ranges.constantOf(instr.cond) : undefined;
    if (instr.kind === "if" && taken !== undefined) {
      out.push({ ...instr, cond: answer({ kind: "const", value: { kind: "i32", value: taken } }, instr, out) });
      return;
    }
    const rand = instr.kind === "unary" || instr.kind === "binary" ? dividedBy(instr, out) : undefined;
    const { result, resultType, site } = instr;
    out.push(rand === undefined ? instr : { kind: "unary", op: "f64.convert_i32_s", rand, result, resultType, site });
  });
  return blocks === fn.blocks ? fn : { ...fn, blocks, valueCount: fresh.count };
}
