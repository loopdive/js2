// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9921) Which operands of a row are read before its buffers run, and at the end of which buffer the others are. */
import type { IrInstr } from "../core/nodes.js";
import { askedByPart } from "./by-part.js";
import { Part } from "./fixed-parts.js";
import type { PackedFunction } from "./packed-function.js";

/** The buffers of a loop, by their place among its buffers. */
export interface LoopBuffers {
  /** At its end the loop reads its condition. */
  readonly condition: number;
  /** At its end the next pass begins, with new values for the parameters. */
  readonly latch: number;
}

const NO_LOOP = null;

/** Those of a loop with a condition and parameters; `forof` loops have neither. */
export const loopBuffersOf = askedByPart((instr: IrInstr): LoopBuffers | typeof NO_LOOP => {
  if (instr.kind !== "while.loop" && instr.kind !== "for.loop") return NO_LOOP;
  const condition = instr.params === undefined ? 0 : 1;
  if (instr.kind === "for.loop") return { condition, latch: condition + 2 };
  return { condition, latch: instr.postCond ? condition : condition + 1 };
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
  return loopBuffersOf(packed, row) === NO_LOOP ? uses : (uses - 1) / 2;
}
