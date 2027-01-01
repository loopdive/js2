// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9479, #10997) Puts copies for the usual case in front of loops and of stretches of code. */
import { CopyBudget, LabelRanges } from "../analysis/loop-copies.js";
import { isIrLoop } from "../analysis/slot-ssa.js";
import { hasRareArm, usualArm } from "../analysis/usual-arms.js";
import { usualStretchesIn } from "../analysis/usual-stretches.js";
import { usualTurnsIn } from "../analysis/usual-turns.js";
import { forEachNestedBuffer, type IrFunction, type IrInstr } from "../core/nodes.js";
import { BufferWriter } from "../packed/buffer-writer.js";
import { changeFunction, rewriteInstructions } from "../packed/edits.js";
import type { PackedFunction } from "../packed/packed-function.js";
import { onPacked } from "../packed/reading.js";
import { PackedNewValues } from "./new-values.js";
import { StretchCopy } from "./usual-stretches.js";
import { TurnCopy } from "./usual-turns.js";

/** What stands for code that has a copy: the copy, and the code itself behind it, which `original` holds. */
interface WithCopy {
  addWith(packed: PackedFunction, original: BufferWriter, out: BufferWriter): void;
}

/** `dividesLoops`: see `usualTurnsIn`. */
export function separateUsualCases(fn: IrFunction, dividesLoops = false): IrFunction {
  const turnsOf = usualTurnsIn(fn, dividesLoops);
  const stretchesOf = usualStretchesIn(fn);
  if (!turnsOf && !stretchesOf) return fn;
  const slots = [...(fn.slots ?? [])];
  const labels = new LabelRanges(fn);
  const budget = new CopyBudget();
  return onPacked(fn, (packed) => {
    const added = new PackedNewValues(packed);
    /** The copies, by the last instruction of what they are made of, and the others of it. */
    const copies = new Map<IrInstr, WithCopy>();
    const leading = new Set<IrInstr>();
    const addCopy = (original: readonly IrInstr[], copy: WithCopy): void => {
      copies.set(original.at(-1)!, copy);
      for (const instr of original.slice(0, -1)) leading.add(instr);
    };
    /** Outer loops first: what is inside of one that has a copy stays as it is. */
    const visitLoops = (buffer: readonly IrInstr[]): void => {
      for (const instr of buffer) {
        const turns = isIrLoop(instr) ? turnsOf?.(instr) : undefined;
        if (turns && budget.take(turns.size)) addCopy([instr], new TurnCopy(turns, added, slots, labels.next()));
        else forEachNestedBuffer(instr, visitLoops);
      }
    };
    const visitStretches = (buffer: readonly IrInstr[]): void => {
      const inside = new Set<IrInstr>();
      for (const stretch of stretchesOf!(buffer)) {
        if (!budget.take(stretch.size)) continue;
        addCopy(stretch.instrs, new StretchCopy(stretch, added, slots, labels.next()));
        for (const instr of stretch.instrs) inside.add(instr);
      }
      for (const instr of buffer) {
        if (inside.has(instr) || copies.has(instr)) continue;
        if (hasRareArm(instr)) visitStretches(usualArm(instr).instrs);
        else forEachNestedBuffer(instr, visitStretches);
      }
    };
    if (turnsOf) for (const { instrs } of fn.blocks) visitLoops(instrs);
    if (stretchesOf) for (const { instrs } of fn.blocks) visitStretches(instrs);
    if (copies.size === 0) return false;
    let original: BufferWriter | undefined;
    rewriteInstructions(packed, (row, out) => {
      const instr = packed.sources[row]!;
      const copy = copies.get(instr);
      if (!copy && !leading.has(instr)) return out.add(row);
      original ??= new BufferWriter(packed);
      original.add(row);
      if (!copy) return;
      copy.addWith(packed, original, out);
      original = undefined;
    });
    changeFunction(packed, { slots });
    return true;
  });
}
