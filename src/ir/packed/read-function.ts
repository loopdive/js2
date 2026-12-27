// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { forEachBodyInstruction, successorsOf } from "../core/node-questions.js";
import {
  collectTerminatorUses,
  directUses,
  nestedBuffers,
  type IrBlock,
  type IrFunction,
  type IrInstr,
} from "../core/nodes.js";
import { BufferWriter } from "./buffer-writer.js";
import type { FixedParts } from "./fixed-parts.js";
import { NONE, PackedFunction, type Room } from "./packed-function.js";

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

/** Rows for the instructions of `buffer`, linked. Answers the first one. */
export function readBuffer(packed: PackedFunction, buffer: readonly IrInstr[]): number {
  const out = new BufferWriter(packed);
  for (const object of buffer) out.add(readInstruction(packed, object));
  return out.first;
}

/** A row for `object` and for each instruction inside of it. It stands in no buffer yet. */
export function readInstruction(packed: PackedFunction, object: IrInstr): number {
  const instr = packed.addInstruction(
    packed.parts.numberOf(object),
    object.result ?? NONE,
    object.alloc ?? NONE,
    object,
  );
  readOperands(packed, instr, object);
  const nested = nestedBuffers(object);
  if (nested.length === 0) return instr;
  const start = packed.addBuffers(nested.length);
  packed.bufferCount[instr] = nested.length;
  nested.forEach((buffer, index) => {
    const first = readBuffer(packed, buffer);
    packed.firsts[start + index] = first;
  });
  return instr;
}

/** The operands of `instr` are those of `object` from now on. */
export function readOperands(packed: PackedFunction, instr: number, object: IrInstr): void {
  const start = packed.operandCount;
  for (const value of directUses(object)) packed.addOperand(value);
  packed.uses[instr] = start;
  packed.useCount[instr] = packed.operandCount - start;
}
