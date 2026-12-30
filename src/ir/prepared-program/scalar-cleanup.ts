// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9375) Prove a local fixed point before packing a body or encoding a question for the function store.
import { isNaNConstant } from "../analysis/operator-results.js";
import type { IrFunction, IrInstr } from "../core/nodes.js";
import { asConstant, type ProgramAnswers } from "../passes/constant-fold.js";
import { hasOnlyScalarOperations, singleScalarBlock } from "../program/dynamic-carrier-types.js";

/** Only stores, each consuming a different constant. Even equal literals of distinct kinds cannot be merged. */
function stores(instrs: readonly IrInstr[]): boolean {
  const kinds = new Set<string>();
  for (let i = 0; i < instrs.length; i += 2) {
    const value = instrs[i]!;
    const store = instrs[i + 1];
    if (
      value.kind !== "const" ||
      kinds.has(value.value.kind) ||
      store?.kind !== "global.set" ||
      store.value !== value.result
    )
      return false;
    kinds.add(value.value.kind);
  }
  return true;
}

/**
 * Each operand is consumed once and all results reach the return. There is no common expression and at
 * most one leaf other than a parameter. Thus no binary can have two constant operands. NaN alone could
 * decide an operator, and a call without a parameter could spend the program's evaluation budget.
 */
export function cleanScalarBody(fn: IrFunction, answers?: ProgramAnswers): IrFunction | undefined {
  if (fn.properTail || "asyncRuntime" in fn) return;
  // Retiring a function leaves its signature and a trap. No value can be
  // folded, merged or dropped and the single block has no successor to join.
  if (fn.blocks[0]?.terminator.kind === "unreachable")
    return singleScalarBlock(fn)?.instrs.length === 0 ? fn : undefined;
  if (!hasOnlyScalarOperations(fn)) return;
  const block = fn.blocks[0]!;
  const { instrs, terminator } = block;
  if (terminator.kind !== "return") return;
  if (!terminator.values.length) return stores(instrs) ? fn : undefined;
  const parameters = new Set(fn.params.map((param) => param.value));
  const live = new Set(parameters);
  let leaf: IrInstr | undefined;
  for (const instr of instrs) {
    if (instr.result === null) return;
    switch (instr.kind) {
      case "const":
      case "global.get":
        if (leaf || (instr.kind === "const" && isNaNConstant(instr.value))) return;
        leaf = instr;
        break;
      case "binary":
        if (!live.delete(instr.lhs) || !live.delete(instr.rhs)) return;
        break;
      case "call":
        if (!instr.args.some((arg) => parameters.has(arg)) || !instr.args.every((arg) => live.delete(arg))) return;
        break;
      default:
        return;
    }
    live.add(instr.result);
  }
  if (!terminator.values.every((value) => live.delete(value)) || live.size) return;
  if (!answers || leaf?.kind !== "global.get") return fn;
  const value = answers(leaf, () => undefined);
  if (!value) return fn;
  if (isNaNConstant(value)) return;
  const changed = instrs.slice();
  changed[instrs.indexOf(leaf)] = asConstant(leaf, value);
  return { ...fn, blocks: [{ ...block, instrs: changed }] };
}
