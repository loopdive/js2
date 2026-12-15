// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { Instr, WasmModule } from "../../src/ir/types.js";

/** Increment an exported counter on a diagnostic copy of a closed Prepared module. */
export function counter(mod: WasmModule, name: string): Instr[] {
  if (mod.imports.some((entry) => entry.desc.kind === "global")) throw new Error("Expected no imported globals");
  const index = mod.globals.length;
  mod.globals.push({ name, type: { kind: "i32" }, mutable: true, init: [{ op: "i32.const", value: 0 }] });
  mod.exports.push({ name, desc: { kind: "global", index } });
  return [{ op: "global.get", index }, { op: "i32.const", value: 1 }, { op: "i32.add" }, { op: "global.set", index }];
}
