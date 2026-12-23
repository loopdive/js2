// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { Instr, WasmModule } from "../ir/types.js";
import { readEnv } from "../env.js";

/**
 * (#4134) `JS2WASM_EMIT_DUMP=1` writes one line per defined function (position, name, param+local frame size) to stderr
 * before encoding. A local-index breach is a mismatch between a body and its frame, so the actionable question is "which
 * function has a frame that index WOULD fit", answerable only against the whole table. Inert unless set.
 *
 * It also names functions that SHARE one body array. Bodies are assigned by reference from a FunctionContext, and a
 * body that is still being appended to by another context is one way a function ends up referencing locals its own frame
 * never declared.
 */
export function dumpFunctionFrames(mod: WasmModule, resolveParamCount: (typeIdx: number) => number): void {
  if (typeof process === "undefined" || !readEnv("JS2WASM_EMIT_DUMP")) return;
  const bodyOwners = new Map<Instr[], number[]>();
  for (const [position, f] of mod.functions.entries()) {
    bodyOwners.set(f.body, [...(bodyOwners.get(f.body) ?? []), position]);
  }
  for (const [, positions] of bodyOwners) {
    if (positions.length < 2) continue;
    const named = positions.map((p) => `${p}:${mod.functions[p]!.name}`).join(", ");
    process.stderr.write(`[js2:emit] SHARED BODY ARRAY across ${positions.length} functions: ${named}\n`);
  }
  const lines = mod.functions.map((f, position) => {
    const params = resolveParamCount(f.typeIdx);
    return `[js2:emit] ${position}\t${params >= 0 ? params + f.locals.length : "?"}\t${f.name}`;
  });
  process.stderr.write(`${lines.join("\n")}\n`);
}
