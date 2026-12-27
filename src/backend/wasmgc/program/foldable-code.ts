// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { leaves } from "../../../wasm/model/branch-targets.js";
import { isTailCall } from "../../../wasm/model/instruction-walk.js";
import type { ValType } from "../../../wasm/model/instructions.js";
import { ANY_OBJECT, COMPARABLE_OBJECT, type NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { CodeEntry, PackedCode } from "../../../wasm/physical/packed-code.js";

/** The first value of a local of `type`, if it has one that an instruction can write. */
export function zero(type: ValType): NeutralInstr | undefined {
  switch (type.kind) {
    case "i32":
      return { op: "i32.const", value: 0 };
    case "i64":
      return { op: "i64.const", value: 0n };
    case "f32":
      return { op: "f32.const", value: 0 };
    case "f64":
      return { op: "f64.const", value: 0 };
    case "eqref":
      return { op: "object.null", type: COMPARABLE_OBJECT };
    case "anyref":
      return { op: "object.null", type: ANY_OBJECT };
    case "externref":
      return { op: "value.null" };
    case "funcref":
      return { op: "function.null" };
    case "ref_null":
      return { op: "object.null", type: type.typeIdx };
    default:
      return;
  }
}

/**
 * Whether the body `list` can become a block in another function. It takes one from `budget` for each instruction, as
 * often as the block will have it.
 */
export function isFoldable(code: PackedCode, list: number, budget: { left: number }, depth = 0): boolean {
  if (depth > 100) return false;
  for (let row = code.start(list); row < code.end(list); row++) {
    if (--budget.left < 0) return false;
    if (code.is(row, "return")) continue;
    const op = code.shallow(row) as NeutralInstr;
    if (op.op === "end" || isTailCall(op) || leaves(op, depth)) return false;
    if (!code.nestedIn(row).every((inner) => isFoldable(code, inner, budget, depth + 1))) return false;
  }
  return true;
}

/**
 * A copy of a foldable body for a block in another function: `base` is added to its locals, and its returns leave the
 * block. Where `replace` answers true, it has written what comes in the place of a row. A list that is used twice stays
 * one list, unless a `return` in it needs another depth at each place.
 */
export function foldedBody(
  code: PackedCode,
  root: number,
  base: number,
  replace: (row: number, out: CodeEntry[]) => boolean,
): number {
  const returns = code.holding((row) => code.is(row, "return"));
  const copies = new Map<number, number>();
  const copyAt = (list: number, depth: number): number => {
    const known = copies.get(list);
    if (known !== undefined) return known;
    const out: CodeEntry[] = [];
    for (const row of code.rowsOf(list)) {
      if (code.is(row, "return")) out.push({ ...code.instruction(row), op: "br", depth } as NeutralInstr);
      else if (code.isLocalAccess(row)) out.push(withLocalFrom(code, row, base));
      else if (!replace(row, out)) out.push(code.withNested(row, (inner) => copyAt(inner, depth + 1)));
    }
    const copy = code.add(out);
    if (!returns(list)) copies.set(list, copy);
    return copy;
  };
  return copyAt(root, 0);
}

/** The access of a local in `row`, with `base` added to the number of the local. */
export const withLocalFrom = (code: PackedCode, row: number, base: number): CodeEntry =>
  code.isLocalAccess(row) ? { of: row, first: base + code.word(row, 0) } : row;
