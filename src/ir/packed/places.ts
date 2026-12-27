// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { Part } from "./fixed-parts.js";
import { NONE, type PackedFunction } from "./packed-function.js";

/** (#9927) Where each instruction stands, by row. It is true of the function as it was when it was asked. */
export interface Places {
  /** The rows in program order. */
  readonly rows: Int32Array;
  /** The number of an instruction in that order. */
  readonly order: Int32Array;
  /** The first instruction of the buffer it stands in. */
  readonly buffer: Int32Array;
  /** The instruction that buffer is nested in; `NONE` for a block. */
  readonly around: Int32Array;
}

export function placesOf(packed: PackedFunction): Places {
  const { instrCount, next, buffers, bufferCount, firsts } = packed;
  const rows = packed.inOrder();
  const order = new Int32Array(instrCount);
  const buffer = new Int32Array(instrCount);
  const around = new Int32Array(instrCount).fill(NONE);
  for (let block = 0; block < packed.blockCount; block++) {
    const first = packed.blockFirst[block]!;
    for (let instr = first; instr !== NONE; instr = next[instr]!) buffer[instr] = first;
  }
  for (let at = 0; at < rows.length; at++) {
    const row = rows[at]!;
    order[row] = at;
    const end = buffers[row]! + bufferCount[row]!;
    for (let nested = buffers[row]!; nested < end; nested++) {
      const first = firsts[nested]!;
      for (let instr = first; instr !== NONE; instr = next[instr]!) {
        buffer[instr] = first;
        around[instr] = row;
      }
    }
  }
  return { rows, order, buffer, around };
}

/** Where `firsts` has the condition of `loop`, a `for.loop` or a `while.loop`. Its body is next, then its update if any. */
export function conditionBuffer(packed: PackedFunction, loop: number): number {
  return packed.buffers[loop]! + (packed.flagsOf(loop) & Part.hasLoopParams ? 1 : 0);
}
