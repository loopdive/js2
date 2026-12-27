// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9853) Changes that several passes make to a packed function. */
import type { AllocSiteRegistry } from "../analysis/alloc-registry.js";
import { NONE, type PackedBlock, type PackedFunction } from "./packed-function.js";

/** `instr` and all inside of it are gone. The caller takes it out of its buffer. */
export function dropInstruction(packed: PackedFunction, instr: number, registry: AllocSiteRegistry | undefined): void {
  const { alloc } = packed.sourceOf(instr);
  if (alloc !== undefined) registry?.retire(alloc);
  packed.part.at[instr] = NONE;
  packed.forEachBuffer(instr, (first) => {
    for (let nested = first; nested !== NONE; nested = packed.next.at[nested]!)
      dropInstruction(packed, nested, registry);
  });
}

/** Leaves out the blocks that `stays` refuses. Those that stay must not lead to one of them. */
export function keepBlocks(packed: PackedFunction, stays: (block: PackedBlock) => boolean): void {
  const blocks = packed.blocks.filter(stays);
  const places = new Map(blocks.map((block, place) => [block, place]));
  for (const block of blocks) {
    block.targets = block.targets.map((target) => {
      const place = places.get(packed.blocks[target]!);
      if (place === undefined) throw new Error(`ir/passes: branch to missing block ${target} in ${packed.fn.name}`);
      return place;
    });
  }
  packed.blocks = blocks;
}

/** The last instruction of the buffer that starts with `first`; `NONE` if it is empty. */
export function lastOf({ next }: PackedFunction, first: number): number {
  let last = first;
  for (let instr = first; instr !== NONE; instr = next.at[instr]!) last = instr;
  return last;
}

/** Links the buffer from `second` on behind the one from `first` on, and answers where the two start. */
export function join(packed: PackedFunction, first: number, second: number): number {
  if (first === NONE) return second;
  packed.next.at[lastOf(packed, first)] = second;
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
    const value = rename.get(operands.at[use]!);
    if (value === undefined) continue;
    operands.at[use] = value;
    changed = true;
  }
  return changed;
}
