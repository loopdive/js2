// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The operations on numbers that the words of their operands decide, by what the operands can be (#8891). */
import { numberComparisonOf, numberComparisonOperator } from "../../shared/contracts/number-comparisons.js";
import type { IrBinop, IrInstr, IrInstrBinary, IrInstrUnary, IrValueId } from "../core/nodes.js";
import { I32_MAX } from "./counter-bounds.js";
import { int32Range, safeRange, uint32Range } from "./integer-range.js";
import type { IntegerRanges } from "./value-ranges.js";

export class WordOperations {
  constructor(private readonly ranges: IntegerRanges) {}

  /** f64 holds the number exactly: it is a safe integer. */
  isExact(value: IrValueId): boolean {
    return safeRange(this.ranges.rangeOf(value)) !== undefined;
  }

  /** The number is an int32, or it is a uint32: its word says which one. */
  isInWord(value: IrValueId): boolean {
    const range = this.ranges.rangeOf(value);
    return int32Range(range) !== undefined || uint32Range(range) !== undefined;
  }

  /**
   * The constant by which an int32 is divided. The number keeps the fraction; where a user takes the word, i32.div_s
   * computes it. f64 rounds the quotient of two int32 to the nearest of numbers far closer together than 1 / divisor, so
   * it never reaches the next integer, and both drop the fraction towards zero.
   */
  divisorOf(number: IrValueId): number | undefined {
    const def = this.ranges.defs.get(number);
    if (def?.kind !== "binary" || def.op !== "f64.div" || !int32Range(this.ranges.rangeOf(def.lhs))) return undefined;
    const divisor = this.ranges.constantOf(def.rhs);
    return divisor !== undefined && divisor >= 2 && divisor <= I32_MAX ? divisor : undefined;
  }

  /** The operator that compares the words of two numbers as `instr` compares the numbers. */
  wordComparisonOf({ op, lhs, rhs }: IrInstrBinary): IrBinop | undefined {
    const comparison = numberComparisonOf(op);
    if (comparison?.operands !== "f64") return undefined;
    const operands = [this.ranges.rangeOf(lhs), this.ranges.rangeOf(rhs)];
    if (operands.every(int32Range)) return numberComparisonOperator(comparison.relation, "int32");
    return operands.every(uint32Range) ? numberComparisonOperator(comparison.relation, "uint32") : undefined;
  }

  /** `x` of `abs(x) > 0`, which is how the truth of a number is asked for (NaN is false). */
  testedNumber({ op, lhs, rhs }: IrInstrBinary): IrValueId | undefined {
    const magnitude = this.ranges.defs.get(lhs);
    if (op !== "f64.gt" || !magnitude || !isMagnitude(magnitude)) return undefined;
    const bound = this.ranges.defs.get(rhs);
    // Either zero.
    const isZero = bound?.kind === "const" && bound.value.kind === "f64" && bound.value.value === 0;
    return isZero && this.isInWord(magnitude.rand) ? magnitude.rand : undefined;
  }
}

export const isMagnitude = (instr: IrInstr): instr is IrInstrUnary => instr.kind === "unary" && instr.op === "f64.abs";
