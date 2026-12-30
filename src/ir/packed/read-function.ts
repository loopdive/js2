// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { successorsOf } from "../core/node-questions.js";
import {
  collectTerminatorUses,
  forEachDirectUse,
  nestedBuffers,
  type IrBlock,
  type IrFunction,
  type IrInstr,
} from "../core/nodes.js";
import { readBuffer } from "./buffer-writer.js";
import type { FixedParts } from "./fixed-parts.js";
import { PackedFunction } from "./packed-function.js";

/** (#9853) `fn` as columns of numbers. */
export function readFunction(fn: IrFunction, parts: FixedParts): PackedFunction {
  const packed = new PackedFunction(fn, parts, roomFor(fn));
  for (const block of fn.blocks) readBlock(packed, block);
  return packed;
}

function roomFor(fn: IrFunction) {
  // Growing the instruction table moves eight columns. Their old rows can stay
  // live beside another function's columns in the same buffer.
  const room = { instructions: 0, operands: 0, buffers: 0, blocks: fn.blocks.length };
  function countOperand(): void {
    room.operands++;
  }
  function count(buffer: readonly IrInstr[]): void {
    room.instructions += buffer.length;
    for (const instr of buffer) {
      forEachDirectUse(instr, countOperand);
      const inside = nestedBuffers(instr);
      room.buffers += inside.length;
      for (const nested of inside) count(nested);
    }
  }
  for (const block of fn.blocks) {
    count(block.instrs);
    room.operands += collectTerminatorUses(block).length;
  }
  return room;
}

function readBlock(packed: PackedFunction, block: IrBlock): void {
  const first = readBuffer(packed, block.instrs);
  const uses = packed.operandCount;
  for (const value of collectTerminatorUses(block)) packed.addOperand(value);
  const { terminator } = block;
  const targets = successorsOf(terminator).map(({ target }) => target as number);
  packed.addBlock(first, uses, targets, terminator, block);
}
