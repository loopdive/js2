// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// CFG simplification for the middle-end IR — part of Phase 3a (#1167a).
//
// After constant-fold + dead-code, a function may contain trivially-linked
// basic blocks:
//
//   - Block A ends with `br bb_B` and B has only A as predecessor →
//     merge A's instrs + B's instrs into one block, drop B, adopt B's
//     terminator as the merged block's terminator.
//
// This matters because `lower.ts:218-265` reconstructs structured Wasm
// control flow from the IR's basic blocks. Leftover empty blocks or
// single-successor chains from CF + DCE produce redundant `if/else`
// wrappers in the emitted WAT. Merging them keeps the lowerer's shape
// assumptions intact.
//
// A single pass performs one merge per block (the first eligible one it
// finds). The caller (`clean-up.ts`) repeats its round while blocks go
// away, so chained merges (A → B → C) converge in a few rounds.

import type { IrBlock, IrFunction } from "../nodes.js";
import { rawPredecessorCounts } from "../analysis/dominance.js";
import { withOnlyBlocks } from "./renumber-blocks.js";

/**
 * Merge trivially-linked blocks. Returns the same reference when no
 * changes are made.
 *
 * Pre-conditions (enforced upstream by the CF + DCE pipeline):
 *   - `func.blocks[i].id === i` (enforced by verify.ts:41-45).
 *   - Unreachable blocks have already been removed by DCE.
 *
 * Merge rule: a block A whose terminator is `br(B)` may absorb B if:
 *   (a) B has exactly one predecessor (A itself);
 *   (b) A != B (no self-loop);
 *   (c) B is not the entry block (blocks[0] must stay at index 0);
 *   (d) B has no block args (merging would require arg substitution,
 *       which Phase 3a leaves to a future pass — from-ast.ts and CF
 *       never introduce block args, so this is a safety guard rather
 *       than a real restriction).
 */
export function simplifyCFG(fn: IrFunction): IrFunction {
  // #1586 alloc-site discipline: this pass only moves/merges whole blocks and
  // rewrites terminator targets — it never creates, fuses, or deletes a
  // value-creating instr. Therefore it needs no AllocSiteRegistry interaction
  // (no preserve/alias/retire). If a future edit makes this pass drop or fuse
  // instrs, it must thread the registry and follow the three rules.
  // #4418 — the raw predecessor-edge multiset is the shared helper in
  // analysis/dominance.ts now (it, not the deduped dominance pred lists, is
  // what the single-predecessor merge rule is defined over).
  const predCount = rawPredecessorCounts(fn);

  // Find the first eligible merge.
  for (let i = 0; i < fn.blocks.length; i++) {
    const block = fn.blocks[i]!;
    const t = block.terminator;
    if (t.kind !== "br") continue;
    const targetId = t.branch.target as number;
    if (targetId === i) continue; // self-loop — don't merge into self
    if (targetId === 0) continue; // entry must stay at index 0
    if (predCount[targetId] !== 1) continue;
    const target = fn.blocks[targetId];
    if (!target) continue;
    if (target.blockArgs.length > 0) continue; // see header
    if (t.branch.args.length > 0) continue; // paired with above — defensive

    return mergeAt(fn, i, targetId);
  }

  return fn;
}

// ---------------------------------------------------------------------------
// Merge execution
// ---------------------------------------------------------------------------

/**
 * Merge `blocks[targetId]` into `blocks[sourceId]`: the source's instructions, then the target's, and the target's
 * terminator.
 */
function mergeAt(fn: IrFunction, sourceId: number, targetId: number): IrFunction {
  const source = fn.blocks[sourceId]!;
  const target = fn.blocks[targetId]!;
  const merged: IrBlock = {
    ...source,
    instrs: [...source.instrs, ...target.instrs],
    terminator: target.terminator,
  };
  return withOnlyBlocks(
    fn,
    fn.blocks.filter((block) => block !== target).map((block) => (block === source ? merged : block)),
  );
}
