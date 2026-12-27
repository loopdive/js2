// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9853) Changes that several passes make to a packed function. */
import type { AllocSiteRegistry } from "../analysis/alloc-registry.js";
import { asAllocSiteId, type IrInstr, type IrValueId } from "../core/nodes.js";
import { BufferWriter, lastOf, readOperands } from "./buffer-writer.js";
import { NONE, type PackedFunction } from "./packed-function.js";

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
  for (let block = 0; block < packed.blockCount; block++) {
    const { first } = rewriteBuffer(packed, packed.blockFirst[block]!, rewrite);
    packed.blockFirst[block] = first;
  }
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

/** Gives both arms of `branch`, an `if`, the value that `valueFor` answers, which may compute it at the end of the arm. */
export function mapArmValues(
  packed: PackedFunction,
  branch: number,
  valueFor: (value: IrValueId, out: BufferWriter) => IrValueId,
): void {
  for (let arm = 0; arm < 2; arm++) {
    const use = packed.uses[branch]! + 1 + arm;
    const buffer = packed.buffers[branch]! + arm;
    const out = new BufferWriter(packed, packed.firsts[buffer]!);
    const value = valueFor(packed.operands[use]! as IrValueId, out);
    packed.operands[use] = value;
    packed.firsts[buffer] = out.first;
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

/** Links the buffer from `second` on behind the one from `first` on, and answers where the two start. */
export function join(packed: PackedFunction, first: number, second: number): number {
  if (first === NONE) return second;
  packed.next[lastOf(packed, first)] = second;
  return first;
}

/** Puts what `map` answers in the place of each operand of `instr`. Answers whether any changed. */
export const mapOperands = (packed: PackedFunction, instr: number, map: MapUse): boolean =>
  mapUses(packed, packed.uses[instr]!, packed.useCount[instr]!, map);

type MapUse = (value: IrValueId, index: number) => IrValueId;

/** The same for the `count` values from `start` on. `map` may add instructions, which can move the column. */
export function mapUses(packed: PackedFunction, start: number, count: number, map: MapUse): boolean {
  let changed = false;
  for (let index = 0; index < count; index++) {
    const before = packed.operands[start + index]! as IrValueId;
    const value = map(before, index);
    if (value === before) continue;
    packed.operands[start + index] = value;
    changed = true;
  }
  return changed;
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
