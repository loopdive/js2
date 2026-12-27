// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8394) Runs four iterations of an outer loop in one pass of its inner loop:
 *
 *     for (; j + 3 < n; j += 4) { before ×4; for (k …) body ×4; after ×4 }
 *     for (; j < n; j++) …                                                   // the old loop, for the rest
 *
 * The inner loop of `sum += a[i * n + k] * b[k * n + j]` waits for each addition before it starts the next one, and
 * floating-point additions must not be reordered. The sums of four `j` do not wait for each other, and
 * `a[i * n + k]`, the same in all four, is read once. `loop-dependence.ts` proves that the iterations are independent.
 */
import { type JammableNest, jammableNest } from "../analysis/loop-dependence.js";
import {
  mapNestedBuffers,
  type IrFunction,
  type IrInstr,
  type IrInstrForLoop,
  type IrSlotDef,
  type IrValueId,
} from "../nodes.js";
import { groupIterations, groupLoop, IterationCopy } from "./iteration-groups.js";

const COPIES = 4;

export function unrollAndJam(fn: IrFunction): IrFunction {
  const slots = [...(fn.slots ?? [])];
  const grouped = groupIterations(fn, (loop, facts, fresh) => {
    const nest = jammableNest(loop, COPIES, facts);
    return nest && jam(loop, nest, slots, fresh);
  });
  return grouped === fn ? fn : { ...grouped, slots };
}

/** The loop over full groups. It adds the slots it needs to `slots`. */
function jam(
  outer: IrInstrForLoop,
  { counter, inner, ownSlots, varies }: JammableNest,
  slots: IrSlotDef[],
  fresh: () => IrValueId,
): IrInstrForLoop {
  const last = COPIES - 1;
  const copies = Array.from({ length: COPIES }, (_, copy) => {
    const ownSlot = new Map<number, number>();
    // The last copy keeps the old slots: after the loop they hold what the last iteration left there.
    for (const slot of copy === last ? [] : ownSlots) {
      ownSlot.set(slot, slots.length);
      slots.push({ ...slots[slot]!, index: slots.length });
    }
    return new IterationCopy(counter, copy, fresh, ownSlot);
  });

  /** Instruction by instruction: a slot the copies share holds the right value for each of them. */
  const copyForAll = (buffer: readonly IrInstr[]): IrInstr[] =>
    buffer.flatMap((instr) => {
      if (instr === inner) return [jamInner()];
      if (varies(instr)) return copies.flatMap((copy) => copy.of(instr));
      const shared = copies[0]!.of(instr);
      if (instr.result !== null)
        for (const { values } of copies) values.set(instr.result, copies[0]!.values.get(instr.result)!);
      return shared;
    });
  const jamInner = (): IrInstrForLoop => {
    const cond = copyForAll(inner.cond);
    const condValue = copies[0]!.values.get(inner.condValue)!;
    return {
      ...inner,
      loopLabel: undefined,
      cond,
      condValue,
      body: copyForAll(inner.body),
      update: copyForAll(inner.update),
    };
  };

  return groupLoop(
    outer,
    copies[last]!,
    () => copyForAll(outer.body),
    (instr) => (varies(instr) ? copies[last]!.of(instr) : copyForAll([instr])),
  );
}
