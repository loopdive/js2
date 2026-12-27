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
// A single pass performs one merge, the first eligible one it finds. The
// caller (`clean-up.ts`) repeats its round while blocks go away, so chained
// merges (A → B → C) take a round each.

import { edgesInto } from "../analysis/dominance.js";
import type { IrFunction } from "../nodes.js";
import { join, keepBlocks } from "../packed/edits.js";
import { onPacked } from "../packed/reading.js";
import type { PackedFunction } from "../packed/packed-function.js";

/** `fn` with two trivially linked blocks as one. The same reference when there are none. */
export const simplifyCFG = (fn: IrFunction): IrFunction => onPacked(fn, joinBlocks);

/**
 * Joins the first two trivially linked blocks, and answers whether there were any.
 *
 * Pre-conditions (enforced upstream by the CF + DCE pipeline):
 *   - `func.blocks[i].id === i` (enforced by verify.ts:41-45).
 *   - Unreachable blocks have already been removed by DCE.
 *
 * Merge rule: a block A whose terminator is `br(B)` may absorb B if:
 *   (a) B has exactly one predecessor (A itself), over all blocks, and a
 *       `br_if` with both arms on B counts twice;
 *   (b) A != B (no self-loop);
 *   (c) B is not the entry block (blocks[0] must stay at index 0);
 *   (d) B has no block args (merging would require arg substitution,
 *       which Phase 3a leaves to a future pass — from-ast.ts and CF
 *       never introduce block args, so this is a safety guard rather
 *       than a real restriction).
 *
 * It only moves whole blocks and never creates, fuses or deletes a value-creating instruction, so it owes the
 * allocation registry nothing (#1586).
 */
export function joinBlocks(packed: PackedFunction): boolean {
  const predecessors = edgesInto(packed.successors());
  for (let block = 0; block < packed.blockCount; block++) {
    const target = packed.targetsOf(block)[0];
    if (packed.terminators[block]!.kind !== "br" || !target || target === block || predecessors[target] !== 1) continue;
    if (packed.blockSources[target]!.blockArgs.length > 0 || packed.blockUseCount[block]! > 0) continue;
    packed.blockFirst[block] = join(packed, packed.blockFirst[block]!, packed.blockFirst[target]!);
    endAs(packed, block, target);
    keepBlocks(packed, (other) => other !== target);
    return true;
  }
  return false;
}

/** `block` goes on as `other` does. */
function endAs(packed: PackedFunction, block: number, other: number): void {
  for (const column of [packed.blockUses, packed.blockUseCount, packed.blockTargets, packed.blockTargetCount])
    column[block] = column[other]!;
  packed.terminators[block] = packed.terminators[other]!;
}
