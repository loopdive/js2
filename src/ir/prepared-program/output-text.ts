// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9375) An observable string need not influence an optimization. Prove that its only use
// is to build text for an output operation, both before and after the whole-program passes.

import { IR_ASYNC_CONSOLE_LOG_STRING_FN } from "../core/async-callables.js";
import { calledIntrinsic } from "../core/node-questions.js";
import { forEachInstrDeep, directUses, type IrFunction, type IrInstr, type IrInstrStringConst } from "../core/nodes.js";

export interface OutputText {
  readonly literal: IrInstrStringConst;
  readonly position: number;
}

/** Follow a single value through the straight-line end of a void function. Slot writes
 * and reads must pair up. Every consuming instruction has to account for the previous
 * value exactly once. No values can escape in a return, a branch, or a later call. */
function reachesOutput(body: readonly IrInstr[], position: number): boolean {
  const values = new Set([body[position]!.result]);
  const slots = new Set<number>();
  let current = body[position]!.result;
  let slot: number | undefined;
  let printed = false;
  for (let i = position + 1; i < body.length; i++) {
    const op = body[i]!;
    if (op.kind === "slot.read") {
      if (!slots.has(op.slotIndex)) continue;
      if (slot !== op.slotIndex || op.result === null) return false;
      current = op.result;
      values.add(current);
      slot = undefined;
      continue;
    }
    const output = calledIntrinsic(op) === IR_ASYNC_CONSOLE_LOG_STRING_FN;
    if (
      !output &&
      op.kind !== "slot.write" &&
      op.kind !== "coerce.to_externref" &&
      op.kind !== "string.const" &&
      !(op.kind === "string.concat" && op.concatMode === "immutable") &&
      !(op.kind === "intrinsic" && (op.id === "js.value.as_string" || op.id === "js.value.undefined"))
    )
      return false;
    const uses = directUses(op).filter((value) => values.has(value));
    if (!uses.length) {
      if (op.kind === "slot.write" && slots.has(op.slotIndex)) return false;
      continue;
    }
    if (uses.length !== 1 || uses[0] !== current) return false;
    if (op.kind === "slot.write") {
      slot = op.slotIndex;
      slots.add(slot);
      current = null;
    } else if (output) {
      if (op.result !== null) return false;
      printed = true;
      current = null;
    } else {
      if (op.result === null) return false;
      current = op.result;
      values.add(current);
    }
  }
  return printed;
}

export function outputTexts(fn: IrFunction): OutputText[] {
  const block = fn.blocks[0];
  if (!block || fn.blocks.length !== 1 || block.terminator.kind !== "return" || block.terminator.values.length)
    return [];
  const found: OutputText[] = [];
  const body = block.instrs;
  for (let i = body.length - 1; i >= Math.max(0, body.length - 64); i--) {
    const op = body[i]!;
    if (
      op.kind === "string.const" &&
      !op.message &&
      !op.storage &&
      op.alloc !== undefined &&
      op.result !== null &&
      op.value.length <= 1024 &&
      op.value.length > 0 &&
      reachesOutput(body, i)
    )
      found.push({ literal: op, position: i });
  }
  return found;
}

export function withText(fn: IrFunction, { position, literal }: OutputText, value: string): IrFunction {
  const block = fn.blocks[0]!;
  const instrs = block.instrs.slice();
  instrs[position] = { ...literal, value };
  return { ...fn, blocks: [{ ...block, instrs }] };
}

// A site must have survived once, without merging it with a neighbouring constant
// or copying it into another body. A new spelling must not turn it into a duplicate.
export function isolated(functions: readonly IrFunction[], sites: Set<IrInstrStringConst>, words: Set<string>) {
  const remaining = new Set(sites);
  const ids = new Set([...sites].map((site) => site.alloc));
  let valid = true;
  const check = (op: IrInstr) => {
    if (op.kind !== "string.const" || remaining.delete(op)) return;
    if (ids.has(op.alloc) || words.has(op.value)) valid = false;
  };
  for (const fn of functions) for (const block of fn.blocks) for (const op of block.instrs) forEachInstrDeep(op, check);
  return valid && !remaining.size;
}
