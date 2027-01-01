// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What the condition of a branch says about the slots that it compares (#8892). */
import { numberComparisonOf, type NumberRelation } from "../../shared/contracts/number-comparisons.js";
import type { IrInstrBinary, IrInstrIf, IrInstrSlotRead, IrValueId } from "../core/nodes.js";
import type { DefinitionOf } from "../packed/definitions.js";
import { mirroredRelation, negatedRelation } from "./counter-bounds.js";
import { truthTestOf } from "./truth-tests.js";

/** `slot ** power <relation> bound` holds, where neither is NaN. */
export interface SlotTest {
  /** The answer of the operator that compared them. */
  readonly comparison: IrValueId;
  /** A test held that no NaN passes. Otherwise the slot may be NaN: the opposite test failed, or the two are not equal. */
  readonly excludesNaN: boolean;
  readonly slot: number;
  /** What the comparison read. A square is two reads. */
  readonly reads: readonly IrValueId[];
  readonly power: 1 | 2;
  readonly relation: NumberRelation;
  readonly bound: IrValueId;
}

/** What is known on the way that is taken where `condition` holds, or where it does not. */
export function slotTestsOf(condition: IrValueId, holds: boolean, defs: DefinitionOf): readonly SlotTest[] {
  return decidedComparisons(condition, holds, defs).flatMap(([comparison, isTrue]) =>
    testsOfComparison(comparison, isTrue, defs),
  );
}

/** The binary operators whose answers are known where `condition` holds, or where it does not, with their answers. */
export function decidedComparisons(
  condition: IrValueId,
  holds: boolean,
  defs: DefinitionOf,
): readonly (readonly [IrInstrBinary, boolean])[] {
  return [...decidedConditions(condition, holds, defs)].flatMap(([value, isTrue]) => {
    const def = defs.get(value);
    if (def?.kind !== "binary") return [];
    // Two words that share a bit are both not zero. The other way round this holds for truth values alone.
    if (def.op === "i32.and" && isTrue)
      return [def.lhs, def.rhs].flatMap((part) => decidedComparisons(part, true, defs));
    return [[def, isTrue] as const];
  });
}

/**
 * The answers that make `condition` hold, or fail: the ones of what it asks in turn. Where each of them is the same again,
 * so is `condition`.
 */
export function decidedConditions(
  condition: IrValueId,
  holds: boolean,
  defs: DefinitionOf,
): ReadonlyMap<IrValueId, boolean> {
  const asked = new Map<IrValueId, boolean>();
  /** Whether each condition holds that decided this one. It grows while it is walked. */
  const decided = new Map([[condition, holds]]);
  for (const [value, isTrue] of decided) {
    const def = defs.get(value);
    const both = def?.kind === "if" ? bothAsked(def, isTrue, defs) : undefined;
    if (both) for (const part of both) decided.set(part, isTrue);
    else if (def?.kind === "unary" && def.op === "i32.eqz") decided.set(def.rand, !isTrue);
    else asked.set(value, isTrue);
  }
  return asked;
}

/** `a` and `b` of an `a && b` that holds, or of an `a || b` that fails. The first is `a ? b : a` or `a ? b : false`. */
function bothAsked(
  { cond, thenValue, elseValue }: IrInstrIf,
  isTrue: boolean,
  defs: DefinitionOf,
): readonly IrValueId[] | undefined {
  const [skipped, last] = isTrue ? [elseValue, thenValue] : [thenValue, elseValue];
  const other = defs.get(skipped);
  const isOther = other?.kind === "const" && "value" in other.value && Boolean(other.value.value) !== isTrue;
  return skipped === cond || isOther ? [cond, last] : undefined;
}

/** The relation that the operator `op` asks for, of a slot that is read with its sign. */
export function testedRelationOf(op: string): NumberRelation | undefined {
  const comparison = numberComparisonOf(op);
  return comparison?.operands === "uint32" ? undefined : comparison?.relation;
}

function testsOfComparison(instr: IrInstrBinary, holds: boolean, defs: DefinitionOf): readonly SlotTest[] {
  const { op, lhs, rhs, result } = instr;
  const truth = truthTestOf(instr, defs);
  if (truth) {
    const tested = slotPowerOf(truth.number, defs);
    // NaN is as false as zero.
    const relation = holds ? "ne" : "eq";
    return tested ? [{ ...tested, comparison: result!, relation, bound: truth.zero, excludesNaN: holds }] : [];
  }
  if (op === "i32.lt_u" && holds) return testsBelowLength(instr, defs);
  const asked = testedRelationOf(op);
  if (!asked) return [];
  const relation = holds ? asked : negatedRelation(asked);
  const comparison = result!;
  // `!(a < b)` holds for NaN and so does `a != b`, but not `!(a != b)`.
  const excludesNaN = relation === "eq" || (holds && relation !== "ne");
  return [
    { ...slotPowerOf(lhs, defs), comparison, relation, bound: rhs, excludesNaN },
    { ...slotPowerOf(rhs, defs), comparison, relation: mirroredRelation(relation), bound: lhs, excludesNaN },
  ].filter((test): test is SlotTest => "slot" in test);
}

/** (#10028) How many elements a vector or a text has, an i32 below 2^31. The length of a text comes as a number. */
export function isLength(value: IrValueId, defs: DefinitionOf): boolean {
  const def = defs.get(value);
  return (
    def?.kind === "vec.len" ||
    (def?.kind === "unary" && def.op === "i32.trunc_sat_f64_s" && defs.get(def.rand)?.kind === "string.len")
  );
}

/**
 * (#9479) An index below a length: the i32 is the number without its fraction, and that is below the length too. The i32 of
 * NaN is 0, which can be below it as well.
 */
function testsBelowLength({ lhs: index, rhs: length, result }: IrInstrBinary, defs: DefinitionOf): readonly SlotTest[] {
  const conversion = defs.get(index);
  if (conversion?.kind !== "unary" || conversion.op !== "i32.trunc_sat_f64_s") return [];
  const read = defs.get(conversion.rand);
  if (read?.kind !== "slot.read" || !isLength(length, defs)) return [];
  const tested = { slot: read.slotIndex, reads: [read.result!], power: 1 } as const;
  return [{ ...tested, comparison: result!, relation: "lt", bound: length, excludesNaN: false }];
}

/** The slot whose number or whose square `value` is. */
function slotPowerOf(value: IrValueId, defs: DefinitionOf): Pick<SlotTest, "slot" | "reads" | "power"> | undefined {
  const readOf = (number: IrValueId): IrInstrSlotRead | undefined => {
    const def = defs.get(number);
    const read = def?.kind === "unary" && def.op === "f64.convert_i32_s" ? defs.get(def.rand) : def;
    return read?.kind === "slot.read" ? read : undefined;
  };
  const read = readOf(value);
  if (read) return { slot: read.slotIndex, reads: [read.result!], power: 1 };
  const product = defs.get(value);
  if (product?.kind !== "binary" || product.op !== "f64.mul") return undefined;
  const [left, right] = [readOf(product.lhs), readOf(product.rhs)];
  if (!left || left.slotIndex !== right?.slotIndex) return undefined;
  return { slot: left.slotIndex, reads: [left.result!, right.result!], power: 2 };
}
