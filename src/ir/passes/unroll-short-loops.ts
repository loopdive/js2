// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#11009) Writes the few turns of a short loop one after the other:
 *
 *     for (let dx = -1; dx <= 1; dx++) if (dx || dy) c += row[x + dx];
 *     →   c += row[x - 1]; if (dy) c += row[x]; c += row[x + 1];
 *
 * What the turns have in common is computed once then, and what the counter decides is not asked at all. Only innermost
 * loops: a nest written out has more values at a time than a processor has registers, and gets slower.
 */
import type { SlotFacts } from "../analysis/affine-index.js";
import type { AllocSiteRegistry } from "../analysis/alloc-registry.js";
import { countedLoopOf } from "../analysis/counted-loop.js";
import { instructionsOf } from "../analysis/loop-constants.js";
import {
  CopyBudget,
  LabelRanges,
  labelsSetIn,
  SecondCopy,
  sizeOf,
  valuesReadOutside,
} from "../analysis/loop-copies.js";
import { onlyCounts } from "../analysis/loop-range.js";
import { isIrLoop } from "../analysis/slot-ssa.js";
import { labelOf } from "../core/labels.js";
import { asValueId, type IrFunction, type IrInstr, type IrInstrForLoop } from "../core/nodes.js";
import { rewriteInstructions } from "../packed/edits.js";
import { onPacked } from "../packed/reading.js";
import { plansFor } from "./iteration-groups.js";

const MOST_TURNS = 4;

export function unrollShortLoops(fn: IrFunction, allocations: AllocSiteRegistry): IrFunction {
  const budget = new CopyBudget();
  const turns = plansFor(fn, (loop, facts) => {
    const count = turnsOf(fn, loop, facts);
    return count !== undefined && budget.take((count - 1) * sizeOf(loop)) ? count : undefined;
  });
  if (turns.size === 0) return fn;
  const labels = new LabelRanges(fn);
  return onPacked(fn, (packed) => {
    const fresh = () => asValueId(packed.newValue());
    rewriteInstructions(packed, (row, out) => {
      const loop = packed.sources[row]!;
      const count = loop.kind === "for.loop" ? turns.get(loop) : undefined;
      if (loop.kind !== "for.loop" || count === undefined) return void out.add(row);
      const own = labelsSetIn(instructionsOf(loop));
      for (let turn = 0; turn < count; turn++) {
        // The first turn keeps the allocation sites of the loop.
        const copy = new SecondCopy(labels.next(), fresh, own, turn === 0 ? undefined : allocations);
        // The body may use what the condition computed.
        for (const instr of [...loop.cond, ...loop.body, ...loop.update])
          for (const copied of copy.of(instr)) out.push(copied);
      }
    });
    return true;
  });
}

/** How many turns `loop` has, if these are few and nothing but its condition ends it. */
function turnsOf(fn: IrFunction, loop: IrInstrForLoop, facts: SlotFacts): number | undefined {
  const counted = countedLoopOf(loop, facts);
  if (counted?.last === undefined || counted.last < counted.first || !onlyCounts(loop, counted)) return undefined;
  const count = Math.floor((counted.last - counted.first) / counted.step) + 1;
  if (count > MOST_TURNS) return undefined;
  const inside = instructionsOf(loop);
  const leavesOrNests = [...inside].some(
    (instr: IrInstr) =>
      instr !== loop && (isIrLoop(instr) || (instr.kind === "br.label" && instr.label === labelOf(loop))),
  );
  return leavesOrNests || valuesReadOutside(fn, inside).length > 0 ? undefined : count;
}
