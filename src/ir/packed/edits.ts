// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9853) Changes that several passes make to a packed function. */
import type { AllocSiteRegistry } from "../analysis/alloc-registry.js";
import { asAllocSiteId, type IrInstr, type IrSlotDef } from "../core/nodes.js";
import { BufferWriter } from "./buffer-writer.js";
import { NONE, type PackedFunction } from "./packed-function.js";
import { readBuffer, readInstruction, readOperands } from "./read-function.js";

/** `instr` and all inside of it are gone. The caller takes it out of its buffer. */
export function dropInstruction(packed: PackedFunction, instr: number, registry: AllocSiteRegistry | undefined): void {
  const alloc = packed.alloc[instr]!;
  if (alloc !== NONE) registry?.retire(asAllocSiteId(alloc));
  packed.part[instr] = NONE;
  const start = packed.buffers[instr]!;
  const end = start + packed.bufferCount[instr]!;
  for (let buffer = start; buffer < end; buffer++) dropBuffer(packed, packed.firsts[buffer]!, registry);
}

/** All instructions of the buffer that starts with `first` are gone. */
export function dropBuffer(packed: PackedFunction, first: number, registry: AllocSiteRegistry | undefined): void {
  for (let instr = first; instr !== NONE; instr = packed.next[instr]!) dropInstruction(packed, instr, registry);
}

/** Puts `object`, which has no operands and no buffers, in the place of `instr`. */
export function replaceInstruction(packed: PackedFunction, instr: number, object: IrInstr): void {
  packed.bufferCount[instr] = 0;
  changeInstruction(packed, instr, object);
}

/** `instr` is what `object` says from now on. It keeps its buffers, so `object` has as many, whatever they hold. */
export function changeInstruction(packed: PackedFunction, instr: number, object: IrInstr): void {
  packed.part[instr] = packed.parts.numberOf(object);
  packed.setResult(instr, object.result ?? NONE);
  packed.alloc[instr] = object.alloc ?? NONE;
  readOperands(packed, instr, object);
  packed.sources[instr] = object;
}

/** The buffers inside of `instr` are those that start with `firsts` from now on. */
export function setBuffers(packed: PackedFunction, instr: number, firsts: readonly number[]): void {
  const start = packed.addBuffers(firsts.length);
  packed.firsts.set(firsts, start);
  packed.buffers[instr] = start;
  packed.bufferCount[instr] = firsts.length;
}

/** Adds `objects`, and what is inside of them, at the end of the nested buffer that `packed.firsts` has at `buffer`. */
export function appendTo(packed: PackedFunction, buffer: number, objects: readonly IrInstr[]): void {
  const first = join(packed, packed.firsts[buffer]!, readBuffer(packed, objects));
  packed.firsts[buffer] = first;
}

/** Puts in front of each instruction, by the object it was read from, what `added` has for it. */
export function insertInFront(packed: PackedFunction, added: ReadonlyMap<IrInstr, readonly IrInstr[]>): void {
  rewriteInstructions(packed, (instr, out) => {
    for (const object of added.get(packed.sources[instr]!) ?? []) out.add(readInstruction(packed, object));
    out.add(instr);
  });
}

/** The variables of the function from now on. */
export function setSlots(packed: PackedFunction, slots: readonly IrSlotDef[] | undefined): void {
  packed.fn = { ...packed.fn, slots };
}

/** `instr`, which has no buffers, once more for another result. The copy stands in no buffer yet. */
export function copyInstruction(packed: PackedFunction, instr: number, result: number): number {
  const copy = packed.addInstruction(packed.part[instr]!, result, NONE, packed.sources[instr]!);
  packed.forEachOperand(instr, (value) => packed.addOperand(value));
  packed.useCount[copy] = packed.useCount[instr]!;
  return copy;
}

/**
 * Rewrites every buffer. `rewrite` adds to `out` what an instruction becomes: nothing, itself or others. The buffers
 * inside of it already are rewritten.
 */
export function rewriteInstructions(packed: PackedFunction, rewrite: (instr: number, out: BufferWriter) => void): void {
  const buffer = (first: number): number => {
    const out = new BufferWriter(packed);
    for (let instr = first; instr !== NONE; ) {
      const following = packed.next[instr]!;
      if (packed.bufferCount[instr]) packed.mapBuffers(instr, buffer);
      rewrite(instr, out);
      instr = following;
    }
    return out.first;
  };
  for (let block = 0; block < packed.blockCount; block++) {
    const first = buffer(packed.blockFirst[block]!);
    packed.blockFirst[block] = first;
  }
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

/** The last instruction of the buffer that starts with `first`; `NONE` if it is empty. */
export function lastOf({ next }: PackedFunction, first: number): number {
  let last = first;
  for (let instr = first; instr !== NONE; instr = next[instr]!) last = instr;
  return last;
}

/** Links the buffer from `second` on behind the one from `first` on, and answers where the two start. */
export function join(packed: PackedFunction, first: number, second: number): number {
  if (first === NONE) return second;
  packed.next[lastOf(packed, first)] = second;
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
