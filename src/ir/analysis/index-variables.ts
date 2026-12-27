// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * What an f64 that is the key of an element is used for (#9313).
 *
 * An access asks whether its key is an index: `f64(i32(key)) == key && i32(key) < length`. A key that fails the first
 * test may have any i32, because nothing looks at it. And a variable that each pass of a loop moves by a constant can
 * keep its index beside it, so the conversion happens where the loop starts and not at each access.
 */
import type { IrFunction, IrValueId } from "../core/nodes.js";
import { comparisonOf, Held, Kind, NOTHING, Op } from "../packed/codes.js";
import type { Definitions } from "../packed/definitions.js";
import { Part } from "../packed/fixed-parts.js";
import { NONE, type PackedFunction } from "../packed/packed-function.js";
import { readingOf } from "../packed/reading.js";
import { usersIn, type Users } from "../packed/users.js";
import { decidedComparisons } from "./slot-tests.js";

/** The conversion of `f64(i32(key)) == key`, the test that `key` is an int32, if that is what `test` tells. */
export function testedConversion(test: IrValueId, defs: Definitions): IrValueId | undefined {
  if (defs.operatorOf(test) !== Op["f64.eq"]) return undefined;
  const conversion = defs.operandUnder(Op["f64.convert_i32_s"], defs.operandOf(test, 0));
  if (conversion === undefined) return undefined;
  const key = defs.operandUnder(Op["i32.trunc_sat_f64_s"], conversion);
  return key === defs.operandOf(test, 1) ? conversion : undefined;
}

/** 1 for each conversion whose i32 only counts where the test holds that the key is that i32. */
export function indexConversionsOf(fn: IrFunction, defs: Definitions): Uint8Array {
  const packed = readingOf(fn);
  const isIndex = new Uint8Array(defs.range);
  for (const test of defs.order as Iterable<IrValueId>) {
    const conversion = testedConversion(test, defs);
    if (conversion !== undefined) isIndex[conversion] = 1;
  }
  packed.forEachTerminatorUse((value) => (isIndex[value] = 0));
  if (!isIndex.includes(1)) return isIndex;
  const search = new OtherUses(packed, defs, usersIn(fn), isIndex);
  for (let block = 0; block < packed.blockCount; block++) search.visit(packed.blockFirst[block]!);
  return isIndex;
}

/** Takes the mark in `isIndex` from each conversion that something else is done with. */
class OtherUses {
  /** How many tests that hold at the place that is visited say that a conversion is exact. */
  private readonly known: Uint16Array;
  private readonly isPassedOn: Uint8Array;

  constructor(
    private readonly packed: PackedFunction,
    private readonly defs: Definitions,
    private readonly uses: Users,
    private readonly isIndex: Uint8Array,
  ) {
    this.known = new Uint16Array(defs.range);
    this.isPassedOn = new Uint8Array(defs.range);
    packed.forEachTerminatorUse((value) => (this.isPassedOn[value] = 1));
  }

  visit(first: number): void {
    const { packed } = this;
    const added: IrValueId[] = [];
    for (let instr = first; instr !== NONE; instr = packed.next[instr]!) {
      this.unmarkOperands(instr);
      const isBranch = (packed.flagsOf(instr) & Part.isBranch) !== 0;
      const start = packed.buffers[instr]!;
      const end = start + packed.bufferCount[instr]!;
      for (let buffer = start; buffer < end; buffer++)
        if (isBranch && buffer === start) this.visitThen(packed.operandOf(instr, 0), packed.firsts[buffer]!);
        else this.visit(packed.firsts[buffer]!);
      // (#9479) Behind a test that the other way jumps away from.
      if (packed.kindOf(instr) === Kind["if.stmt"] && this.endsInJump(packed.firsts[start + 1]!))
        added.push(...this.addKnown(packed.operandOf(instr, 0)));
    }
    for (const conversion of added) this.known[conversion]!--;
  }

  private visitThen(condition: IrValueId, first: number): void {
    const added = this.addKnown(condition);
    this.visit(first);
    for (const conversion of added) this.known[conversion]!--;
  }

  /** Adds the conversions that are exact where `condition` holds, and answers them. */
  private addKnown(condition: IrValueId): readonly IrValueId[] {
    const { defs, known } = this;
    const exact = decidedComparisons(condition, true, defs).flatMap(
      ([comparison, holds]) => (holds ? testedConversion(comparison.result!, defs) : undefined) ?? [],
    );
    for (const conversion of exact) known[conversion]!++;
    return exact;
  }

