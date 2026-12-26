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
//      `isSideEffecting` in the effect model.
//
// Distinct from the backend `dead-elimination.ts` in `src/codegen/` which
// operates on Wasm imports / type definitions, not IR values.

import {
  collectTerminatorUses,
  collectUses,
  flatMapArray,
  forEachNestedBuffer,
  mapNestedBuffers,
  type IrBlock,
  type IrFunction,
  type IrInstr,
  type IrValueId,
} from "../nodes.js";
import { successorsOf } from "../core/node-questions.js";
import type { AllocSiteRegistry } from "../alloc-registry.js";
import { retireAllocsIn } from "./alloc-discipline.js";
import { isSideEffecting, type IrEffects } from "../effects.js";
import { withOnlyBlocks } from "./renumber-blocks.js";

/**
 * Run dead-code elimination on an IR function. Returns the same reference
 * when no changes are made (so `cleanUp` can detect fixpoint via
 * reference equality).
 */
export function deadCode(fn: IrFunction, registry?: AllocSiteRegistry): IrFunction {
  const reachable = computeReachable(fn);
  // One `effectsOf` cache per run: a nested chain of value `if`s is classified once (#7359).
  const effects = new Map<IrInstr, IrEffects>();
  const live = computeLiveValues(fn, reachable, effects);

  // The registry hears of every allocation that goes, so that no later pass sees a stale id (#1586).
  const drop = (instr: IrInstr): readonly IrInstr[] => {
    retireAllocsIn(instr, registry);
    return [];
  };
  // Nested buffers too (#1925). The same array when nothing in it is dead.
  const withoutDead = (buffer: readonly IrInstr[]): readonly IrInstr[] =>
    flatMapArray(buffer, (instr) =>
      shouldKeep(instr, live, effects) ? mapNestedBuffers(instr, withoutDead) : drop(instr),
    );

  const blocks = flatMapArray(fn.blocks, (block): IrBlock | readonly IrBlock[] => {
    if (!reachable.has(block.id)) {
      block.instrs.forEach(drop);
      return [];
    }
    const instrs = withoutDead(block.instrs);
    return instrs === block.instrs ? block : { ...block, instrs };
  });
  return blocks === fn.blocks ? fn : withOnlyBlocks(fn, blocks);
}

// ---------------------------------------------------------------------------
// Reachability
// ---------------------------------------------------------------------------

function computeReachable(fn: IrFunction): Set<number> {
  const reachable = new Set<number>();
  const queue: number[] = [0];
  while (queue.length > 0) {
    const id = queue.pop()!;
    if (reachable.has(id)) continue;
    if (id < 0 || id >= fn.blocks.length) continue;
    reachable.add(id);
    const block = fn.blocks[id]!;
    for (const { target } of successorsOf(block.terminator)) queue.push(target);
  }
  return reachable;
}

// ---------------------------------------------------------------------------
// Liveness
// ---------------------------------------------------------------------------

function computeLiveValues(
  fn: IrFunction,
  reachable: ReadonlySet<number>,
  effects: Map<IrInstr, IrEffects>,
): Set<IrValueId> {
  const live = new Set<IrValueId>();
  // What nothing has asked for yet, by its result.
  const unread = new Map<IrValueId, IrInstr>();
  // The values whose definition is still to be asked for its operands. Each one is asked once, so that a chain of values
  // costs its length and not its square (#9191).
  const pending: IrValueId[] = [];
  const markLive = (value: IrValueId): void => {
    if (live.has(value)) return;
    live.add(value);
    pending.push(value);
  };
  // An instruction inside a buffer answers for itself (#1922), but only once the one around it stays: what is dead
  // keeps nothing alive, so everything dead goes in one call.
  const meet = (instr: IrInstr): void => {
    if (shouldKeep(instr, live, effects)) keep(instr);
    else unread.set(instr.result!, instr);
  };
  const keep = (instr: IrInstr): void => {
    collectUses(instr).forEach(markLive);
    forEachNestedBuffer(instr, (buffer) => buffer.forEach(meet));
  };

  for (const id of reachable) {
    const block = fn.blocks[id]!;
    collectTerminatorUses(block).forEach(markLive);
    block.instrs.forEach(meet);
  }
  for (let value = pending.pop(); value !== undefined; value = pending.pop()) {
    const def = unread.get(value);
    if (def) keep(def);
  }
  return live;
}

/** An instruction without a result stays even if it seems to do nothing, to be safe. */
const alwaysStays = (instr: IrInstr, effects: Map<IrInstr, IrEffects>): boolean =>
  instr.result === null || isSideEffecting(instr, effects);

const shouldKeep = (instr: IrInstr, live: ReadonlySet<IrValueId>, effects: Map<IrInstr, IrEffects>): boolean =>
  alwaysStays(instr, effects) || live.has(instr.result!);
