// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9853) Changes that several passes make to a packed function. */
import type { AllocSiteRegistry } from "../analysis/alloc-registry.js";
import { asAllocSiteId, type IrInstr, type IrValueId } from "../core/nodes.js";
import { BufferWriter, readOperands } from "./buffer-writer.js";
import { NONE, type PackedFunction } from "./packed-function.js";

/** `instr` and all inside of it are gone. The caller takes it out of its buffer. */
export function dropInstruction(packed: PackedFunction, instr: number, registry: AllocSiteRegistry | undefined): void {
  const alloc = packed.alloc[instr]!;
  if (alloc !== NONE) registry?.retire(asAllocSiteId(alloc));
  packed.part[instr] = NONE;
  packed.forEachBuffer(instr, (first) => dropBuffer(packed, first, registry));
}

/** All instructions of the buffer that starts with `first` are gone. */
export function dropBuffer(packed: PackedFunction, first: number, registry: AllocSiteRegistry | undefined): void {
  for (let instr = first; instr !== NONE; instr = packed.next[instr]!) dropInstruction(packed, instr, registry);
}

/** Puts `object`, which has the same result and no buffers, in the place of `instr`. */
export function replaceInstruction(packed: PackedFunction, instr: number, object: IrInstr): void {
  packed.alloc[instr] = object.alloc ?? NONE;
  packed.bufferCount[instr] = 0;
  readOperands(packed, instr, object);
  recastInstruction(packed, instr, object);
}

/** All that `instr` says beside its operands, its buffers and its identity is what `object` says from now on. */
export function recastInstruction(packed: PackedFunction, instr: number, object: IrInstr): void {
  packed.part[instr] = packed.parts.numberOf(object);
  packed.sources[instr] = object;
}

/** `instr`, which has no buffers, once more for another result. The copy stands in no buffer yet and has no allocation. */
export function copyInstruction(packed: PackedFunction, instr: number, result: number): number {
  const { alloc, ...source } = packed.sources[instr]!;
  const copy = packed.addInstruction(packed.part[instr]!, result, NONE, source as IrInstr);
  packed.forEachOperand(instr, (value) => packed.addOperand(value));
  packed.useCount[copy] = packed.useCount[instr]!;
  return copy;
}

/**
 * Rewrites every buffer. `rewrite` adds to `out` what an instruction becomes: nothing, itself or others. The buffers
 * inside of it already are rewritten. One that is gone for good it hands to `dropInstruction` itself.
 */
export function rewriteInstructions(packed: PackedFunction, rewrite: (instr: number, out: BufferWriter) => void): void {
  for (let block = 0; block < packed.blockCount; block++)
    packed.blockFirst[block] = rewriteBuffer(packed, packed.blockFirst[block]!, rewrite).first;
}

/** Rewrites the buffer that starts with `first`, and answers what the new one is written with, to go on at its end. */
export function rewriteBuffer(
  packed: PackedFunction,
  first: number,
  rewrite: (instr: number, out: BufferWriter) => void,
): BufferWriter {
  const out = new BufferWriter(packed);
  for (let instr = first; instr !== NONE; ) {
    const following = packed.next[instr]!;
    if (packed.bufferCount[instr]) packed.mapBuffers(instr, (nested) => rewriteBuffer(packed, nested, rewrite).first);
    rewrite(instr, out);
    instr = following;
  }
  return out;
}

/** Leaves out the blocks that `stays` refuses. Those that stay must not lead to one of them. */
export function keepBlocks(packed: PackedFunction, stays: (block: number) => boolean): void {
  const kept = Array.from({ length: packed.blockCount }, (_, block) => block).filter(stays);
  const places = new Map(kept.map((block, place) => [block, place]));
  for (const block of kept) {
    const targets = packed.targetsOf(block);
    targets.forEach((target, index) => {
      const place = places.get(target);
      if (place === undefined) throw new Error(`ir/passes: branch to missing block ${target} in ${packed.fn.name}`);
      targets[index] = place;
    });
  }
  packed.selectBlocks(kept);
}

/** Links the buffer from `second` on behind the one from `first` on, and answers where the two start. */
export function join(packed: PackedFunction, first: number, second: number): number {
  if (first === NONE) return second;
  packed.next[packed.lastOf(first)] = second;
  return first;
}

/** Puts `rename[value]` in the place of each operand from `start` on that has one. Answers whether there was any. */
export function renameOperands(
  { operands }: PackedFunction,
  start: number,
  count: number,
  rename: ReadonlyMap<number, number>,
): boolean {
  if (rename.size === 0) return false;
  let changed = false;
  for (let use = start; use < start + count; use++) {
    const value = rename.get(operands[use]!);
    if (value === undefined) continue;
    operands[use] = value;
    changed = true;
  }
  return changed;
}
