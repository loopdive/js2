// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { successorsOf } from "../core/node-questions.js";
import { collectTerminatorUses, type IrBlock, type IrFunction } from "../core/nodes.js";
import { readBuffer } from "./buffer-writer.js";
import type { FixedParts } from "./fixed-parts.js";
import { PackedFunction } from "./packed-function.js";

/** (#9853) `fn` as columns of numbers. */
export function readFunction(fn: IrFunction, parts: FixedParts): PackedFunction {
  // Those inside of others make the columns grow, which is cheaper than counting them first.
  const rows = fn.blocks.reduce((count, { instrs }) => count + instrs.length, 0);
  const room = { instructions: rows, operands: rows, buffers: 0, blocks: fn.blocks.length };
  const packed = new PackedFunction(fn, parts, room);
  for (const block of fn.blocks) readBlock(packed, block);
  return packed;
}

function readBlock(packed: PackedFunction, block: IrBlock): void {
  const first = readBuffer(packed, block.instrs);
  const uses = packed.operandCount;
  for (const value of collectTerminatorUses(block)) packed.addOperand(value);
  const { terminator } = block;
  const targets = successorsOf(terminator).map(({ target }) => target as number);
  packed.addBlock(first, uses, targets, terminator, block);
}
