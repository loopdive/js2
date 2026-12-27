// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9659) Puts a check in front of a loop, and a copy of the loop behind each of its answers. */
import type { AllocSiteRegistry } from "../alloc-registry.js";
import { LabelRanges, LoopCopy, type CopyLabels, withoutInstructions } from "../analysis/loop-copies.js";
import type { IrLoop } from "../analysis/slot-ssa.js";
import type { UnprovenBounds } from "../analysis/unproven-bounds.js";
import { labelOf } from "../core/labels.js";
import {
  flatMapArray,
  mapArray,
  mapNestedBuffers,
  type IrFunction,
  type IrInstr,
  type IrLabelId,
  type IrSlotDef,
} from "../core/nodes.js";
import { statementIf, writeSlot } from "../core/statements.js";
import { forkAllocInInstr } from "./alloc-discipline.js";
import type { EmitCheck } from "./bound-checks.js";
import { renameInstrOperands } from "./inline-small.js";
import { NewValues } from "./new-values.js";
import { rewriteBuffer } from "./rewriting.js";

/** A loop that a check may serve. */
export interface UnprovenLoop {
  readonly loop: IrLoop;
  readonly unproven: UnprovenBounds;
  /** What the checked copy keeps in slots of its own, each with whether it hands it back. */
  readonly variables: ReadonlyMap<number, boolean>;
  /** The labels that the loop sets. */
  readonly labels: ReadonlySet<IrLabelId>;
  readonly isInTry: boolean;
}

/** One with a check, and how many conversions that saves. */
export interface CheckedLoop extends UnprovenLoop {
  readonly check: EmitCheck;
  readonly saved: number;
}

/** `fn` with each of `loops` in two copies. Without `allocations` it is only good for a look at its ranges. */
export function withChecks(fn: IrFunction, loops: readonly CheckedLoop[], allocations?: AllocSiteRegistry): IrFunction {
  const values = new NewValues(fn.valueCount);
  const slots = [...fn.slots!];
  const labels = new LabelRanges(fn);
  const copies = new Map<IrInstr, readonly IrInstr[]>();
  for (const checked of loops) {
    const second = new SecondCopy(labels.next(), values, checked.labels, allocations);
    copies.set(checked.loop, inTwoCopies(checked, second, slots, values));
  }
  const replaced = (buffer: readonly IrInstr[]): readonly IrInstr[] =>
    flatMapArray(buffer, (instr) => copies.get(instr) ?? mapNestedBuffers(instr, replaced));
  const blocks = mapArray(fn.blocks, (block) => {
    const instrs = replaced(block.instrs);
    return instrs === block.instrs ? block : { ...block, instrs };
  });
  return { ...fn, blocks, slots, valueCount: values.valueCount };
}

/** The check, and the copies behind it. The first one keeps the values of the loop. */
function inTwoCopies(
  { loop, unproven: { bounds, computations }, variables, labels, check }: CheckedLoop,
  second: SecondCopy,
  slots: IrSlotDef[],
  values: NewValues,
): readonly IrInstr[] {
  const kept = withoutInstructions(loop, new Set(computations));
  const out = [...computations];
  const { cond, replaced } = check(bounds, loop, values, out);
  const first = withOwnSlots(renameInstrOperands(kept, replaced), variables, labels, slots, values);
  out.push({ ...statementIf(cond, first, second.of(kept)), site: loop.site });
  return out;
}

/** The loop once more. A jump out of it still finds its target. */
class SecondCopy extends LoopCopy {
  constructor(
    labels: CopyLabels,
    values: NewValues,
    private readonly own: ReadonlySet<IrLabelId>,
    private readonly allocations: AllocSiteRegistry | undefined,
  ) {
    super(labels, () => values.next());
  }

  of(loop: IrInstr): IrInstr[] {
    return this.copied(loop);
  }

  protected copied(instr: IrInstr): IrInstr[] {
    return [forkAllocInInstr(this.renamed(instr), this.allocations)];
  }

  protected override withOwnLabel(instr: IrInstr): IrInstr {
    const label = labelOf(instr);
    return label !== undefined && this.own.has(label) ? super.withOwnLabel(instr) : instr;
  }
}

/**
 * `loop` with slots of its own for `variables`, which it adds to `slots`. They get what the variables hold in front of the
 * loop, and hand it back at each end of the loop where `variables` says so. `labels` are the ones that it sets.
 */
function withOwnSlots(
  loop: IrInstr,
  variables: ReadonlyMap<number, boolean>,
  labels: ReadonlySet<IrLabelId>,
  slots: IrSlotDef[],
  values: NewValues,
): readonly IrInstr[] {
  const ownOf = new Map<number, number>();
  for (const slot of variables.keys()) {
    ownOf.set(slot, slots.length);
    slots.push({ ...slots[slot]!, index: slots.length, name: `${slots[slot]!.name}#checked` });
  }
  const move = (from: number, to: number, out: IrInstr[]): void => {
    const value = values.number({ kind: "slot.read", slotIndex: from }, loop, out);
    out.push({ ...writeSlot(to, value), site: loop.site });
  };
  const moveOut = (out: IrInstr[]): void => {
    for (const [slot, outlives] of variables) if (outlives) move(ownOf.get(slot)!, slot, out);
  };
  const out: IrInstr[] = [];
  for (const [slot, own] of ownOf) move(slot, own, out);
  out.push(
    ...rewriteBuffer([loop], (instr, rewritten) => {
      if (instr.kind === "br.label" && !labels.has(instr.label)) moveOut(rewritten);
      const own = instr.kind === "slot.read" || instr.kind === "slot.write" ? ownOf.get(instr.slotIndex) : undefined;
      rewritten.push(own === undefined ? instr : ({ ...instr, slotIndex: own } as IrInstr));
    }),
  );
  moveOut(out);
  return out;
}
