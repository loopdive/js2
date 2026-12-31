// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { type AnyInstr, rewriteChildren, walkChildren } from "./instruction-walk.js";
import type { NeutralInstr } from "./neutral-instructions.js";

/**
 * A copy of `body` that stands in one block more than before, with its branches to the same places.
 * `own` counts the blocks between the new one and `body`.
 */
export function oneBlockDeeper<I extends AnyInstr>(body: readonly I[], own = 0): I[] {
  const target = (label: number): number => (label < own ? label : label + 1);
  const moved = (instr: AnyInstr): AnyInstr => {
    switch (instr.op) {
      case "br":
      case "br_if":
      case "br_on_non_null":
      case "rethrow":
        return { ...instr, depth: target(instr.depth) };
      case "br_table":
        return { ...instr, targets: instr.targets.map(target), defaultDepth: target(instr.defaultDepth) };
      case "try_table":
        return { ...instr, catches: instr.catches.map((clause) => ({ ...clause, depth: target(clause.depth) })) };
      default:
        return instr;
    }
  };
  return body.map((instr) => rewriteChildren(moved(instr) as I, (children) => oneBlockDeeper(children, own + 1)));
}

/** Whether `op`, which stands in `depth` blocks, can go on behind them all other than by an exception, or may not say. */
export function leaves(op: AnyInstr, depth: number): boolean {
  switch (op.op) {
    case "br":
    case "br_if":
    case "br_on_non_null":
      return op.depth >= depth;
    case "br_table":
      return op.defaultDepth >= depth || op.targets.some((target) => target >= depth);
    case "return":
    case "return_call":
    case "return_call_indirect":
    case "function.tail_call":
    case "try_table":
    case "rethrow":
      return true;
    default:
      return false;
  }
}

/** Whether control can leave `arm` other than behind its last instruction, or by an exception. */
export function escaped(arm: NeutralInstr[]): boolean {
  const depths = new Map<NeutralInstr[], number>([[arm, 0]]);
  const pending = [arm];
  while (pending.length) {
    const ops = pending.pop()!;
    const depth = depths.get(ops)!;
    for (const op of ops) {
      if (leaves(op, depth)) return true;
      walkChildren(op, (child) => {
        if ((depths.get(child) ?? Infinity) > depth + 1) {
          depths.set(child, depth + 1);
          pending.push(child);
        }
      });
    }
  }
  return false;
}
