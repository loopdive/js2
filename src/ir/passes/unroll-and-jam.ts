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
import type { SlotFacts } from "../analysis/affine-index.js";
import { definitionsOf } from "../analysis/value-ranges.js";
import { type JammableNest, jammableNest } from "../analysis/loop-dependence.js";
import { slotSsaOf } from "../analysis/slot-ssa.js";
import {
  asValueId,
  flatMapArray,
  mapArray,
  mapNestedBuffers,
  type IrFunction,
  type IrInstr,
  type IrInstrForLoop,
  type IrSlotDef,
  type IrType,
  type IrValueId,
} from "../nodes.js";
import { renameDirectOperands } from "./inline-small.js";

const COPIES = 4;
const I32: IrType = { kind: "val", val: { kind: "i32" } };

export function unrollAndJam(fn: IrFunction): IrFunction {
  const ssa = slotSsaOf(fn);
  if (!ssa) return fn;
  const facts: SlotFacts = { defs: definitionsOf(fn), ssa };
  const slots = [...(fn.slots ?? [])];
  let valueCount = fn.valueCount;
  const fresh = (): IrValueId => asValueId(valueCount++);

  const rewrite = (buffer: readonly IrInstr[]): readonly IrInstr[] =>
    flatMapArray(buffer, (instr) => {
      const nest = instr.kind === "for.loop" ? jammableNest(instr, COPIES, facts) : undefined;
      return nest ? [jam(instr as IrInstrForLoop, nest, slots, fresh), instr] : mapNestedBuffers(instr, rewrite);
    });
  const blocks = mapArray(fn.blocks, (block) => {
    const instrs = rewrite(block.instrs);
    return instrs === block.instrs ? block : { ...block, instrs };
  });
  return blocks === fn.blocks ? fn : { ...fn, valueCount, slots, blocks };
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
    return { offset: copy * counter.step, ownSlot, values: new Map<IrValueId, IrValueId>() };
  });

  /** `instr` as one iteration of the group runs it. */
  const copyFor = (copy: (typeof copies)[number], instr: IrInstr): IrInstr[] => {
    const { offset, ownSlot, values } = copy;
    const nested = mapNestedBuffers(instr, (buffer) => buffer.flatMap((part) => copyFor(copy, part)));
    let next = renameDirectOperands(nested, values);
    if (next.kind === "slot.read" || next.kind === "slot.write")
      next = { ...next, slotIndex: ownSlot.get(next.slotIndex) ?? next.slotIndex };
    if (instr.result === null) return [next];
    const result = fresh();
    values.set(instr.result, result);
    if (next.kind !== "slot.read" || next.slotIndex !== counter.slot || offset === 0) return [{ ...next, result }];
    const lhs = fresh();
    const rhs = fresh();
    const { site } = instr;
    return [
      { ...next, result: lhs },
      { kind: "const", value: { kind: "i32", value: offset }, result: rhs, resultType: I32, site },
      { kind: "binary", op: "i32.add", lhs, rhs, result, resultType: I32, site },
    ];
  };
  /** Instruction by instruction: a slot the copies share holds the right value for each of them. */
  const copyForAll = (buffer: readonly IrInstr[]): IrInstr[] =>
    buffer.flatMap((instr) => {
      if (instr === inner) return [jamInner()];
      if (varies(instr)) return copies.flatMap((copy) => copyFor(copy, instr));
      const shared = copyFor(copies[0]!, instr);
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

  // The group goes on while its last iteration would, and steps the counter as that one does.
  const forLast = (buffer: readonly IrInstr[]): IrInstr[] => buffer.flatMap((instr) => copyFor(copies[last]!, instr));
  const cond = outer.cond.flatMap((instr) => (varies(instr) ? forLast([instr]) : copyForAll([instr])));
  const condValue = copies[last]!.values.get(outer.condValue)!;
  return {
    ...outer,
    loopLabel: undefined,
    cond,
    condValue,
    body: copyForAll(outer.body),
    update: forLast(outer.update),
  };
}
