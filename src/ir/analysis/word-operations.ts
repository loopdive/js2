// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The operations on numbers that the words of their operands decide, by what the operands can be (#8891). */
import { numberComparisonOperator } from "../../shared/contracts/number-comparisons.js";
import type { IrBinop, IrInstr, IrInstrBinary, IrValueId } from "../core/nodes.js";
import { comparisonOf, Held, Op } from "../packed/codes.js";
import type { Definitions } from "../packed/definitions.js";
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

/** By the number of the operator. */
export const ARITHMETIC: ReadonlyMap<number, Arithmetic> = new Map<number, Arithmetic>([
  [Op["f64.add"], { word: "i32.add", wide: "i64.add", rangeOf: addRanges }],
  [Op["f64.sub"], { word: "i32.sub", wide: "i64.sub", rangeOf: subtractRanges }],
  [Op["f64.mul"], { word: "i32.mul", wide: "i64.mul", rangeOf: multiplyRanges }],
]);

export const isArithmetic = (instr: IrInstr): instr is IrInstrBinary =>
  instr.kind === "binary" && ARITHMETIC.has(Op[instr.op]);

export class WordOperations {
  private readonly wordRanges = new Map<IrValueId, IntegerRange | undefined>();
  private readonly defs: Definitions;

  constructor(private readonly ranges: IntegerRanges) {
    this.defs = ranges.defs;
  }

  /** f64 holds the number exactly: it is a safe integer, or -0, whose word is the one of 0. */
  isExact(value: IrValueId): boolean {
    return safeRange(this.wordRangeOf(value)) !== undefined;
  }

  /** The range of `value` where -0 counts as 0. The product of a negative number and 0 has no other one. */
  private wordRangeOf(value: IrValueId): IntegerRange | undefined {
    const range = this.ranges.rangeOf(value);
    if (range) return range;
    if (!this.wordRanges.has(value)) this.wordRanges.set(value, this.arithmeticRangeOf(value));
    return this.wordRanges.get(value);
  }

  private arithmeticRangeOf(value: IrValueId): IntegerRange | undefined {
    const rangeOfTwo = ARITHMETIC.get(this.defs.operationOf(value))?.rangeOf;
    const left = rangeOfTwo && this.wordRangeOf(this.defs.operandOf(value, 0));
    const right = left && this.wordRangeOf(this.defs.operandOf(value, 1));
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
    const { defs, ranges } = this;
    if (defs.operationOf(number) !== Op["f64.div"] || !int32Range(ranges.rangeOf(defs.operandOf(number, 0))))
      return undefined;
    const divisor = defs.operandOf(number, 1);
    const range = int32Range(ranges.rangeOf(divisor));
    return range && range.min > 0 ? divisor : undefined;
  }

  /** The operator that compares the words of two numbers as the one that answers `comparison` compares the numbers. */
  wordComparisonOf(comparison: IrValueId): IrBinop | undefined {
    const asked = comparisonOf(this.defs.operationOf(comparison));
    if (asked?.operands !== "f64") return undefined;
    const lhs = this.ranges.rangeOf(this.defs.operandOf(comparison, 0));
    const rhs = this.ranges.rangeOf(this.defs.operandOf(comparison, 1));
    if (int32Range(lhs) && int32Range(rhs)) return numberComparisonOperator(asked.relation, "int32");
    return uint32Range(lhs) && uint32Range(rhs) ? numberComparisonOperator(asked.relation, "uint32") : undefined;
  }

  isMagnitude(value: IrValueId): boolean {
    return this.defs.operationOf(value) === Op["f64.abs"];
  }

  /** `x` where `test` is `abs(x) > 0`, which is how the truth of a number is asked for (NaN is false). */
  testedNumber(test: IrValueId): IrValueId | undefined {
    const { defs } = this;
    if (defs.operationOf(test) !== Op["f64.gt"]) return undefined;
    const number = defs.operandUnder(Op["f64.abs"], defs.operandOf(test, 0));
    if (number === undefined) return;
    const bound = defs.operandOf(test, 1);
    // Either zero.
    const isZero = defs.constantIn(bound) === Held.f64 && defs.constantOf(bound) === 0;
    return isZero && this.isInWord(number) ? number : undefined;
  }

  isTruthTest(value: IrValueId): boolean {
    return this.testedNumber(value) !== undefined;
  }
}
