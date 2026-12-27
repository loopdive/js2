// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Divides integers as integers (#9224). `a % b` comes with a test at run time whether both are integers, and
 * `Math.trunc(a / b)` divides as f64. Where the ranges answer the test and the result is an int32, it is computed as one,
 * so that `narrowIntegers` can go on with it. Any other branch between two values that the ranges decide goes too.
 */
import { int32Range } from "../analysis/integer-range.js";
import { roundedQuotientOf, signedRemainderOf } from "../analysis/integer-divisions.js";
import type { IntegerRanges } from "../analysis/value-ranges.js";
import type { IrInstr, IrInstrBinary, IrInstrUnary, IrValueId } from "../core/nodes.js";
import { Op } from "../packed/codes.js";
import type { BufferWriter } from "../packed/buffer-writer.js";
import { replaceInstruction, rewriteInstructions } from "../packed/edits.js";
import type { PackedFunction } from "../packed/packed-function.js";
import { type Computation, PackedNewValues } from "./new-values.js";

/** Answers whether anything changed. */
export function divideIntegers(packed: PackedFunction, ranges: IntegerRanges): boolean {
  const fresh = new PackedNewValues(packed);
  const { defs } = ranges;
  const isInt32 = (value: IrValueId): boolean => int32Range(ranges.rangeOf(value)) !== undefined;

  const answer = (computation: Computation, user: IrInstr, out: BufferWriter): IrValueId =>
    fresh.word(computation, user, out);

  const wordOf = (rand: IrValueId, user: IrInstr, out: BufferWriter): IrValueId =>
    answer({ kind: "unary", op: "i32.trunc_sat_f64_s", rand }, user, out);

  /** The i32 of an i64 operand: a constant, or converted from an f64. */
  const lowHalfOf = (rand: IrValueId, user: IrInstr, out: BufferWriter): IrValueId => {
    const number = defs.operandUnder(Op["i64.trunc_f64_s"], rand);
    return number === undefined
      ? answer({ kind: "unary", op: "i32.wrap_i64", rand }, user, out)
      : wordOf(number, user, out);
  };

  /** The i32 of what `instr` divides, if that and its operands are known to be integers in range. */
  const dividedBy = (instr: IrInstrUnary | IrInstrBinary, out: BufferWriter): IrValueId | undefined => {
    const isRemainder = instr.kind === "binary";
    const answered = instr.result!;
    const division = isRemainder ? signedRemainderOf(answered, defs) : roundedQuotientOf(answered, defs);
    if (division === undefined || !isInt32(answered)) return undefined;
    const [lhs, rhs] = [defs.operandOf(division, 0), defs.operandOf(division, 1)];
    // The integer division rounds towards zero.
    const roundsDown = instr.op === "f64.floor";
    if (isInt32(lhs) && isInt32(rhs) && (!roundsDown || ranges.rangeOf(lhs)!.min >= 0)) {
      const [op, toWord] = isRemainder ? (["i32.rem_s", lowHalfOf] as const) : (["i32.div_s", wordOf] as const);
      return answer({ kind: "binary", op, lhs: toWord(lhs, instr, out), rhs: toWord(rhs, instr, out) }, instr, out);
    }
    return isRemainder ? answer({ kind: "unary", op: "i32.wrap_i64", rand: division }, instr, out) : undefined;
  };

  let changed = false;
  rewriteInstructions(packed, (instr, out) => {
    const object = packed.sources[instr]!;
    if (object.kind === "if") {
      const taken = ranges.constantOf(object.cond);
      if (taken !== undefined) {
        const condition = fresh.constantWord(taken, object, out);
        packed.operands[packed.uses[instr]!] = condition;
        changed = true;
      }
    } else if (object.kind === "unary" || object.kind === "binary") {
      const rand = dividedBy(object, out);
      if (rand !== undefined) {
        const { result, resultType, site } = object;
        replaceInstruction(packed, instr, {
          kind: "unary",
          op: "f64.convert_i32_s",
          rand,
          result,
          resultType,
          site,
        });
        changed = true;
      }
    }
    out.add(instr);
  });
  return changed;
}
