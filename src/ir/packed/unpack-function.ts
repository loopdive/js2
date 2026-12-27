// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9853) The objects of a packed function, for whoever still reads those. What did not change is the same object. */
import { mapDirectUses } from "../core/instruction-fields.js";
import { successorsOf } from "../core/node-questions.js";
import {
  asBlockId,
  mapNestedBuffers,
  mapTerminatorUses,
  type IrBlock,
  type IrFunction,
  type IrInstr,
  type IrTerminator,
  type IrValueId,
} from "../core/nodes.js";
import { NONE, type PackedFunction } from "./packed-function.js";

/** The function with all changes. The columns are a reading of it from then on. */
export function unpackFunction(packed: PackedFunction): IrFunction {
  const { fn } = packed;
  const blocks = packed.blockSources.map((_, place) => blockOf(packed, place));
  if (blocks.length === fn.blocks.length && blocks.every((block, place) => block === fn.blocks[place])) return fn;
  return (packed.fn = { ...fn, blocks, valueCount: packed.valueCount });
}

/** The instruction as an object with the operands it has now. What its buffers hold may be old. */
export function headOf(packed: PackedFunction, instr: number): IrInstr {
  let use = packed.uses[instr]!;
  return mapDirectUses(packed.sources[instr]!, () => packed.operands[use++] as IrValueId);
}

/** The instruction as an object. */
export function objectOf(packed: PackedFunction, instr: number): IrInstr {
  const source = packed.sources[instr]!;
  const renamed = headOf(packed, instr);
  let buffer = packed.buffers[instr]!;
  const filled = packed.bufferCount[instr]
    ? mapNestedBuffers(renamed, (nested) => listOf(packed, packed.firsts[buffer++]!, nested))
    : renamed;
  const result = packed.result[instr]!;
  const object = (filled.result ?? NONE) === result ? filled : ({ ...filled, result } as IrInstr);
  if (object === source) return source;
  packed.parts.remember(object, packed.part[instr]!);
  return (packed.sources[instr] = object);
}

function blockOf(packed: PackedFunction, place: number): IrBlock {
  const source = packed.blockSources[place]!;
  const instrs = listOf(packed, packed.blockFirst[place]!, source.instrs);
  const terminator = (packed.terminators[place] = terminatorOf(packed, place));
  if (instrs === source.instrs && terminator === source.terminator && source.id === place) return source;
  return (packed.blockSources[place] = { ...source, id: asBlockId(place), instrs, terminator });
}

function terminatorOf(packed: PackedFunction, block: number): IrTerminator {
  let use = packed.blockUses[block]!;
  const renamed = mapTerminatorUses(packed.terminators[block]!, () => packed.operands[use++] as IrValueId);
  const targets = packed.targetsOf(block);
  if (successorsOf(renamed).every(({ target }, index) => target === targets[index])) return renamed;
  const target = asBlockId(targets[0]!);
  if (renamed.kind === "br") return { ...renamed, branch: { ...renamed.branch, target } };
  if (renamed.kind !== "br_if") return renamed;
  const { ifTrue, ifFalse } = renamed;
  return { ...renamed, ifTrue: { ...ifTrue, target }, ifFalse: { ...ifFalse, target: asBlockId(targets[1]!) } };
}

/** The buffer from `first` on; `before` itself if it holds the same instructions. */
function listOf(packed: PackedFunction, first: number, before: readonly IrInstr[]): readonly IrInstr[] {
  const list: IrInstr[] = [];
  for (let instr = first; instr !== NONE; instr = packed.next[instr]!) list.push(objectOf(packed, instr));
  return list.length === before.length && list.every((instr, index) => instr === before[index]) ? before : list;
}
