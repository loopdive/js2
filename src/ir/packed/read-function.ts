// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { successorsOf } from "../core/node-questions.js";
import {
  collectTerminatorUses,
  directUses,
  nestedBuffers,
  type IrFunction,
  type IrInstr,
  type IrValueId,
} from "../core/nodes.js";
import type { FixedParts } from "./fixed-parts.js";
import { NONE, PackedFunction } from "./packed-function.js";

/** (#9853) `fn` as columns of numbers. */
export function readFunction(fn: IrFunction, parts: FixedParts): PackedFunction {
  const packed = new PackedFunction(fn, parts);
  for (const block of fn.blocks) {
    const first = readBuffer(packed, block.instrs);
    const uses = packed.operands.length;
    addOperands(packed, collectTerminatorUses(block));
    const { terminator } = block;
    const targets = successorsOf(terminator).map(({ target }) => target as number);
    packed.blocks.push({ source: block, first, terminator, uses, useCount: packed.operands.length - uses, targets });
  }
  return packed;
}

/** Answers the first instruction. */
function readBuffer(packed: PackedFunction, buffer: readonly IrInstr[]): number {
  let first = NONE;
  let last = NONE;
  for (const object of buffer) {
    const instr = readInstruction(packed, object);
    if (last === NONE) first = instr;
    else packed.next.at[last] = instr;
    last = instr;
  }
  return first;
}

function readInstruction(packed: PackedFunction, object: IrInstr): number {
  const { operands, firsts } = packed;
  const instr = packed.part.push(packed.parts.numberOf(object));
  packed.sources.push(object);
  packed.result.push(object.result ?? NONE);
  if (object.result !== null) packed.valueRange = Math.max(packed.valueRange, object.result + 1);
  packed.next.push(NONE);
  packed.uses.push(operands.length);
  addOperands(packed, directUses(object));
  packed.useCount.push(operands.length - packed.uses.at[instr]!);
  const nested = nestedBuffers(object);
  const start = firsts.length;
  packed.buffers.push(start);
  packed.bufferCount.push(nested.length);
  for (let index = 0; index < nested.length; index++) firsts.push(NONE);
  nested.forEach((buffer, index) => {
    const first = readBuffer(packed, buffer);
    firsts.at[start + index] = first;
  });
  return instr;
}

function addOperands(packed: PackedFunction, values: readonly IrValueId[]): void {
  for (const value of values) {
    packed.operands.push(value);
    if (value >= packed.valueRange) packed.valueRange = value + 1;
  }
}
