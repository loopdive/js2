// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { describe, expect, it } from "vitest";
import { compileMulti, type CompileResult } from "../src/index.js";
import { buildImports, instantiateWasm } from "../src/runtime.js";

const OPTIONS = { nativeStrings: true, target: "standalone" as const };

const DEFERRED_ENTRY_TDZ = {
  "./dep.ts": `export interface Marker { readonly kind: "dep"; }`,
  "./entry.ts": `import type { Marker } from "./dep";
    export function read(): number { try { return value; } finally {} }
    let value: number = 5; value = value + 3;
    export type EntryMarker = Marker;`,
} as const;

async function instantiateDeferred(result: CompileResult): Promise<Record<string, unknown>> {
  const imports = buildImports(result.imports, {}, result.stringPool);
  const { instance } = await instantiateWasm(result.binary, imports.env, imports.string_constants);
  imports.setInstance?.(instance);
  return instance.exports as Record<string, unknown>;
}

describe("#3525 M2 prepared multi-source module-init", () => {
  it("preserves deferred-host TDZ timing and one exact startup export", async () => {
    const options = {
      ...OPTIONS,
      target: "standalone" as const,
      deferTopLevelInit: true,
    };

    const result = await compileMulti(DEFERRED_ENTRY_TDZ, "./entry.ts", options);
    expect(result.success, result.errors.map((error) => error.message).join("\n")).toBe(true);
    const exports = await instantiateDeferred(result);
    expect(typeof exports.__module_init).toBe("function");
    expect(() => (exports.read as () => number)()).toThrow();
    (exports.__module_init as () => void)();
    expect((exports.read as () => number)()).toBe(8);
  }, 120_000);
});
