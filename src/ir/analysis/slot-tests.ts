// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What the condition of a branch says about the slots that it compares (#8892). */
import type { IrInstr, IrInstrBinary, IrInstrSlotRead, IrValueId } from "../core/nodes.js";
import { counterRelationOf, mirroredRelation, negatedRelation, type CounterRelation } from "./counter-bounds.js";

/** `slot ** power <relation> bound` holds, where neither is NaN. */
export interface SlotTest {
  /** The answer of the operator that compared them. */
  readonly comparison: IrValueId;
  readonly slot: number;
  /** What the comparison read. A square is two reads. */
  readonly reads: readonly IrValueId[];
  readonly power: 1 | 2;
  readonly relation: CounterRelation;
  readonly bound: IrValueId;
}

/** What is known on the way that is taken where `condition` holds, or where it does not. */
export function slotTestsOf(
  condition: IrValueId,
  holds: boolean,
  defs: ReadonlyMap<IrValueId, IrInstr>,
): readonly SlotTest[] {
  return [...decidedComparisons(condition, holds, defs)].flatMap(([comparison, isTrue]) =>
    testsOfComparison(comparison, isTrue, defs),
  );
}

/** The binary operators whose answers are known where `condition` holds, or where it does not, with their answers. */
export function decidedComparisons(
  condition: IrValueId,
  holds: boolean,
  defs: ReadonlyMap<IrValueId, IrInstr>,
): ReadonlyMap<IrInstrBinary, boolean> {
  const comparisons = new Map<IrInstrBinary, boolean>();
  /** Whether each condition holds that decided this one. It grows while it is walked. */
  const decided = new Map([[condition, holds]]);
  for (const [value, isTrue] of decided) {
    const def = defs.get(value);
    if (def?.kind === "unary" && def.op === "i32.eqz") decided.set(def.rand, !isTrue);
    else if (def?.kind === "binary" && def.op === "i32.and" && isTrue) decided.set(def.lhs, true).set(def.rhs, true);
    else if (def?.kind === "binary") comparisons.set(def, isTrue);
    else if (def?.kind === "if") {
      // `a && b` holds where both do, and `a || b` fails where both do.
      const [skipped, last] = isTrue ? [def.elseValue, def.thenValue] : [def.thenValue, def.elseValue];
      if (skipped === def.cond) decided.set(def.cond, isTrue).set(last, isTrue);
    }
  }
  return comparisons;
}

function testsOfComparison(
  { op, lhs, rhs, result }: IrInstrBinary,
  holds: boolean,
  defs: ReadonlyMap<IrValueId, IrInstr>,
): readonly SlotTest[] {
  const asked = counterRelationOf(op);
  if (!asked) return [];
  const relation = holds ? asked : negatedRelation(asked);
  const comparison = result!;
  return [
    { ...slotPowerOf(lhs, defs), comparison, relation, bound: rhs },
    { ...slotPowerOf(rhs, defs), comparison, relation: mirroredRelation(relation), bound: lhs },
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
