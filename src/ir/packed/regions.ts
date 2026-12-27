// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9921) Which operands of a row are read before its buffers run, and at the end of which buffer the others are. */
import type { IrInstr } from "../core/nodes.js";
import { askedByPart } from "./by-part.js";
import { Part } from "./fixed-parts.js";
import { NONE, type PackedFunction } from "./packed-function.js";

/**
 * The place, among the buffers of a loop with a condition, of the one at whose end the next pass begins with new values
 * for the parameters. `NONE` for every other instruction; `forof` loops have neither a condition nor parameters.
 */
export const latchOf = askedByPart((instr: IrInstr): number => {
  if (instr.kind !== "while.loop" && instr.kind !== "for.loop") return NONE;
  const condition = instr.params === undefined ? 0 : 1;
  if (instr.kind === "for.loop") return condition + 2;
  return instr.postCond ? condition : condition + 1;
});

/**
 * How many of the operands are read before any of the buffers runs. They come first. The rest are the values of the two
 * arms of an `if`, or the condition of a loop and the next value of each parameter.
 */
export function entryUseCount(packed: PackedFunction, row: number): number {
  const flags = packed.flagsOf(row);
  const uses = packed.useCount[row]!;
  if (!(flags & Part.holdsBuffers)) return uses;
  if (flags & Part.isIf) return 1;
  return latchOf(packed, row) === NONE ? uses : (uses - 1) / 2;
}
