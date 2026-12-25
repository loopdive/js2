// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What the condition of a branch says about the slots that it compares (#8892). */
import type { OrderRelation } from "../../shared/contracts/number-comparisons.js";
import type { IrInstr, IrInstrBinary, IrInstrIf, IrInstrSlotRead, IrValueId } from "../core/nodes.js";
import { mirroredRelation, negatedRelation, orderOf } from "./counter-bounds.js";

/** `slot ** power <relation> bound` holds, where neither is NaN. */
export interface SlotTest {
  /** The program compared with this very relation, so neither is NaN. Otherwise the opposite one did not hold. */
  readonly excludesNaN: boolean;
  readonly slot: number;
  /** What the comparison read. A square is two reads. */
  readonly reads: readonly IrValueId[];
  readonly power: 1 | 2;
  readonly relation: OrderRelation;
  readonly bound: IrValueId;
}

/** What is known on the way that is taken where `condition` holds, or where it does not. */
export function slotTestsOf(
  condition: IrValueId,
  holds: boolean,
  defs: ReadonlyMap<IrValueId, IrInstr>,
): readonly SlotTest[] {
  return decidedComparisons(condition, holds, defs).flatMap(([comparison, isTrue]) =>
    testsOfComparison(comparison, isTrue, defs),
  );
}

/** The binary operators whose answers are known where `condition` holds, or where it does not, with their answers. */
export function decidedComparisons(
  condition: IrValueId,
  holds: boolean,
  defs: ReadonlyMap<IrValueId, IrInstr>,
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
  defs: ReadonlyMap<IrValueId, IrInstr>,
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
  defs: ReadonlyMap<IrValueId, IrInstr>,
): readonly IrValueId[] | undefined {
  const [skipped, last] = isTrue ? [elseValue, thenValue] : [thenValue, elseValue];
  const other = defs.get(skipped);
  const isOther = other?.kind === "const" && "value" in other.value && Boolean(other.value.value) !== isTrue;
  return skipped === cond || isOther ? [cond, last] : undefined;
}

function testsOfComparison(
  { op, lhs, rhs }: IrInstrBinary,
  holds: boolean,
  defs: ReadonlyMap<IrValueId, IrInstr>,
): readonly SlotTest[] {
  const asked = orderOf(op)?.relation;
  if (!asked) return [];
  const relation = holds ? asked : negatedRelation(asked);
  return [
    { ...slotPowerOf(lhs, defs), relation, bound: rhs, excludesNaN: holds },
    { ...slotPowerOf(rhs, defs), relation: mirroredRelation(relation), bound: lhs, excludesNaN: holds },
  ].filter((test): test is SlotTest => "slot" in test);
}

/** The slot whose number or whose square `value` is. */
function slotPowerOf(
  value: IrValueId,
  defs: ReadonlyMap<IrValueId, IrInstr>,
): Pick<SlotTest, "slot" | "reads" | "power"> | undefined {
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
