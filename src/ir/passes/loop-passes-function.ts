// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9566) A function that runs some passes of a loop: those from its first parameter up to, but without, its second. */
import { createDerivedIrUnitId } from "../../shared/contracts/identity-values.js";
import type { LoopConstant } from "../analysis/divisible-loop.js";
import type { LoopRange } from "../analysis/loop-range.js";
import type { IrLoop } from "../analysis/slot-ssa.js";
import {
  asBlockId,
  collectUses,
  forEachInstrDeep,
  type IrFunction,
  type IrInstr,
  type IrParam,
  type IrSlotDef,
  type IrType,
  type IrValueId,
} from "../core/nodes.js";
import type { IrSyntheticUnitProvenance } from "../identity.js";
import { RenamedCopy } from "./iteration-groups.js";
import { F64, I32, NewValues } from "./new-values.js";

export const LOOP_PASSES_ROLE = "loop-passes";

export interface LoopPasses {
  /**
   * Its third parameter is by how much the counter grows, and the fourth about how much work the whole loop is. Those are
   * for who divides the passes.
   */
  readonly fn: IrFunction;
  readonly provenance: IrSyntheticUnitProvenance;
  /** What its other parameters take. */
  readonly captures: readonly LoopConstant[];
}

/** The `ordinal`th such function that `owner` calls. Each pass writes the slots of the loop before it reads them. */
export function loopPassesFunction(
  owner: IrFunction,
  loop: IrLoop,
  { slot: counter }: LoopRange,
  types: ReadonlyMap<IrValueId, IrType>,
  ordinal: number,
): LoopPasses {
  const values = new NewValues(0);
  const params: IrParam[] = [];
  const parameter = (name: string, type: IrType): IrValueId => {
    const value = values.next();
    params.push({ value, type, name });
    return value;
  };
  const from = parameter("from", I32);
  const to = parameter("to", I32);
  parameter("step", I32);
  parameter("work", F64);

  const captures: LoopConstant[] = [];
  const capture = (constant: LoopConstant): IrValueId => {
    captures.push(constant);
    return parameter(`captured${captures.length}`, constant.type);
  };
  const slots: IrSlotDef[] = [];
  const ownSlots = new Map<number, number>();
  const instrs: IrInstr[] = [];
  const { site } = loop;
  const { inside, written } = definedIn(loop);
  const copy = new RenamedCopy(() => values.next(), ownSlots);
  const adoptSlot = (slot: number, type: IrType | null): void => {
    if (ownSlots.has(slot)) return;
    const slotIndex = slots.length;
    ownSlots.set(slot, slotIndex);
    slots.push({ ...owner.slots![slot]!, index: slotIndex });
    const value = slot === counter ? from : written.has(slot) ? undefined : capture({ slot, type: type! });
    if (value !== undefined)
      instrs.push({ kind: "slot.write", slotIndex, value, result: null, resultType: null, site });
  };
  const adopt = (value: IrValueId): void => {
    if (!copy.values.has(value)) copy.values.set(value, capture({ value, type: types.get(value)! }));
  };
  forEachInstrDeep(loop, (instr) => {
    // Other threads have globals of their own.
    if (instr.kind === "global.get") adopt(instr.result!);
    if (instr.kind === "slot.read" || instr.kind === "slot.write") adoptSlot(instr.slotIndex, instr.resultType);
    for (const value of collectUses(instr)) if (!inside.has(value)) adopt(value);
  });

  const [copied] = copy.of(loop) as [IrLoop];
  const cond = [...copied.cond];
  const lhs = values.word({ kind: "slot.read", slotIndex: ownSlots.get(counter)! }, loop, cond);
  const condValue = values.word({ kind: "binary", op: "i32.lt_s", lhs, rhs: to }, loop, cond);
  instrs.push({ ...copied, cond, condValue });

  const identity = { parentId: owner.unitId, role: LOOP_PASSES_ROLE, ordinal } as const;
  const unitId = createDerivedIrUnitId(identity);
  const terminator = { kind: "return", values: [] } as const;
  const fn: IrFunction = {
    ...identity,
    unitId,
    name: `${owner.name}$passes${ordinal}`,
    params,
    resultTypes: [],
    blocks: [{ id: asBlockId(0), blockArgs: [], blockArgTypes: [], instrs, terminator }],
    slots,
    exported: false,
    valueCount: values.valueCount,
  };
  return { fn, provenance: { id: unitId, ...identity }, captures };
}

function definedIn(loop: IrLoop): { readonly inside: ReadonlySet<IrValueId>; readonly written: ReadonlySet<number> } {
  const inside = new Set<IrValueId>();
  const written = new Set<number>();
  forEachInstrDeep(loop, (instr) => {
    if (instr.result !== null) inside.add(instr.result);
    if (instr.kind === "slot.write") written.add(instr.slotIndex);
  });
  return { inside, written };
}
