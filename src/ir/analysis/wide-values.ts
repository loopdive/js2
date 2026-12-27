// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Which numbers of a function are computed as an i64 (#8964): an integer past int32 that f64 holds exactly, such as the
 * index `x * 15 + i` of two int32, an integer or NaN, such as an element of a typed array that may be missing, and what
 * `index-numbers.ts` finds.
 *
 * NaN is an i64 far below every safe integer. Adding to it leaves it there, and most comparisons answer for it what they
 * answer for NaN. A number that some user takes as an f64 stays one, unless a loop counts it and that user is outside of
 * every loop (#9163).
 */
import { numberComparisonOf, type NumberRelation } from "../../shared/contracts/number-comparisons.js";
import {
  directUses,
  forEachNestedBuffer,
  type IrFunction,
  type IrInstr,
  type IrInstrBinary,
  type IrInstrUnary,
  type IrValueId,
} from "../core/nodes.js";
import { isLoop } from "../core/node-questions.js";
import { asVal } from "../core/types.js";
import { usesOf, type FunctionUses } from "./function-uses.js";
import { functionContents } from "./function-contents.js";
import { indexConversionsOf } from "./index-conversions.js";
import { IndexNumbers } from "./index-numbers.js";
import { int32Range, integersOf, safeRange, type NumberRange } from "./integer-range.js";
import { leastFixpointOfQuestions } from "./least-fixpoint.js";
import { isWordOperator } from "../core/number-operators.js";
import type { IntegerRanges } from "./value-ranges.js";
import { ARITHMETIC } from "./word-operations.js";

const ROUNDINGS: ReadonlySet<string> = new Set(["f64.trunc", "f64.floor", "f64.ceil"]);

/** The operator answers an integer as it is, and NaN too. */
const isRounding = ({ op }: IrInstrUnary): boolean => ROUNDINGS.has(op);

/**
 * How far one sum may move NaN. It starts 2^62 below zero and is found below the safe integers, so it takes millions
 * of sums to move it out of there, and the ones of a loop are kept from adding up.
 */
const MAX_NAN_STEP = 2 ** 40;

/** Whether `fn` has something that `staysNumber` could let through as an i64. In most functions no f64 is computed. */
export function mayHoldWideValues(fn: IrFunction): boolean {
  const contents = functionContents(fn);
  const isF64 = ({ resultType }: IrInstr): boolean => resultType !== null && asVal(resultType)?.kind === "f64";
  return (
    fn.slots?.some(({ type }) => type.kind === "f64") ||
    contents.ofKind("binary").some(({ op }) => ARITHMETIC.has(op)) ||
    contents.ofKind("unary").some((instr) => isRounding(instr) || instr.op === "i64.trunc_f64_s") ||
    contents.ofKind("if").some(isF64) ||
    contents.ofKind("select").some(isF64)
  );
}

export class WideValues {
  private readonly uses: FunctionUses;
  private readonly indexes: ReadonlySet<IrInstrUnary>;
  private readonly indexNumbers: IndexNumbers;
  private readonly loops: LoopAccesses;

  constructor(
    fn: IrFunction,
    private readonly ranges: IntegerRanges,
  ) {
    this.uses = usesOf(fn);
    this.indexes = indexConversionsOf(fn, ranges.defs);
    this.indexNumbers = new IndexNumbers(ranges, this.uses, this.indexes);
    this.loops = loopAccessesOf(fn);
  }

  canBeNaN(number: IrValueId): boolean {
    return this.ranges.numbersOf(number)?.orNaN === true;
  }

  /** The number is computed as an i64. */
  isWide(number: IrValueId): boolean {
    return !this.isEitherWay(number) && !this.staysNumber(number);
  }

  /** `conversion` answers the i64 of a number that has one. It traps for NaN, so it only runs where that is ruled out. */
  isWideConversion({ op, rand }: IrInstrUnary): boolean {
    return op === "i64.trunc_f64_s" && !this.staysNumber(rand);
  }

  isWideSlot(slot: number): boolean {
    return !this.staysNumberSlot(slot);
  }

  /** The relation that `instr` asks of two i64. */
  wideRelationOf({ op, lhs, rhs }: IrInstrBinary): NumberRelation | undefined {
    const comparison = numberComparisonOf(op);
    if (comparison?.operands !== "f64" || !(this.isWide(lhs) || this.isWide(rhs))) return undefined;
    return this.staysNumber(lhs) || this.staysNumber(rhs) ? undefined : comparison.relation;
  }

  /** The conversion to an i32 only makes an index: what it answers for a number that is none does not count. */
  isIndex(conversion: IrInstrUnary): boolean {
    return this.indexes.has(conversion);
  }

  /** All that counts of the answer are the low 32 bits of the number, or 0 for NaN. */
  takesLowBits(conversion: IrInstrUnary): boolean {
    const range = this.ranges.numbersOf(conversion.rand);
    const isInt32 = range !== undefined && int32Range(integersOf(range)) !== undefined;
    return (isInt32 && conversion.op === "i32.trunc_sat_f64_s") || this.isIndex(conversion);
  }

  /**
   * A constant, a parameter that a loop reads, or a number that was widened from an i32: it is there as an f64 and as an
   * i64. A parameter is converted once, which only the passes of a loop make up for.
   */
  private isEitherWay(number: IrValueId): boolean {
    const def = this.ranges.defs.get(number);
    if (!def) return this.loops.operands.has(number) && !this.canBeNaN(number);
    if (def.kind === "const") return true;
    if (def.kind === "unary") return def.op === "f64.convert_i32_s";
    return def.kind === "binary" && isWordOperator(def.op);
  }

  // As in `WordValues`, the questions look for a reason against the i64.
  private readonly solved = leastFixpointOfQuestions();

  private readonly staysNumber = this.solved((number: IrValueId): boolean => {
    const def = this.ranges.defs.get(number);
    if (def && (!def.resultType || asVal(def.resultType)?.kind !== "f64")) return true;
    if (!isExact(this.ranges.numbersOf(number)) && !this.indexNumbers.has(number)) return true;
    if (this.isEitherWay(number)) return false;
    if (!def || (!this.isReadOutsideLoops(number) && this.isReadAsNumber(number))) return true;
    // A kind that is let through here belongs into `mayHoldWideValues` too.
    switch (def.kind) {
      case "slot.read":
        return this.staysNumberSlot(def.slotIndex);
      case "if":
        return this.staysNumber(def.thenValue) || this.staysNumber(def.elseValue);
      case "select":
        return this.staysNumber(def.whenTrue) || this.staysNumber(def.whenFalse);
      case "unary":
        return !isRounding(def) || this.staysNumber(def.rand);
      case "binary":
        if (!ARITHMETIC.has(def.op) || (this.canBeNaN(number) && this.losesNaN(def))) return true;
        return this.staysNumber(def.lhs) || this.staysNumber(def.rhs);
      default:
        return true;
    }
  });

  /** Where a loop moves the variable on, one conversion outside of it costs less than an f64 in each pass. */
  private isReadOutsideLoops(number: IrValueId): boolean {
    const def = this.ranges.defs.get(number);
    return def?.kind === "slot.read" && !this.loops.accesses.has(def) && this.loops.writtenSlots.has(def.slotIndex);
  }

  private readonly isReadAsNumber = this.solved(
    (number: IrValueId): boolean =>
      this.uses.passedOn.has(number) || (this.uses.users.get(number) ?? []).some((user) => this.takesNumber(user)),
  );

  private readonly staysNumberSlot = this.solved((slot: number): boolean => {
    const { reads, writes } = this.uses.slots.get(slot)!;
    if (!writes) return true;
    // A read behind a `switch` or a `try` has no range, so it stays an f64 whoever takes it.
    return reads.some(this.staysNumber) || writes.some(this.staysNumber);
  });

  /** Whether NaN, once in the variables of a loop, may be moved again by every pass. */
  private readonly restsOnVariable = this.solved((number: IrValueId): boolean => {
    if (!this.canBeNaN(number)) return false;
    const def = this.ranges.defs.get(number);
    if (def?.kind === "if") return this.restsOnVariable(def.thenValue) || this.restsOnVariable(def.elseValue);
    if (def?.kind === "binary") return this.restsOnVariable(def.lhs) || this.restsOnVariable(def.rhs);
    return def?.kind !== "const";
  });

  /** One operand moves the NaN of the other, by little. Two of them would add up, and `-NaN` is above every number. */
  private losesNaN({ op, lhs, rhs }: IrInstrBinary): boolean {
    const [moved, step] = op === "f64.add" && this.canBeNaN(rhs) ? [rhs, lhs] : [lhs, rhs];
    if (op === "f64.mul" || !this.canBeNaN(moved) || this.canBeNaN(step)) return true;
    const { min, max } = this.ranges.numbersOf(step)!;
    return min < -MAX_NAN_STEP || max > MAX_NAN_STEP;
  }

  private takesNumber(user: IrInstr): boolean {
    switch (user.kind) {
      case "slot.write":
        return this.movesNaNInLoop(user) || this.staysNumberSlot(user.slotIndex);
      case "if":
      case "select":
        return this.staysNumber(user.result!);
      case "unary":
        if (isRounding(user)) return this.staysNumber(user.result!);
        if (user.op === "i64.trunc_f64_s") return false;
        return !this.takesLowBits(user);
      case "binary":
        if (isWordOperator(user.op)) return false;
        if (ARITHMETIC.has(user.op)) return this.staysNumber(user.result!);
        return numberComparisonOf(user.op) === undefined || this.staysNumber(user.lhs) || this.staysNumber(user.rhs);
      case "call":
      case "early.return":
        return false;
      default:
        return true;
    }
  }

  private movesNaNInLoop(write: IrInstr & { kind: "slot.write" }): boolean {
    if (!this.loops.accesses.has(write) || this.ranges.defs.get(write.value)?.kind === "slot.read") return false;
    return this.restsOnVariable(write.value);
  }
}

const isExact = (range: NumberRange | undefined): boolean =>
  range !== undefined && (range.min > range.max || safeRange({ min: range.min, max: range.max }) !== undefined);

/** What the loops of a function do. */
interface LoopAccesses {
  /** The reads and writes of variables that a loop runs again. */
  readonly accesses: ReadonlySet<IrInstr>;
  /** What the instructions that a loop runs again take. */
  readonly operands: ReadonlySet<IrValueId>;
  readonly writtenSlots: ReadonlySet<number>;
}

function loopAccessesOf(fn: IrFunction): LoopAccesses {
  const accesses = new Set<IrInstr>();
  const operands = new Set<IrValueId>();
  const writtenSlots = new Set<number>();
  const visit = (buffer: readonly IrInstr[], inLoop: boolean): void => {
    for (const instr of buffer) {
      forEachNestedBuffer(instr, (nested) => visit(nested, inLoop || isLoop(instr)));
      if (!inLoop) continue;
      for (const use of directUses(instr)) operands.add(use);
      if (instr.kind === "slot.read" || instr.kind === "slot.write") accesses.add(instr);
      if (instr.kind === "slot.write") writtenSlots.add(instr.slotIndex);
    }
  };
  for (const { instrs } of fn.blocks) visit(instrs, false);
  return { accesses, operands, writtenSlots };
}
