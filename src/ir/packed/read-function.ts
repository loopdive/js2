// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { forEachBodyInstruction, successorsOf } from "../core/node-questions.js";
import { collectTerminatorUses, nestedBuffers, type IrBlock, type IrFunction } from "../core/nodes.js";
import { readBuffer } from "./buffer-writer.js";
import type { FixedParts } from "./fixed-parts.js";
import { PackedFunction, type Room } from "./packed-function.js";

/** (#9853) `fn` as columns of numbers. */
export function readFunction(fn: IrFunction, parts: FixedParts): PackedFunction {
  const packed = new PackedFunction(fn, parts, roomFor(fn));
  for (const block of fn.blocks) readBlock(packed, block);
  return packed;
}

/** Few instructions have more than two operands, and most functions have many with fewer. */
function roomFor(fn: IrFunction): Room {
  let instructions = 0;
  let buffers = 0;
  forEachBodyInstruction(fn, (instr) => {
    instructions++;
    buffers += nestedBuffers(instr).length;
  });
  return { instructions, operands: instructions * 2, buffers, blocks: fn.blocks.length };
}

function readBlock(packed: PackedFunction, block: IrBlock): void {
  const first = readBuffer(packed, block.instrs);
  const uses = packed.operandCount;
  for (const value of collectTerminatorUses(block)) packed.addOperand(value);
  const { terminator } = block;
  const targets = successorsOf(terminator).map(({ target }) => target as number);
  packed.addBlock(first, uses, targets, terminator, block);
}
