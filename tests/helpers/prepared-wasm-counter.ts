// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { Instr, WasmModule } from "../../src/ir/types.js";
import { walkInstructionDag } from "../../src/wasm/model/instruction-walk.js";

/** Increment an exported counter on a diagnostic copy of a closed Prepared module. */
export function counter(mod: WasmModule, name: string): Instr[] {
  if (mod.imports.some((entry) => entry.desc.kind === "global")) throw new Error("Expected no imported globals");
  const index = mod.globals.length;
  mod.globals.push({ name, type: { kind: "i32" }, mutable: true, init: [{ op: "i32.const", value: 0 }] });
  mod.exports.push({ name, desc: { kind: "global", index } });
  return [{ op: "global.get", index }, { op: "i32.const", value: 1 }, { op: "i32.add" }, { op: "global.set", index }];
}

// Empty-result probes branch over their continuation after saving the result.
// Method tags reject on inequality. Hinted cells reject on a failed key match.
function savedProof(ops: Instr[]) {
  for (const [i, op] of ops.entries()) {
    if (
      op.op === "i32.ne" &&
      ops[i - 1]?.op === "i32.const" &&
      ops[i - 2]?.op === "struct.get" &&
      ops[i - 3]?.op === "ref.cast" &&
      ops[i + 1]?.op === "br_if"
    )
      return { kind: "identity", index: i, miss: 1 } as const;
    if (
      op.op === "ref.eq" &&
      ops[i - 1]?.op === "ref.cast" &&
      ops[i - 2]?.op === "local.get" &&
      ops[i - 3]?.op === "struct.get" &&
      ops[i + 1]?.op === "i32.eqz" &&
      ops[i + 2]?.op === "br_if"
    )
      return { kind: "slot", index: i, miss: 0 } as const;
  }
}

// Perturb only the comparison result. Leave evaluated operands and the
// recovery path intact so the caller can verify observable effects.
export function instrumentCursorProofs(mod: WasmModule, body: Instr[], forceMiss: boolean) {
  const resolved = { identity: counter(mod, "identity"), slot: counter(mod, "slot") };
  const recovered = { identity: counter(mod, "identityMiss"), slot: counter(mod, "slotMiss") };
  walkInstructionDag(body, (op) => {
    if (op.op !== "block") return;
    const fast = op.body[0];
    const exit = fast?.op === "block" ? fast.body.at(-1) : undefined;
    if (fast?.op !== "block" || exit?.op !== "br" || exit.depth !== 1) return;
    const proof =
      op.blockType.kind === "empty"
        ? savedProof(fast.body)
        : op.blockType.kind === "val" && op.body.at(-1)?.op === "call"
          ? {
              kind: op.blockType.type.kind === "i32" ? ("identity" as const) : ("slot" as const),
              index: fast.body.findIndex((step) => step.op === "ref.eq"),
              miss: 0,
            }
          : undefined;
    if (!proof || proof.index < 0) return;
    const { kind, index, miss } = proof;
    if (forceMiss) fast.body.splice(index + 1, 0, { op: "drop" }, { op: "i32.const", value: miss });
    fast.body.splice(-1, 0, ...resolved[kind]);
    op.body.splice(1, 0, ...recovered[kind]);
  });
}
