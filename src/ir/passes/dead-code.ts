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
import { BufferWriter } from "../packed/buffer-writer.js";
import { dropBuffer, dropInstruction, keepBlocks } from "../packed/edits.js";
import { Part } from "../packed/fixed-parts.js";
import { NONE, type PackedFunction } from "../packed/packed-function.js";
import { onPacked } from "../packed/reading.js";

/** `fn` without dead code. The same reference when there is none. */
export const deadCode = (fn: IrFunction, registry?: AllocSiteRegistry): IrFunction =>
  onPacked(fn, (packed) => dropDeadCode(packed, registry));

/** Whether `packed` had dead code. The registry hears of every allocation that goes (#1586). */
export function dropDeadCode(packed: PackedFunction, registry?: AllocSiteRegistry): boolean {
  const reachable = reachableBlocks(packed);
  const live = new LiveValues(packed, reachable);
  const sweep = new Sweep(packed, live, registry);
  let blocksStay = true;
  for (let block = 0; block < packed.blockCount; block++) {
    const first = packed.blockFirst[block]!;
    if (reachable[block]) packed.blockFirst[block] = sweep.buffer(first);
    else {
      dropBuffer(packed, first, registry);
      blocksStay = false;
    }
  }
  if (blocksStay) return sweep.changed;
  keepBlocks(packed, (block) => reachable[block] === 1);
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
    const { next, firsts } = packed;
    const out = new BufferWriter(packed);
    for (let instr = first; instr !== NONE; ) {
      const following = next[instr]!;
      if (this.live.stays(instr)) {
        const start = packed.buffers[instr]!;
        const end = start + packed.bufferCount[instr]!;
        for (let buffer = start; buffer < end; buffer++) firsts[buffer] = this.buffer(firsts[buffer]!);
        out.add(instr);
      } else {
        dropInstruction(packed, instr, this.registry);
        this.changed = true;
      }
      instr = following;
    }
    return out.first;
  }
}

/** 1 for each block that the entry leads to. */
function reachableBlocks(packed: PackedFunction): Uint8Array {
  const reachable = new Uint8Array(packed.blockCount);
  const queue = packed.blockCount > 0 ? [0] : [];
  for (let block = queue.pop(); block !== undefined; block = queue.pop()) {
    if (reachable[block]) continue;
    reachable[block] = 1;
    for (const target of packed.targetsOf(block)) if (target >= 0 && target < packed.blockCount) queue.push(target);
  }
  return reachable;
}

/** The values that something reads which stays. It runs once per round over every instruction, so it has plain loops. */
class LiveValues {
  readonly #live: Uint8Array;
  /** Whether an instruction or one inside of it has an effect. */
  readonly #hasEffect: Uint8Array;
  /** What nothing has asked for yet, by its result. */
  readonly #unread: Int32Array;
  /** The values whose definition is still to be asked for its operands. Each one is asked once, so that a chain of values
   *  costs its length and not its square (#9191). */
  readonly #pending: number[] = [];

  constructor(
    private readonly packed: PackedFunction,
    reachable: Uint8Array,
  ) {
    this.#live = new Uint8Array(packed.valueRange);
    this.#hasEffect = new Uint8Array(packed.instrCount);
    this.#unread = new Int32Array(packed.valueRange).fill(NONE);
    for (let block = 0; block < packed.blockCount; block++) {
      if (!reachable[block]) continue;
      this.#findEffects(packed.blockFirst[block]!);
      this.#use(packed.blockUses[block]!, packed.blockUseCount[block]!);
      this.#meet(packed.blockFirst[block]!);
    }
    this.#settle();
  }

  /** An instruction without a result stays even if it seems to do nothing, to be safe. */
  stays(instr: number): boolean {
    const result = this.packed.result[instr]!;
    return result === NONE || this.#hasEffect[instr] === 1 || this.#live[result] === 1;
  }

  #settle(): void {
    for (let value = this.#pending.pop(); value !== undefined; value = this.#pending.pop()) {
      const definition = this.#unread[value]!;
      if (definition !== NONE) this.#keep(definition);
    }
  }

  #findEffects(first: number): boolean {
    const { next, firsts, buffers, bufferCount } = this.packed;
    let any = false;
    for (let instr = first; instr !== NONE; instr = next[instr]!) {
      let has = (this.packed.flagsOf(instr) & Part.hasEffect) !== 0;
      const start = buffers[instr]!;
      const end = start + bufferCount[instr]!;
      for (let buffer = start; buffer < end; buffer++) has = this.#findEffects(firsts[buffer]!) || has;
      if (has) this.#hasEffect[instr] = 1;
      any ||= has;
    }
    return any;
  }

  /** An instruction inside a buffer answers for itself (#1922), but only once the one around it stays: what is dead
   *  keeps nothing alive, so everything dead goes in one call. */
  #meet(first: number): void {
    const { next, result } = this.packed;
    for (let instr = first; instr !== NONE; instr = next[instr]!) {
      if (this.stays(instr)) this.#keep(instr);
      else this.#unread[result[instr]!] = instr;
    }
  }

  #keep(instr: number): void {
    const { packed } = this;
    this.#use(packed.uses[instr]!, packed.useCount[instr]!);
    const start = packed.buffers[instr]!;
    const end = start + packed.bufferCount[instr]!;
    for (let buffer = start; buffer < end; buffer++) this.#meet(packed.firsts[buffer]!);
  }

  #use(start: number, count: number): void {
    const { operands } = this.packed;
    for (let use = start; use < start + count; use++) {
      const value = operands[use]!;
      if (this.#live[value]) continue;
      this.#live[value] = 1;
      this.#pending.push(value);
    }
  }
}
