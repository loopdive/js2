// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#6985) wasm-opt inlines a function that has one caller. For the pieces of a program's start (`__module_init_chunk_*`)
// and the rare paths moved out of functions that undid the split, and -O4 took minutes for lodash-es.
// (#10382) The same rule folded the shared built-ins back into the realm dispatcher.
import { describe, expect, it } from "vitest";
import { emitBinary } from "../src/emit/binary.js";
import { readFunctionNames } from "../src/emit/name-section.js";
import { createEmptyModule } from "../src/ir/types.js";
import { optimizeBinaryAsync } from "../src/optimize.js";
import { resolveWasmOptPath } from "../src/wasm-opt-path.js";

describe.skipIf(!resolveWasmOptPath())("#6985: functions that wasm-opt must leave alone", () => {
  it("keeps outlined chunks and shared built-ins while inlining ordinary one-caller functions", async () => {
    const mod = createEmptyModule();
    const i32 = { kind: "i32" } as const;
    const input = { op: "local.get", index: 0 } as const;
    mod.types.push({ kind: "func", params: [i32], results: [i32] });
    const helpers = [
      ["__module_init_chunk_42", 5],
      ["__module_cold_chunk_word_3", 7],
      ["__module_other", 9],
      ["__realm_builtin:%Number.isFinite%", 11],
      ["__realm_builtin_caller", 13],
    ] as const;
    for (const [name, value] of helpers) {
      mod.functions.push({
        name,
        typeIdx: 0,
        exported: false,
        locals: [],
        body: [input, { op: "i32.const", value }, { op: "i32.mul" }],
      });
    }
    mod.functions.push({
      name: "run",
      typeIdx: 0,
      exported: false,
      locals: [],
      body: [input, ...helpers.map((_, funcIdx) => ({ op: "call" as const, funcIdx }))],
    });
    mod.exports.push({ name: "run", desc: { kind: "func", index: helpers.length } });
    const optimized = await optimizeBinaryAsync(emitBinary(mod), { level: 4, preserveNames: true });
    expect(optimized.optimized, optimized.warning).toBe(true);
    const module = new WebAssembly.Module(new Uint8Array(optimized.binary));
    const [section] = WebAssembly.Module.customSections(module, "name");
    const names = [...readFunctionNames(new Uint8Array(section!)).values()];
    expect(names).toContain("__module_init_chunk_42");
    expect(names).toContain("__module_cold_chunk_word_3");
    expect(names).not.toContain("__module_other");
    expect(names).toContain("__realm_builtin:%Number.isFinite%");
    expect(names).not.toContain("__realm_builtin_caller");
    const { exports } = new WebAssembly.Instance(module);
    expect((exports.run as (x: number) => number)(2)).toBe(2 * 5 * 7 * 9 * 11 * 13);
  });
});
