// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What a pass asks before it puts a copy of a loop into a function (#9050, #9479). */
import { forEachInstrDeep, type IrFunction, type IrInstr, type IrLabelId } from "../core/nodes.js";
import { forEachInstr } from "./value-types.js";

export const LABEL_FIELDS = ["loopLabel", "label", "breakLabel"] as const;
export type Labelled = { readonly [field in (typeof LABEL_FIELDS)[number]]?: IrLabelId };

/** A number above every label that `fn` names or sets. */
export function firstFreeLabel(fn: IrFunction): number {
  let free = 0;
  forEachInstr(fn, (instr) => {
    for (const field of LABEL_FIELDS) free = Math.max(free, ((instr as Labelled)[field] ?? -1) + 1);
  });
  return free;
}

/** How many instructions `root` is, with those inside of it. */
export function sizeOf(root: IrInstr): number {
  let size = 0;
  forEachInstrDeep(root, () => size++);
  return size;
}
