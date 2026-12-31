// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#5276) A for-head `var` at module scope used to capture its module-global
// index BEFORE compiling the initializer and push the `global.set` AFTER it.
// Compiling `a[0]` registers the bounds-check error path's string constant,
// `addStringConstantGlobals` runs `fixupModuleGlobalIndices`, and that fixup
// shifts `ctx.moduleGlobals`, every already-emitted `global.get/set` and ~20
// cached index maps — but it cannot reach a number sitting in a caller's local
// whose instruction has not been pushed yet. The head then wrote `global.set N`
// while every other reference to the same variable read `global.get N+1`: the
// initializer landed in the PRECEDING global and the loop variable kept its
// default. Sixth instance of the staleness family documented inside
// `fixupModuleGlobalIndices` (#2023, #2001, #3032, #3933, #4648) — and the
// first one that is a value in flight on the stack rather than a cache.
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { buildImports, instantiateWasm } from "../src/runtime.js";

async function readExport(source: string, fileName: string): Promise<unknown> {
  const result = await compile(source, { fileName, skipSemanticDiagnostics: true, target: "standalone" });
  expect(result.success, result.success ? "" : result.errors.map((e) => e.message).join("\n")).toBe(true);
  const imports = buildImports(result.imports, {}, result.stringPool);
  // Pre-fix, the string-variable shape threw right here: the off-by-one wrote
  // the initializer's `(ref extern)` into the neighbouring f64 global.
  const { instance } = await instantiateWasm(result.binary, imports.env, imports.string_constants);
  imports.setInstance?.(instance);
  const exports = instance.exports as { __module_init?: () => void; read?: () => unknown };
  exports.__module_init?.();
  return exports.read?.();
}

describe("#5276 — a for-head module global is written through its LIVE index, not the one captured before the initializer", () => {
  it("counts the loop the initializer sizes", async () => {
    const source = `var a = [1, 2];
var n = 0;
for (var j = a[0]; j <= 2; j++) { n = n + 1; }
export function read(): number { return n; }
`;
    // j = 1, so the body runs for j = 1 and j = 2. Pre-fix the head stored
    // a[0] into the PRECEDING global (`n`), j kept its 0 default, and the
    // extra iteration plus the stray 1 read 4.
    expect(await readExport(source, "issue-5276-numeric.ts")).toBe(2);
  });

  it("instantiates a string-typed for-head variable", async () => {
    const source = `var a = ["x", "y"];
var out = 0;
for (var s = a[0] + ""; s.length < 3; s = s + "z") { out = out + 1; }
export function read(): number { return out; }
`;
    expect(await readExport(source, "issue-5276-string.ts")).toBe(2);
  });
});
