// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9602) Computes with an i32 where the program makes an f64 of it only to compare it or to make an i32 again. The
 * IR's own passes do that for the numbers they see (`narrow-integers.ts`); these come from the bodies of its operations,
 * such as the length of a string, a code unit or a small integer that a value holds.
 */
import { branchesTo } from "../../../wasm/model/branch-targets.js";
import { rewriteChildren } from "../../../wasm/model/instruction-walk.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { projectionRewriter } from "./closed-projection.js";
import { callOperands } from "./call-operands.js";

const COMPARISONS = {
  "f64.eq": "i32.eq",
  "f64.ne": "i32.ne",
  "f64.lt": "i32.lt_s",
  "f64.le": "i32.le_s",
  "f64.gt": "i32.gt_s",
  "f64.ge": "i32.ge_s",
} as const;

export function operateOnWords<M extends PhysicalModuleStorage<NeutralInstr>>(mod: M): M {
  const { operand } = callOperands(mod);
  const rewrite = projectionRewriter((ops, child) => {
    const out: NeutralInstr[] = [];
    for (const op of ops) {
      const last = out.length - 1;
      if (op.op === "i32.trunc_sat_f64_s") {
        const word = wordOf(out, last, "conversion");
        if (word) out.splice(last, 1, ...word);
        else out.push(op);
      } else if (op.op in COMPARISONS) {
        const left = operand(out, out.length, 2);
        const right = left !== undefined && wordOf(out, last, "comparison");
        const word = right && wordOf(out, left!, "comparison");
        if (right && word) {
          out.splice(last, 1, ...right);
          out.splice(left!, 1, ...word);
          out.push({ ...op, op: COMPARISONS[op.op as keyof typeof COMPARISONS] } as NeutralInstr);
        } else out.push(op);
      } else out.push(rewriteChildren(op, child));
    }
    return out;
  });
  return { ...mod, functions: mod.functions.map((fn) => ({ ...fn, body: rewrite(fn.body) })) };
}

/**
 * What stands for `ops[at]`, which leaves an f64, so that the same code leaves its i32: exactly, or for a `conversion`
 * what `i32.trunc_sat_f64_s` makes of it.
 */
function wordOf(
  ops: readonly NeutralInstr[],
  at: number,
  use: "comparison" | "conversion",
): readonly NeutralInstr[] | undefined {
  const op = ops[at];
  switch (op?.op) {
    case "f64.convert_i32_s":
      return [];
    case "f64.convert_i32_u":
      return ops[at - 1]?.op === "sequence.get_unsigned" ? [] : undefined;
    case "f64.const": {
      const word = saturated(op.value);
      return use === "conversion" || word === op.value ? [{ op: "i32.const", value: word }] : undefined;
    }
    case "if": {
      if (op.blockType.kind !== "val" || !op.else) return undefined;
      const [then, otherwise] = [op.then, op.else].map((arm) => {
        if (branchesTo(arm, 0)) return undefined;
        const word = wordOf(arm, arm.length - 1, use);
        return word && [...arm.slice(0, -1), ...word];
      });
      return then && otherwise
        ? [{ ...op, blockType: { kind: "val", type: { kind: "i32" } }, then, else: otherwise }]
        : undefined;
    }
    default:
      return undefined;
  }
}

const saturated = (value: number): number =>
  Number.isNaN(value) ? 0 : Math.trunc(Math.min(Math.max(value, -(2 ** 31)), 2 ** 31 - 1)) + 0;
