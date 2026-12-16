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

// Fail only the exact reference comparisons in a diagnostic copy. A displaced
// cell and an equal string with a different carrier both have local continuations.
export function instrumentCursorProofs(mod: WasmModule, body: Instr[], forceMiss: boolean) {
  const resolved = { identity: counter(mod, "identity"), slot: counter(mod, "slot") };
  const recovered = { identity: counter(mod, "identityMiss"), slot: counter(mod, "slotMiss") };
  walkInstructionDag(body, (op) => {
    if (op.op !== "block" || op.blockType.kind !== "val" || op.body.at(-1)?.op !== "call") return;
    const fast = op.body[0];
    if (fast?.op !== "block" || fast.body.at(-1)?.op !== "br") return;
    const eq = fast.body.findIndex((step) => step.op === "ref.eq");
    if (eq < 0) return;
    const kind = op.blockType.type.kind === "i32" ? "identity" : "slot";
    if (forceMiss) fast.body.splice(eq + 1, 0, { op: "drop" }, { op: "i32.const", value: 0 });
    fast.body.splice(-1, 0, ...resolved[kind]);
    op.body.splice(1, 0, ...recovered[kind]);
  });
}
