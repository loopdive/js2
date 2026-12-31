// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Which numbers of a function are computed as an i64 (#8964): an integer past int32 that f64 holds exactly, such as the
 * index `x * 15 + i` of two int32, an integer or NaN, such as an element of a typed array that may be missing, and what
 * `index-numbers.ts` finds.
 *
 * NaN is an i64 far below every safe integer. Adding to it leaves it there, and most comparisons answer for it what they
 * answer for NaN. A number that some user takes as an f64 stays one, unless a loop counts it and that user is outside of
 * every loop (#9163), or the loop makes an index of it.
 */
import { observedBound } from "./observed-bound.js";
import type { NumberRelation } from "../../shared/contracts/number-comparisons.js";
import type { IrFunction, IrValueId } from "../core/nodes.js";
import { comparisonOf, Held, isWordOperation, Kind, Op } from "../packed/codes.js";
import type { Definitions } from "../packed/definitions.js";
import { Part } from "../packed/fixed-parts.js";
import { NONE, type PackedFunction } from "../packed/packed-function.js";
import { readingOf, usersIn } from "../packed/reading.js";
import type { Users } from "../packed/users.js";
import { indexConversionsOf } from "./index-conversions.js";
import { IndexNumbers } from "./index-numbers.js";
import { int32Range, integersOf, safeRange, type NumberRange } from "./integer-range.js";
import { NumberedQuestions } from "./numbered-questions.js";
import type { IntegerRanges } from "./value-ranges.js";
import { ARITHMETIC, isArithmetic } from "./word-operations.js";

/** The usual relation on two integers, or a strict upper test against a rounded parameter. */
export type WideRelation = NumberRelation | "belowCeiling";

/** These operators answer an integer as it is, and NaN too. */
export const ROUNDINGS: ReadonlySet<number> = new Set([Op["f64.trunc"], Op["f64.floor"], Op["f64.ceil"]]);

/**
 * How far one sum may move NaN. It starts 2^62 below zero and is found below the safe integers, so it takes millions
 * of sums to move it out of there, and the ones of a loop are kept from adding up.
 */
const MAX_NAN_STEP = 2 ** 40;

/** Whether `fn` has something that `WideValues` could let through as an i64. In most functions no f64 is computed. */
export function mayHoldWideValues(fn: IrFunction): boolean {
  if (fn.slots?.some(({ type }) => type.kind === "f64")) return true;
  const packed = readingOf(fn);
  return packed.someRow((instr) => mayAnswerWide(packed, instr)) && !onlyReturnedArithmetic(fn);
}

/**
 * A returned sum, difference or product stays an f64. So do the arithmetic operands of such a result.
 * Follow those uses backwards. A call may supply one of the numbers, but its arguments need a separate
 * proof: the call itself does not demand an f64 in `takesNumber`.
 */
function onlyReturnedArithmetic(fn: IrFunction): boolean {
  if (fn.blocks.length !== 1) return false;
  const { instrs, terminator } = fn.blocks[0]!;
  if (terminator.kind !== "return" || !terminator.values.length) return false;
  const numbers = new Set(terminator.values);
  for (let i = instrs.length - 1; i >= 0; i--) {
    const instr = instrs[i]!;
    if (instr.kind === "const" || instr.kind === "call") continue;
    if (!isArithmetic(instr) || instr.result === null || !numbers.has(instr.result)) return false;
    numbers.add(instr.lhs);
    numbers.add(instr.rhs);
  }
  return true;
}

/** Whether `hasToBeNumber` could let the answer of `instr` through, or whether it takes the i64 of a number. */
function mayAnswerWide(packed: PackedFunction, instr: number): boolean {
  const kind = packed.kindOf(instr);
  if (kind === Kind.if || kind === Kind.select) return packed.heldIn(instr) === Held.f64;
  const operator = packed.operationOf(instr);
  return ARITHMETIC.has(operator) || ROUNDINGS.has(operator) || operator === Op["i64.trunc_f64_s"];
}

/**
 * All of it is found before the function changes. As in `WordValues`, the questions look for a reason against the i64.
 * There are three for each value and one for each slot:
 *
 * - whether some user takes the f64,
 * - whether the number stays an f64,
 * - whether NaN, once in the variables of a loop, may be moved again by every pass,
 * - whether the slot stays an f64.
 */
export class WideValues extends NumberedQuestions {
  private readonly packed: PackedFunction;
  private readonly defs: Definitions;
  private readonly uses: Users;
  private readonly isIndexConversion: Uint8Array;
  private readonly indexNumbers: IndexNumbers;
  private readonly loops: LoopAccesses;
  /** 1 for a variable that a loop reads to make an index of it, or of a step from it. */
  private readonly isIndexSlot: Uint8Array;

  constructor(
    fn: IrFunction,
    private readonly ranges: IntegerRanges,
  ) {
    const { defs } = ranges;
    super(3 * defs.range + (fn.slots?.length ?? 0));
    this.packed = readingOf(fn);
    this.defs = defs;
    this.uses = usersIn(fn);
    this.isIndexConversion = indexConversionsOf(fn, defs);
    this.indexNumbers = new IndexNumbers(this.packed, ranges, this.uses, this.isIndexConversion);
    this.loops = new LoopAccesses(this.packed, defs.range);
    this.isIndexSlot = Uint8Array.from(this.uses.isPlainSlot, (_, slot) =>
      this.uses.reads.of(slot).some((read) => this.loops.isRead[read] === 1 && this.makesIndex(read as IrValueId, true))
        ? 1
        : 0,
    );
    for (let value = 0 as IrValueId; value < defs.range; value++) if (defs.isF64(value)) this.ask(defs.range + value);
    for (let slot = 0; slot < this.uses.isPlainSlot.length; slot++) this.ask(3 * defs.range + slot);
    this.settle();
  }

  canBeNaN(number: IrValueId): boolean {
    return this.ranges.numbersOf(number)?.orNaN === true;
  }

  /** The number is computed as an i64. */
  isWide(number: IrValueId): boolean {
    return this.defs.isF64(number) && !this.isEitherWay(number) && !this.staysNumber(number);
  }

  /** `value` is the i64 of a number that has one. Its conversion traps for NaN, so it only runs where that is ruled out. */
  isWideConversion(value: IrValueId): boolean {
    const number = this.defs.operandUnder(Op["i64.trunc_f64_s"], value);
    return number !== undefined && !this.staysNumber(number);
  }

  isWideSlot(slot: number): boolean {
    return !this.staysNumberSlot(slot);
  }

  /** For a nonnegative integer i, i < limit is i < ceil(limit). Saturating NaN to zero also rejects every i. */
  private isCounterTest(result: IrValueId): boolean {
    const { defs, loops } = this;
    if (defs.operationOf(result) !== Op["f64.lt"]) return false;
    const counter = defs.operandOf(result, 0);
    if (!loops.isRead[counter] || !loops.isWrittenSlot[defs.slotOf(counter)]) return false;
    const bound = defs.operandOf(result, 1);
    if (defs.kindOf(bound) !== NONE || !this.packed.fn.params.some((p) => p.value === bound)) return false;
    const range = this.ranges.rangeOf(counter);
    if (!range || range.min < 0) return false;
    // A shared limit can already guard a narrow copy. Only pay for a second representation
    // in that case if widening also replaces a direct index conversion.
    const dedicated = !this.uses.isPassedOn[bound] && this.uses.users.of(bound).length === 1;
    return dedicated || this.isIndexSlot[defs.slotOf(counter)] === 1;
  }

  /**
   * A loop's counter that makes an index, or a step from it. To convert the i64 for those who take a number costs less
   * than an f64 beside the index (`convert-indexes.ts`), which each pass has to move on and to test.
   */
  private countsIndex(number: IrValueId): boolean {
    const { defs, loops } = this;
    const counter = this.isStep(number) ? defs.operandOf(number, 0) : number;
    const slot = defs.slotOf(counter);
    return (
      slot !== NONE && loops.isRead[counter] === 1 && loops.isWrittenSlot[slot] === 1 && this.isIndexSlot[slot] === 1
    );
  }

  /** `i + 1`, `i - 1` and `i * 2`, with a constant on the right. */
  private isStep(number: IrValueId): boolean {
    const { defs } = this;
    return ARITHMETIC.has(defs.operationOf(number)) && defs.kindOf(defs.operandOf(number, 1)) === Kind.const;
  }

  /** A loop makes an index of `number`, or of a step from it. */
  private makesIndex(number: IrValueId, orStep: boolean): boolean {
    return this.uses.users.of(number).some((user) => {
      if (!this.loops.isRun[user]) return false;
      const result = this.packed.result[user]! as IrValueId;
      return this.isIndex(result) || (orStep && this.isStep(result) && this.makesIndex(result, false));
    });
  }

  /** The relation of two i64, or a counter below a parameter rounded up on entry. */
  wideRelationOf(value: IrValueId): WideRelation | undefined {
    const comparison = comparisonOf(this.defs.operationOf(value));
    if (comparison?.operands !== "f64") return undefined;
    const [lhs, rhs] = [this.defs.operandOf(value, 0), this.defs.operandOf(value, 1)];
    if (!this.isWide(lhs) && !this.isWide(rhs)) return undefined;
    if (!this.staysNumber(lhs) && !this.staysNumber(rhs)) return comparison.relation;
    return this.isWide(lhs) && this.isCounterTest(value) ? "belowCeiling" : undefined;
  }

  /** The conversion of a number to the i32 `value` only makes an index: what it is for a number that is none does not count. */
  isIndex(value: IrValueId): boolean {
    return this.isIndexConversion[value] === 1;
  }

  /** All that counts of `value`, which is converted from a number, are the low 32 bits of the number, or 0 for NaN. */
  takesLowBits(value: IrValueId): boolean {
    if (this.isIndex(value)) return true;
    const number = this.defs.operandUnder(Op["i32.trunc_sat_f64_s"], value);
    const range = number === undefined ? undefined : this.ranges.numbersOf(number);
    return range !== undefined && int32Range(integersOf(range)) !== undefined;
  }

  /**
   * A constant, a parameter that a loop reads, or a number that was widened from an i32: it is there as an f64 and as an
   * i64. A parameter is converted once, which only the passes of a loop make up for.
   */
  private isEitherWay(number: IrValueId): boolean {
    switch (this.defs.kindOf(number)) {
      case NONE:
        return this.loops.isOperand[number] === 1 && !this.canBeNaN(number);
      case Kind.const:
        return true;
      case Kind.unary:
        return this.defs.operationOf(number) === Op["f64.convert_i32_s"];
      case Kind.binary:
        return isWordOperation(this.defs.operationOf(number));
      default:
        return false;
    }
  }

  protected answer(question: number): boolean {
    const { range } = this.defs;
    const value = (question % range) as IrValueId;
    if (question < range) return this.hasNumberUser(value);
    if (question < 2 * range) return this.hasToBeNumber(value);
    return question < 3 * range ? this.canRestOnVariable(value) : this.hasToBeNumberSlot(question - 3 * range);
  }

  private isReadAsNumber(number: IrValueId): boolean {
    return this.isYes(number);
  }

  private staysNumber(number: IrValueId): boolean {
    return this.isYes(this.defs.range + number);
  }

  private restsOnVariable(number: IrValueId): boolean {
    return this.isYes(2 * this.defs.range + number);
  }

  private staysNumberSlot(slot: number): boolean {
    return this.isYes(3 * this.defs.range + slot);
  }

  private hasNumberUser(number: IrValueId): boolean {
    if (this.uses.isPassedOn[number] === 1) return true;
    return !this.countsIndex(number) && this.uses.users.of(number).some(this.takesNumber, this);
  }

  private hasToBeNumber(number: IrValueId): boolean {
    const { defs } = this;
    if (!defs.isF64(number)) return true;
    if (!isExact(this.ranges.numbersOf(number)) && !this.indexNumbers.has(number)) return true;
    if (this.isEitherWay(number)) return false;
    const kind = defs.kindOf(number);
    if (kind === NONE || (!this.isReadOutsideLoops(number) && this.isReadAsNumber(number))) return true;
    // What is let through here belongs into `mayAnswerWide` too.
    switch (kind) {
      case Kind["slot.read"]:
        return this.staysNumberSlot(defs.slotOf(number));
      case Kind.if:
      case Kind.select:
        return this.staysNumber(defs.operandOf(number, 1)) || this.staysNumber(defs.operandOf(number, 2));
      case Kind.unary:
        return !ROUNDINGS.has(defs.operationOf(number)) || this.staysNumber(defs.operandOf(number, 0));
      case Kind.binary:
        if (!ARITHMETIC.has(defs.operationOf(number)) || (this.canBeNaN(number) && this.losesNaN(number))) return true;
        return this.staysNumber(defs.operandOf(number, 0)) || this.staysNumber(defs.operandOf(number, 1));
      default:
        return true;
    }
  }

  /** Where a loop moves the variable on, one conversion outside of it costs less than an f64 in each pass. */
  private isReadOutsideLoops(number: IrValueId): boolean {
    const slot = this.defs.slotOf(number);
    return slot !== NONE && !this.loops.isRead[number] && this.loops.isWrittenSlot[slot] === 1;
  }

  private hasToBeNumberSlot(slot: number): boolean {
    if (!this.uses.isPlainSlot[slot]) return true;
    // A read behind a `switch` or a `try` has no range, so it stays an f64 whoever takes it.
    for (const values of [this.uses.reads, this.uses.writes])
      if (values.of(slot).some((value) => this.staysNumber(value as IrValueId))) return true;
    return false;
  }

  private canRestOnVariable(number: IrValueId): boolean {
    if (!this.canBeNaN(number)) return false;
    const kind = this.defs.kindOf(number);
    if (kind !== Kind.if && kind !== Kind.binary) return kind !== Kind.const;
    const first = kind === Kind.if ? 1 : 0;
    return (
      this.restsOnVariable(this.defs.operandOf(number, first)) ||
      this.restsOnVariable(this.defs.operandOf(number, first + 1))
    );
  }

  /** One operand moves the NaN of the other, by little. Two of them would add up, and `-NaN` is above every number. */
  private losesNaN(number: IrValueId): boolean {
    const operator = this.defs.operationOf(number);
    const [lhs, rhs] = [this.defs.operandOf(number, 0), this.defs.operandOf(number, 1)];
    const [moved, step] = operator === Op["f64.add"] && this.canBeNaN(rhs) ? [rhs, lhs] : [lhs, rhs];
    if (operator === Op["f64.mul"] || !this.canBeNaN(moved) || this.canBeNaN(step)) return true;
    const { min, max } = this.ranges.numbersOf(step)!;
    return min < -MAX_NAN_STEP || max > MAX_NAN_STEP;
  }

  private takesNumber(user: number): boolean {
    const { packed } = this;
    const result = packed.result[user]! as IrValueId;
    switch (packed.kindOf(user)) {
      case Kind["slot.write"]:
        return this.movesNaNInLoop(user) || this.staysNumberSlot(packed.slotOf(user));
      case Kind.if:
      case Kind.select:
        return this.staysNumber(result);
      case Kind.unary:
        if (ROUNDINGS.has(packed.operationOf(user))) return this.staysNumber(result);
        return packed.operationOf(user) !== Op["i64.trunc_f64_s"] && !this.takesLowBits(result);
      case Kind.binary:
        return this.operatorTakesNumber(result);
      case Kind.call:
      case Kind["early.return"]:
        return false;
      default:
        return true;
    }
  }

  /** The operator that answers `result` takes the f64 of its operands. */
  private operatorTakesNumber(result: IrValueId): boolean {
    const operator = this.defs.operationOf(result);
    if (isWordOperation(operator) || this.isCounterTest(result)) return false;
    if (ARITHMETIC.has(operator)) return this.staysNumber(result);
    if (!comparisonOf(operator)) return true;
    return this.staysNumber(this.defs.operandOf(result, 0)) || this.staysNumber(this.defs.operandOf(result, 1));
  }

  private movesNaNInLoop(write: number): boolean {
    const value = this.packed.operandOf(write, 0);
    if (!this.loops.isRun[write] || this.defs.kindOf(value) === Kind["slot.read"]) return false;
    return this.restsOnVariable(value);
  }
}

const isExact = (range: NumberRange | undefined): boolean =>
  range !== undefined &&
  (range === observedBound?.range ||
    range.min > range.max ||
    safeRange({ min: range.min, max: range.max }) !== undefined);

/** What the loops of a function do. */
class LoopAccesses {
  /** 1 for an instruction that a loop runs again. */
  readonly isRun: Uint8Array;
  /** 1 for what such an instruction reads from a slot. */
  readonly isRead: Uint8Array;
  /** 1 for what such an instruction takes. */
  readonly isOperand: Uint8Array;
  readonly isWrittenSlot: Uint8Array;

  constructor(
    private readonly packed: PackedFunction,
    range: number,
  ) {
    this.isRun = new Uint8Array(packed.instrCount);
    this.isRead = new Uint8Array(range);
    this.isOperand = new Uint8Array(range);
    this.isWrittenSlot = new Uint8Array(packed.fn.slots?.length ?? 0);
    for (let block = 0; block < packed.blockCount; block++) this.visit(packed.blockFirst[block]!, false);
  }

  private visit(first: number, inLoop: boolean): void {
    const { packed } = this;
    for (let instr = first; instr !== NONE; instr = packed.next[instr]!) {
      if (inLoop) this.add(instr);
      const runsAgain = inLoop || (packed.flagsOf(instr) & Part.isLoop) !== 0;
      const start = packed.buffers[instr]!;
      const end = start + packed.bufferCount[instr]!;
      for (let buffer = start; buffer < end; buffer++) this.visit(packed.firsts[buffer]!, runsAgain);
    }
  }

  private add(instr: number): void {
    const { packed } = this;
    this.isRun[instr] = 1;
    const start = packed.uses[instr]!;
    const end = start + packed.useCount[instr]!;
    for (let use = start; use < end; use++) this.isOperand[packed.operands[use]!] = 1;
    const kind = packed.kindOf(instr);
    if (kind === Kind["slot.read"]) this.isRead[packed.result[instr]!] = 1;
    else if (kind === Kind["slot.write"]) this.isWrittenSlot[packed.slotOf(instr)] = 1;
  }
}
