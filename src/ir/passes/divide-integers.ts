// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Divides integers as integers (#9224). `a % b` comes with a test at run time whether both are integers, and
 * `Math.trunc(a / b)` divides as f64. Where the ranges answer the test and the result is an int32, it is computed as one,
 * so that `narrowIntegers` can go on with it.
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

  /** The i32 of an operand, which is an f64, or an i64 that was converted from one. */
  const wordOf = (value: IrValueId, user: IrInstr, out: IrInstr[]): IrValueId => {
    const constant = ranges.constantOf(value);
    const computation: Computation =
      constant === undefined
        ? { kind: "unary", op: "i32.trunc_sat_f64_s", rand: convertedBy("i64.trunc_f64_s", value, defs) ?? value }
        : { kind: "const", value: { kind: "i32", value: constant } };
    return fresh.answer(computation, I32, user, out);
  };

  /** The i32 of what `instr` divides, if that and its operands are known to be integers in range. */
  const dividedBy = (instr: IrInstrUnary | IrInstrBinary, out: IrInstr[]): IrValueId | undefined => {
    const isRemainder = instr.kind === "binary";
    const division = isRemainder ? signedRemainderOf(instr, defs) : roundedQuotientOf(instr, defs);
    if (!division || !isInt32(instr.result!)) return undefined;
    const { lhs, rhs } = division;
    if (isInt32(lhs) && isInt32(rhs) && ranges.rangeOf(lhs)!.min >= 0) {
      const words = { lhs: wordOf(lhs, instr, out), rhs: wordOf(rhs, instr, out) };
      return fresh.answer({ kind: "binary", op: isRemainder ? "i32.rem_s" : "i32.div_s", ...words }, I32, instr, out);
    }
    return isRemainder
      ? fresh.answer({ kind: "unary", op: "i32.wrap_i64", rand: division.result! }, I32, instr, out)
      : undefined;
  };

  const blocks = rewriteBlocks(fn, (instr, out) => {
    if (instr.kind === "if") {
      const taken = ranges.constantOf(instr.cond);
      const value = { kind: "i32" as const, value: taken! };
      out.push(
        taken === undefined ? instr : { ...instr, cond: fresh.answer({ kind: "const", value }, I32, instr, out) },
      );
      return;
    }
    const rand = instr.kind === "unary" || instr.kind === "binary" ? dividedBy(instr, out) : undefined;
    const { result, resultType, site } = instr;
    out.push(rand === undefined ? instr : { kind: "unary", op: "f64.convert_i32_s", rand, result, resultType, site });
  });
  return blocks === fn.blocks ? fn : { ...fn, blocks, valueCount: fresh.count };
}
