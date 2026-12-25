// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The operations on numbers that the words of their operands decide, by what the operands can be (#8891). */
import { numberComparisonOf, numberComparisonOperator } from "../../shared/contracts/number-comparisons.js";
import type { IrBinop, IrInstr, IrInstrBinary, IrInstrUnary, IrValueId } from "../core/nodes.js";
import {
  addRanges,
  int32Range,
  isWordRange,
  multiplyRanges,
  safeRange,
  subtractRanges,
  uint32Range,
  type IntegerRange,
} from "./integer-range.js";
import type { IntegerRanges } from "./value-ranges.js";

/** How integers are computed that f64 holds: on their words, as i64, and what the ranges of the operands say. */
interface Arithmetic {
  readonly word: IrBinop;
  readonly wide: IrBinop;
  readonly rangeOf: typeof addRanges;
}

export const ARITHMETIC: ReadonlyMap<IrBinop, Arithmetic> = new Map<IrBinop, Arithmetic>([
  ["f64.add", { word: "i32.add", wide: "i64.add", rangeOf: addRanges }],
  ["f64.sub", { word: "i32.sub", wide: "i64.sub", rangeOf: subtractRanges }],
  ["f64.mul", { word: "i32.mul", wide: "i64.mul", rangeOf: multiplyRanges }],
]);

export const isArithmetic = (instr: IrInstr): instr is IrInstrBinary =>
  instr.kind === "binary" && ARITHMETIC.has(instr.op);

export class WordOperations {
  private readonly wordRanges = new Map<IrValueId, IntegerRange | undefined>();

  constructor(private readonly ranges: IntegerRanges) {}

  /** f64 holds the number exactly: it is a safe integer, or -0, whose word is the one of 0. */
  isExact(value: IrValueId): boolean {
    return safeRange(this.wordRangeOf(value)) !== undefined;
  }

  /** The range of `value` where -0 counts as 0. The product of a negative number and 0 has no other one. */
  private wordRangeOf(value: IrValueId): IntegerRange | undefined {
    if (!this.wordRanges.has(value))
      this.wordRanges.set(value, this.ranges.rangeOf(value) ?? this.arithmeticRangeOf(value));
    return this.wordRanges.get(value);
  }

  private arithmeticRangeOf(value: IrValueId): IntegerRange | undefined {
    const def = this.ranges.defs.get(value);
    if (def?.kind !== "binary") return undefined;
    const rangeOfTwo = ARITHMETIC.get(def.op)?.rangeOf;
    const left = rangeOfTwo && this.wordRangeOf(def.lhs);
    const right = left && this.wordRangeOf(def.rhs);
    return right && rangeOfTwo!(left!, right);
  }

  /** The number is an int32, or it is a uint32: its word says which one. */
  isInWord(value: IrValueId): boolean {
    return isWordRange(this.ranges.rangeOf(value));
  }

  /**
   * The positive int32 by which an int32 is divided. The number keeps the fraction; where a user takes the word,
   * i32.div_s computes it. f64 rounds the quotient of two int32 to the nearest of numbers far closer together than
   * 1 / divisor, so it never reaches the next integer, and both drop the fraction towards zero.
   */
  divisorOf(number: IrValueId): IrValueId | undefined {
    const def = this.ranges.defs.get(number);
    if (def?.kind !== "binary" || def.op !== "f64.div" || !int32Range(this.ranges.rangeOf(def.lhs))) return undefined;
    const divisor = int32Range(this.ranges.rangeOf(def.rhs));
    return divisor && divisor.min > 0 ? def.rhs : undefined;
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

  readonly isTruthTest = (instr: IrInstr): boolean => instr.kind === "binary" && this.testedNumber(instr) !== undefined;
}

export const isMagnitude = (instr: IrInstr): instr is IrInstrUnary => instr.kind === "unary" && instr.op === "f64.abs";
