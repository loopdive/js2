// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #1411 — WASI `_start` must call a user `main()`, not just `__module_init`.
 *
 * #1978 correctly stopped splicing the module-init body INTO a user function
 * named `main` (init must run once at module load, not on every `main()`
 * call), moving init into a standalone `__module_init`. But `addWasiStartExport`
 * was left preferring `__module_init` unconditionally as the `_start` target,
 * so a `--target wasi` program WITH a user `main` (e.g. the Native Messaging
 * host, examples/native-messaging/nm_js2wasm_node_fs.ts) wrapped ONLY `__module_init`
 * in `_start`: top-level globals were initialised but the user `main()` never
 * ran. Under real wasmtime the program produced no stdout — the
 * native-messaging smoke check went red (FAIL: stdout frame mismatch).
 *
 * An exported `main` runs after the module's top level, once; a `main()` that the program
 * calls itself is part of that top level.
 */
import { describe, expect, it, vi } from "vitest";
import { compile } from "../src/index.js";
import { instantiateOnWasi } from "./helpers/on-wasi.js";

describe("#1411 WASI _start wraps a user main() (not just __module_init)", () => {
  it("an exported main() is the _start entry, with module init run first via the #1789 guard", async () => {
    // Top-level state + an exported `main` that uses it. The fix must wire
    // `_start → main`, and `main` must begin with `call __module_init`.
    const src = `
      let counter = 0;
      counter = 41;
      export function main(): void { counter = counter + 1; }
      export function get(): number { return counter; }
    `;
    const r = await compile(src, { fileName: "test.ts", target: "wasi", skipSemanticDiagnostics: true });
    expect(r.success, r.success ? "" : `compile error: ${r.errors?.[0]?.message}`).toBe(true);
    // Functional: instantiate standalone (empty imports). Calling `_start`
    // runs module init (counter = 41) then main's body (counter = 42).
    const { instance } = await instantiateOnWasi(r.binary);
    const ex = instance.exports as { _start(): void; get(): number };
    ex._start();
    expect(ex.get()).toBe(42);
  });

  it("#1978 stays fixed: top-level init runs once, not on every main() call", async () => {
    // If init were spliced into (or re-run on) `main`, counter would reset to
    // its initial top-level value every call → 42,42,42 instead of 42,43,44.
    const src = `
      let counter = 0;
      counter = 41;
      export function main(): void { counter = counter + 1; }
      export function get(): number { return counter; }
    `;
    const r = await compile(src, { fileName: "test.ts", target: "wasi", skipSemanticDiagnostics: true });
    expect(r.success).toBe(true);
    const { instance } = await instantiateOnWasi(r.binary);
    const ex = instance.exports as { _start(): void; main(): void; get(): number };
    ex._start();
    ex.main();
    ex.main();
    expect(ex.get()).toBe(44); // 41 (init, once), one from `_start` and two from the calls
  });

  // Both programs do their work at top level, which `_start` runs.
  it.each([
    ["a main() that the program calls itself", `function main(): void { console.log("hi"); } main();`],
    ["no main()", `console.log("hi");`],
  ])("_start runs the top level of a module with %s", async (_title, src) => {
    const r = await compile(src, { fileName: "test.ts", target: "wasi", skipSemanticDiagnostics: true });
    expect(r.success, r.success ? "" : `compile error: ${r.errors?.[0]?.message}`).toBe(true);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const { instance } = await instantiateOnWasi(r.binary);
      (instance.exports as { _start(): void })._start();
      expect(log.mock.calls).toEqual([["hi"]]);
    } finally {
      log.mockRestore();
    }
  });
});
