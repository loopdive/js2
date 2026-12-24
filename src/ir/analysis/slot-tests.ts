// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What the condition of a branch says about the slots that it compares (#8892). */
import type { IrInstr, IrInstrBinary, IrInstrSlotRead, IrValueId } from "../core/nodes.js";
import { counterRelationOf, mirroredRelation, type CounterRelation } from "./counter-bounds.js";

/** `slot ** power <relation> bound` holds, where neither is NaN. */
export interface SlotTest {
  readonly slot: number;
  /** What the comparison read. A square is two reads. */
  readonly reads: readonly IrValueId[];
  readonly power: 1 | 2;
  readonly relation: CounterRelation;
  readonly bound: IrValueId;
}

const NEGATED: Readonly<Record<CounterRelation, CounterRelation>> = { lt: "ge", le: "gt", gt: "le", ge: "lt" };

/** What is known on the way that is taken where `condition` holds, or where it does not. */
export function slotTestsOf(
  condition: IrValueId,
  holds: boolean,
  defs: ReadonlyMap<IrValueId, IrInstr>,
): readonly SlotTest[] {
  const def = defs.get(condition);
  if (def?.kind === "unary" && def.op === "i32.eqz") return slotTestsOf(def.rand, !holds, defs);
  if (def?.kind === "binary") return testsOfComparison(def, holds, defs);
  if (def?.kind !== "if") return [];
  // `a && b` holds where both do, and `a || b` fails where both do.
  const other = holds ? [def.elseValue, def.thenValue] : [def.thenValue, def.elseValue];
  if (other[0] !== def.cond) return [];
  return [def.cond, other[1]!].flatMap((operand) => slotTestsOf(operand, holds, defs));
}

function testsOfComparison(
  { op, lhs, rhs }: IrInstrBinary,
  holds: boolean,
  defs: ReadonlyMap<IrValueId, IrInstr>,
): readonly SlotTest[] {
  const asked = counterRelationOf(op);
  if (!asked) return [];
  const relation = holds ? asked : NEGATED[asked];
  return [
    { ...slotPowerOf(lhs, defs), relation, bound: rhs },
    { ...slotPowerOf(rhs, defs), relation: mirroredRelation(relation), bound: lhs },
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