  private endsInJump(first: number): boolean {
    const last = this.packed.lastOf(first);
    return last !== NONE && this.packed.kindOf(last) === Kind["br.label"];
  }

  private unmarkOperands(instr: number): void {
    const { packed, isIndex, known } = this;
    const start = packed.uses[instr]!;
    const end = start + packed.useCount[instr]!;
    for (let use = start; use < end; use++) {
      const value = packed.operands[use]! as IrValueId;
      if (isIndex[value] && !known[value] && !this.isPartOfTest(instr, value)) isIndex[value] = 0;
    }
  }

  /** `user` is the test, or a comparison that counts only together with it. Neither does more than answer. */
  private isPartOfTest(user: number, conversion: IrValueId): boolean {
    const { packed } = this;
    const isAnswer = packed.kindOf(user) === Kind.unary || comparisonOf(packed.operatorOf(user)) !== undefined;
    const result = packed.result[user]!;
    if (!isAnswer || this.isPassedOn[result]) return false;
    return this.uses.users.of(result).every((own) => this.isJoinedWithTest(own, conversion));
  }

  private isJoinedWithTest(user: number, conversion: IrValueId): boolean {
    const { packed, defs } = this;
    if (testedConversion(packed.result[user]! as IrValueId, defs) === conversion) return true;
    if (packed.operatorOf(user) !== Op["i32.and"]) return false;
    return (
      testedConversion(packed.operandOf(user, 0), defs) === conversion ||
      testedConversion(packed.operandOf(user, 1), defs) === conversion
    );
  }
}

/** `from + by`, which moves an index by `by` too. */
export interface IndexStep {
  readonly from: IrValueId;
  readonly by: number;
}

/**
 * The i64 is the number as long as f64 does not round, which starts at 2^53. With steps this small, no program runs long
 * enough to come there from an int32 and back.
 */
const MAX_STEP = 1 << 10;

/** The step that `value` is. */
export function indexStepOf(value: IrValueId, defs: Definitions): IndexStep | undefined {
  const operator = defs.operatorOf(value);
  const isSum = operator === Op["f64.add"];
  if (!isSum && operator !== Op["f64.sub"]) return undefined;
  const [lhs, rhs] = [defs.operandOf(value, 0), defs.operandOf(value, 1)];
  const right = stepOf(rhs, defs);
  if (right !== undefined) return { from: lhs, by: isSum ? right : -right };
  const left = isSum ? stepOf(lhs, defs) : undefined;
  return left === undefined ? undefined : { from: rhs, by: left };
}

function stepOf(value: IrValueId, defs: Definitions): number | undefined {
  const by = defs.constantIn(value) === Held.f64 ? defs.constantOf(value) : NaN;
  return Number.isInteger(by) && Math.abs(by) <= MAX_STEP ? by : undefined;
}

/** The variable that `value` is some steps away from, or `NOTHING`. */
function variableOf(value: IrValueId, defs: Definitions): number {
  let from = value;
  for (let step = indexStepOf(from, defs); step; step = indexStepOf(from, defs)) from = step.from;
  return defs.slotOf(from);
}

/** The f64 variables that a key is computed from by steps, and that a loop moves by steps, in the order of the moves. */
export function indexVariablesOf(fn: IrFunction, defs: Definitions, conversions: Uint8Array): readonly number[] {
  const packed = readingOf(fn);
  const { isPlainSlot } = usersIn(fn);
  if (packed.has(Part.hidesSlots)) return [];
  const isKey = new Uint8Array(isPlainSlot.length);
  for (const value of defs.order as Iterable<IrValueId>) {
    const slot = conversions[value] ? variableOf(defs.operandOf(value, 0), defs) : NOTHING;
    if (slot !== NOTHING) isKey[slot] = isPlainSlot[slot]!;
  }
  const variables: number[] = [];
  const visit = (first: number, inLoop: boolean): void => {
    for (let instr = first; instr !== NONE; instr = packed.next[instr]!) {
      const kind = packed.kindOf(instr);
      if (inLoop && kind === Kind["slot.write"]) {
        const slot = packed.slotOf(instr);
        if (isKey[slot] && variableOf(packed.operandOf(instr, 0), defs) === slot) {
          variables.push(slot);
          isKey[slot] = 0;
        }
      }
      const runsAgain = inLoop || kind === Kind["while.loop"] || kind === Kind["for.loop"];
      packed.forEachBuffer(instr, (nested) => visit(nested, runsAgain));
    }
  };
  for (let block = 0; block < packed.blockCount; block++) visit(packed.blockFirst[block]!, false);
  return variables;
}
