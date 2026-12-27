// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Dead-code elimination for the middle-end IR — part of Phase 3a (#1167a).
//
// Two kinds of "dead":
//
//   1. Unreachable blocks — blocks never entered from the entry block via
//      the terminator graph. Constant-folded branches (CF rewriting
//      `br_if(const true, A, B)` → `br(A)`) leave B with no predecessors.
//      We drop every such block and renumber the remaining blocks so
//      `blocks[i].id === i` (verify.ts:41-45 invariant).
//   2. Dead values — SSA results produced by pure instructions that are
//      never referenced by any reachable instruction, terminator, or
//      side-effecting op. What is side-effecting, and so always live, is
//      `hasEffect` of its fixed part.
//
// Distinct from the backend `dead-elimination.ts` in `src/codegen/` which
// operates on Wasm imports / type definitions, not IR values.

import type { AllocSiteRegistry } from "../alloc-registry.js";
import type { IrFunction } from "../nodes.js";
import { Part } from "../packed/fixed-parts.js";
import { NONE, type PackedBlock, type PackedFunction } from "../packed/packed-function.js";
import { onPacked } from "../packed/on-packed.js";
import { dropInstruction, keepBlocks } from "../packed/edits.js";

/** `fn` without dead code. The same reference when there is none. */
export const deadCode = (fn: IrFunction, registry?: AllocSiteRegistry): IrFunction =>
  onPacked(fn, (packed) => dropDeadCode(packed, registry));

/** Whether `packed` had dead code. The registry hears of every allocation that goes (#1586). */
export function dropDeadCode(packed: PackedFunction, registry?: AllocSiteRegistry): boolean {
  const reachable = reachableBlocks(packed);
  const live = new LiveValues(packed);
  for (const block of packed.blocks) if (reachable.has(block)) live.addBlock(block.first, block.uses, block.useCount);
  live.settle();
  const sweep = new Sweep(packed, live, registry);
  for (const block of packed.blocks) {
    if (reachable.has(block)) block.first = sweep.buffer(block.first);
    else
      for (let instr = block.first; instr !== NONE; instr = packed.next.at[instr]!)
        dropInstruction(packed, instr, registry);
  }
  if (reachable.size === packed.blocks.length) return sweep.changed;
  keepBlocks(packed, (block) => reachable.has(block));
  return true;
}

/** Takes the dead instructions out of buffers. */
class Sweep {
  changed = false;

  constructor(
    private readonly packed: PackedFunction,
    private readonly live: LiveValues,
    private readonly registry: AllocSiteRegistry | undefined,
  ) {}

  /** Answers the first instruction that stays. */
  buffer(first: number): number {
    const { packed } = this;
    let head = NONE;
    let last = NONE;
    for (let instr = first; instr !== NONE; instr = packed.next.at[instr]!) {
      if (!this.live.stays(instr)) {
        dropInstruction(packed, instr, this.registry);
        this.changed = true;
        continue;
      }
      if (packed.bufferCount.at[instr]) packed.mapBuffers(instr, (nested) => this.buffer(nested));
      if (last === NONE) head = instr;
      else packed.next.at[last] = instr;
      last = instr;
    }
    if (last !== NONE) packed.next.at[last] = NONE;
    return head;
  }
}

function reachableBlocks({ blocks }: PackedFunction): ReadonlySet<PackedBlock> {
  const reachable = new Set<PackedBlock>();
  const queue = blocks.slice(0, 1);
  for (let block = queue.pop(); block; block = queue.pop()) {
    if (reachable.has(block)) continue;
    reachable.add(block);
    for (const target of block.targets) if (blocks[target]) queue.push(blocks[target]);
  }
  return reachable;
}

class LiveValues {
  readonly #live: Uint8Array;
  /** Whether an instruction or one inside of it has an effect. */
  readonly #hasEffect: Uint8Array;
  /** What nothing has asked for yet, by its result. */
  readonly #unread: Int32Array;
  /** The values whose definition is still to be asked for its operands. Each one is asked once, so that a chain of values
   *  costs its length and not its square (#9191). */
  readonly #pending: number[] = [];

  constructor(private readonly packed: PackedFunction) {
    this.#live = new Uint8Array(packed.valueRange);
    this.#hasEffect = new Uint8Array(packed.part.length);
    this.#unread = new Int32Array(packed.valueRange).fill(NONE);
    for (const { first } of packed.blocks) this.#findEffects(first);
  }

  /** An instruction without a result stays even if it seems to do nothing, to be safe. */
  stays(instr: number): boolean {
    const result = this.packed.result.at[instr]!;
    return result === NONE || this.#hasEffect[instr] === 1 || this.#live[result] === 1;
  }

  addBlock(first: number, uses: number, useCount: number): void {
    this.#use(uses, useCount);
    this.#meet(first);
  }

  settle(): void {
    for (let value = this.#pending.pop(); value !== undefined; value = this.#pending.pop()) {
      const definition = this.#unread[value]!;
      if (definition !== NONE) this.#keep(definition);
    }
  }

  #findEffects(first: number): boolean {
    const { packed } = this;
    let any = false;
    for (let instr = first; instr !== NONE; instr = packed.next.at[instr]!) {
      let has = (packed.flagsOf(instr) & Part.hasEffect) !== 0;
      if (packed.bufferCount.at[instr])
        packed.forEachBuffer(instr, (nested) => (has = this.#findEffects(nested) || has));
      if (has) this.#hasEffect[instr] = 1;
      any ||= has;
    }
    return any;
  }

  /** An instruction inside a buffer answers for itself (#1922), but only once the one around it stays: what is dead
   *  keeps nothing alive, so everything dead goes in one call. */
  #meet(first: number): void {
    for (let instr = first; instr !== NONE; instr = this.packed.next.at[instr]!) {
      if (this.stays(instr)) this.#keep(instr);
      else this.#unread[this.packed.result.at[instr]!] = instr;
    }
  }

  #keep(instr: number): void {
    const { packed } = this;
    this.#use(packed.uses.at[instr]!, packed.useCount.at[instr]!);
    if (packed.bufferCount.at[instr]) packed.forEachBuffer(instr, (nested) => this.#meet(nested));
  }

  #use(start: number, count: number): void {
    this.packed.forEachUse(start, count, (value) => {
      if (this.#live[value]) return;
      this.#live[value] = 1;
      this.#pending.push(value);
    });
  }
}
