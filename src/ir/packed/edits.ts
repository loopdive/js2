// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9853) Changes that several passes make to a packed function. */
import type { AllocSiteRegistry } from "../analysis/alloc-registry.js";
import { asAllocSiteId, type IrFunction, type IrInstr, type IrValueId } from "../core/nodes.js";
import { BufferWriter, readInstruction, readOperands } from "./buffer-writer.js";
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

/** Puts `object`, which has no buffers, in the place of `instr`. */
export function replaceInstruction(packed: PackedFunction, instr: number, object: IrInstr): void {
  packed.bufferCount[instr] = 0;
  changeInstruction(packed, instr, object);
}

/**
 * `instr` is what `object` says from now on. It keeps its buffers, so `object` has as many, whatever they hold.
 */
export function changeInstruction(packed: PackedFunction, instr: number, object: IrInstr): void {
  packed.setResult(instr, object.result ?? NONE);
  packed.alloc[instr] = object.alloc ?? NONE;
  readOperands(packed, instr, object);
  recastInstruction(packed, instr, object);
}

/** All that `instr` says beside its operands, its buffers and its identity is what `object` says from now on. */
export function recastInstruction(packed: PackedFunction, instr: number, object: IrInstr): void {
  packed.part[instr] = packed.parts.numberOf(object);
  packed.sources[instr] = object;
}

/** A row for `object`, whose nested buffers are those that start with `firsts`. */
export function addAround(packed: PackedFunction, object: IrInstr, ...firsts: readonly number[]): number {
  const instr = readInstruction(packed, object);
  packed.firsts.set(firsts, packed.buffers[instr]!);
  return instr;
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

/** Gives `instr` an empty buffer in front of those it has. */
export function addBufferInFront(packed: PackedFunction, instr: number): void {
  const count = packed.bufferCount[instr]!;
  const old = packed.buffers[instr]!;
  const start = packed.addBuffers(count + 1);
  packed.firsts.copyWithin(start + 1, old, old + count);
  packed.buffers[instr] = start;
  packed.bufferCount[instr] = count + 1;
}

/** Adds `objects`, and what is inside of them, at the end of the nested buffer that `packed.firsts` has at `buffer`. */
export function appendTo(packed: PackedFunction, buffer: number, objects: readonly IrInstr[]): void {
  const out = new BufferWriter(packed, packed.firsts[buffer]!);
  for (const object of objects) out.push(object);
  packed.firsts[buffer] = out.first;
}

/** Puts in front of each instruction, by the object it was read from, what `added` has for it. */
export function insertInFront(packed: PackedFunction, added: ReadonlyMap<IrInstr, readonly IrInstr[]>): void {
  rewriteInstructions(packed, (instr, out) => {
    for (const object of added.get(packed.sources[instr]!) ?? []) out.push(object);
    out.add(instr);
  });
}

/** What the function has beside its blocks. */
export function changeFunction(packed: PackedFunction, change: Pick<IrFunction, "slots" | "asyncPlan">): void {
  packed.fn = { ...packed.fn, ...change };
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

/** For names that may lead to others: where each leads in the end. */
export function followed(rename: ReadonlyMap<number, number>): ReadonlyMap<number, number> {
  const ends = new Map<number, number>();
  for (const from of rename.keys()) {
    let to = from;
    for (let next = rename.get(to); next !== undefined; next = rename.get(to)) to = next;
    ends.set(from, to);
  }
  return ends;
}

/** The same for the operands of every instruction and of every terminator. */
export function renameEverywhere(packed: PackedFunction, rename: ReadonlyMap<number, number>): void {
  if (rename.size === 0) return;
  for (const instr of packed.inOrder()) renameOperands(packed, packed.uses[instr]!, packed.useCount[instr]!, rename);
  for (let block = 0; block < packed.blockCount; block++)
    renameOperands(packed, packed.blockUses[block]!, packed.blockUseCount[block]!, rename);
}
