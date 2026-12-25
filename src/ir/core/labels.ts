// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The labels of a function: a jump finds its target by the label alone, so a copy of instructions needs its own. */
import { forEachBodyInstruction } from "./node-questions.js";
import { asLabelId, type IrFunction, type IrInstr, type IrLabelId } from "./nodes.js";

/** Where a loop, a block, a `switch` or a jump keeps its label. */
const LABEL_FIELDS = ["loopLabel", "label", "breakLabel"] as const;
type Labelled = { readonly [field in (typeof LABEL_FIELDS)[number]]?: IrLabelId };

const labelFieldOf = (instr: IrInstr) => LABEL_FIELDS.find((field) => (instr as Labelled)[field] !== undefined);

/** The label that `instr` sets, or jumps to. */
export function labelOf(instr: IrInstr): IrLabelId | undefined {
  const field = labelFieldOf(instr);
  return field && (instr as Labelled)[field];
}

/** One more than the largest label of `fn`. */
export function labelRangeOf(fn: IrFunction): number {
  let range = 0;
  forEachBodyInstruction(fn, (instr) => (range = Math.max(range, (labelOf(instr) ?? -1) + 1)));
  return range;
}

/** `instr` with its label moved up by `offset`. */
export function relabelled(instr: IrInstr, offset: number): IrInstr {
  const field = labelFieldOf(instr);
  return field ? { ...instr, [field]: asLabelId((instr as Labelled)[field]! + offset) } : instr;
}
