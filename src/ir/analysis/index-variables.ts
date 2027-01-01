// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * What an f64 that is the key of an element is used for (#9313).
 *
 * An access asks whether its key is an index: `f64(i32(key)) == key && i32(key) < length`. A key that fails the first
 * test may have any i32, because nothing looks at it. And a variable that each pass of a loop moves by a constant can
 * keep its index beside it, so the conversion happens where the loop starts and not at each access.
 */
import type { IrFunction, IrValueId } from "../core/nodes.js";
import { comparisonOf, Held, Kind, Op } from "../packed/codes.js";
import type { Definitions } from "../packed/definitions.js";
import { Part } from "../packed/fixed-parts.js";
import { NONE, type PackedFunction } from "../packed/packed-function.js";
import { readingOf, usersIn } from "../packed/reading.js";
import { IndexUses } from "./index-uses.js";
import { decidedComparisons } from "./slot-tests.js";

/** The two f64s that `test` tells to be equal, by their value or (#10720) by their bits. */
export function comparedNumbers(test: IrValueId, defs: Definitions): readonly [IrValueId, IrValueId] | undefined {
  const sides = [defs.operandOf(test, 0), defs.operandOf(test, 1)] as const;
  if (defs.operationOf(test) === Op["f64.eq"]) return sides;
  if (defs.operationOf(test) !== Op["i64.eq"]) return undefined;
  const [left, right] = sides.map((side) => defs.operandUnder(Op["i64.reinterpret_f64"], side));
  return left === undefined || right === undefined ? undefined : [left, right];
}

/** The conversion of `f64(i32(key)) == key`, the test that `key` is an int32, if that is what `test` tells. */
export function testedConversion(test: IrValueId, defs: Definitions): IrValueId | undefined {
  const [back, key] = comparedNumbers(test, defs) ?? [];
  const conversion = back === undefined ? undefined : defs.operandUnder(Op["f64.convert_i32_s"], back);
  if (conversion === undefined) return undefined;
  return defs.operandUnder(Op["i32.trunc_sat_f64_s"], conversion) === key ? conversion : undefined;
}

/** 1 for each conversion whose i32 only counts where the test holds that the key is that i32. */
export const testedConversionsOf = (fn: IrFunction, defs: Definitions): Uint8Array =>
  new UsesWhereExact(fn, defs).among(
    [...(defs.order as Iterable<IrValueId>)].flatMap((test) => testedConversion(test, defs) ?? []),
  );

class UsesWhereExact extends IndexUses {
  /** The conversions that are exact where `condition` holds. */
  protected knownWhere(condition: IrValueId): readonly IrValueId[] {
    return decidedComparisons(condition, true, this.defs).flatMap(
      ([comparison, holds]) => (holds ? testedConversion(comparison.result!, this.defs) : undefined) ?? [],
    );
  }

  /**
   * `user` is the test, or a comparison that counts only together with it. Neither does more than answer. The test may
   * have the bits of the number that the conversion gives, so there are two steps to it.
   */
  protected isPartOfTest(user: number, conversion: IrValueId): boolean {
    const { packed } = this;
    const isUnary = packed.kindOf(user) === Kind.unary;
    const isAnswer = isUnary || comparisonOf(packed.operationOf(user)) !== undefined;
    const result = packed.result[user]! as IrValueId;
    const isTested = (own: number): boolean =>
      this.isJoinedWithTest(own, conversion) || (isUnary && this.isPartOfTest(own, conversion));
    return isAnswer && this.isOnlyUsedWhere(result, isTested);
  }

  private isJoinedWithTest(user: number, conversion: IrValueId): boolean {
    const { packed, defs } = this;
    if (testedConversion(packed.result[user]! as IrValueId, defs) === conversion) return true;
    if (packed.operationOf(user) !== Op["i32.and"]) return false;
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
  const operator = defs.operationOf(value);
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

/** The variable that `value` is some steps away from, or `NONE`. */
function variableOf(value: IrValueId, defs: Definitions): number {
  let from = value;
  for (let step = indexStepOf(from, defs); step; step = indexStepOf(from, defs)) from = step.from;
  return defs.slotOf(from);
}

/** Hands each instruction to `visit`, with the outermost loop around it, or `NONE`. */
function forEachWithLoop(packed: PackedFunction, visit: (instr: number, loop: number) => void): void {
  const walk = (first: number, outermost: number): void => {
    for (let instr = first; instr !== NONE; instr = packed.next[instr]!) {
      visit(instr, outermost);
      const loop = outermost === NONE && packed.flagsOf(instr) & Part.isLoop ? instr : outermost;
      packed.forEachBuffer(instr, (nested) => walk(nested, loop));
    }
  };
  for (let block = 0; block < packed.blockCount; block++) walk(packed.blockFirst[block]!, NONE);
}

export interface IndexLoops {
  /** The outermost loop around each instruction, or `NONE`. */
  readonly around: Int32Array;
  /** The variables that each outermost loop reads. */
  readonly read: ReadonlyMap<number, ReadonlySet<number>>;
}

export function indexLoopsOf(packed: PackedFunction, variables: ReadonlySet<number>): IndexLoops {
  const around = new Int32Array(packed.instrCount).fill(NONE);
  const read = new Map<number, Set<number>>();
  forEachWithLoop(packed, (instr, loop) => {
    around[instr] = loop;
    if (loop === NONE || packed.kindOf(instr) !== Kind["slot.read"]) return;
    const slot = packed.slotOf(instr);
    if (variables.has(slot)) read.set(loop, (read.get(loop) ?? new Set()).add(slot));
  });
  return { around, read };
}

/** The f64 variables that a key is computed from by steps, and that a loop moves by steps, in the order of the moves. */
export function indexVariablesOf(fn: IrFunction, defs: Definitions, conversions: Uint8Array): readonly number[] {
  const packed = readingOf(fn);
  const { isPlainSlot } = usersIn(fn);
  if (packed.has(Part.hidesSlots)) return [];
  const isKey = new Uint8Array(isPlainSlot.length);
  for (const value of defs.order as Iterable<IrValueId>) {
    const slot = conversions[value] ? variableOf(defs.operandOf(value, 0), defs) : NONE;
    if (slot !== NONE) isKey[slot] = isPlainSlot[slot]!;
  }
  const variables: number[] = [];
  forEachWithLoop(packed, (instr, loop) => {
    if (loop === NONE || packed.kindOf(instr) !== Kind["slot.write"]) return;
    const slot = packed.slotOf(instr);
    if (!isKey[slot] || variableOf(packed.operandOf(instr, 0), defs) !== slot) return;
    variables.push(slot);
    isKey[slot] = 0;
  });
  return variables;
}
