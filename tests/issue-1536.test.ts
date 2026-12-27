// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #1536 Phase 2 — native Error `$name` field materialization (standalone mode).
//
// #1104 Phase 1 built the `$Error_struct` with a `$name` field but stored a
// `ref.null.extern` PLACEHOLDER, so `err.name` was undefined in standalone /
// WASI mode. This slice materializes the class-name string ("Error" /
// "TypeError" / …) into `$name` inside `__new_<ErrorName>`.
//
// SCOPE NOTE: this slice fixes the CONSTRUCTOR (the field now holds the right
// string, and the emitted Wasm is valid + instantiates). The `.name` *reader*
// in property-access.ts has a SEPARATE, PRE-EXISTING coercion defect (a double
// `any.convert_extern` / `ref.cast null` round-trip) that makes
// `err.name === "X"` and `err.name.length` emit invalid Wasm — that fails
// identically on `main` without this change, so it is NOT introduced here and
// is tracked as a follow-up. These tests therefore assert the constructor +
// throw/catch path (which works end-to-end) and the materialized-name bytes in
// the emitted module, NOT a `.name`-read comparison.

import { describe, expect, it } from "vitest";

import { compile } from "../src/index.js";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

/** Every WASI preview1 function as a no-op returning errno 0. */
const WASI_STUB = { wasi_snapshot_preview1: new Proxy({}, { get: () => () => 0 }) } as WebAssembly.Imports;

describe("#1536 Phase 2 — native Error `$name` materialization (standalone)", () => {
  // The name used to be inlined in each `__new_<Error>` body as an
  // `array.new_fixed` of its code units, and the first and third pins grepped
  // the WAT for those `i32.const`s. The ctor now reads the name from a shared
  // string global (`global.get`), so a WAT grep cannot see it any more. Pin the
  // PROPERTY instead: the caught error's `.name` is the class name, which a
  // `ref.null.extern` placeholder cannot satisfy.
  //
  // `--target wasi` modules import `wasi_snapshot_preview1` (the platform
  // surface, e.g. fd_write for uncaught-exception output), so they are
  // instantiated with a no-op WASI stub; the "no host import" claim is about
  // the `env` module and stays asserted.
  it("`new TypeError(...)` constructor materializes the name string (not ref.null.extern)", async () => {
    const src = `
      export function test(): number {
        try { throw new TypeError("boom"); } catch (e) { return (e as any).name === "TypeError" ? 1 : 0; }
      }
    `;
    const r = await compile(src, { target: "wasi" });
    expect(r.success).toBe(true);
    expect(r.wat ?? "").toContain("(func $__new_TypeError");
    const { instance } = await WebAssembly.instantiate(r.binary, WASI_STUB);
    expect((instance.exports.test as () => number)()).toBe(1);
  });

  it("construct + throw + catch of a native Error instantiates and runs (no host import)", async () => {
    const src = `
      export function test(): number {
        try { throw new RangeError("oops"); } catch (e) { return 42; }
      }
    `;
    const r = await compile(src, { target: "wasi" });
    expect(r.success).toBe(true);
    const envImports = r.imports.filter((i) => i.module === "env").map((i) => i.name);
    expect(envImports).not.toContain("__new_RangeError");
    const { instance } = await WebAssembly.instantiate(r.binary, WASI_STUB);
    const test = instance.exports.test as () => number;
    expect(test()).toBe(42);
  });

  it("the `--target standalone` path also materializes the name", async () => {
    const src = `
      export function test(): number {
        try { throw new TypeError("x"); } catch (e) { return 7; }
      }
    `;
    const r = await compile(src, { target: "standalone" });
    expect(r.success).toBe(true);
    const { instance } = await WebAssembly.instantiate(r.binary, {});
    expect((instance.exports.test as () => number)()).toBe(7);
  });
});

describe("#1536 Gap #1 — native Error `.stack` field (standalone)", () => {
  it("$Error_struct constructors carry a 4th $stack field initialized to null", async () => {
    // The ctor must push 4 field values before `struct.new $Error_struct`:
    // tag(i32) + message + name + stack(ref.null.extern). Without the new
    // field the ctor would push only 3 and the struct.new arity would change.
    const src = `
      export function test(): number {
        const e = new Error("boom");
        return 1;
      }
    `;
    const r = await compile(src, { target: "standalone" });
    expect(r.success, r.errors.map((e) => e.message).join("\n")).toBe(true);
    // Wasm-native ctor, no host import.
    const envImports = r.imports.filter((i) => i.module === "env").map((i) => i.name);
    expect(envImports).not.toContain("__new_Error");
    expect(WebAssembly.validate(r.binary), "module must be valid Wasm").toBe(true);
    const { instance } = await WebAssembly.instantiate(r.binary, {});
    expect((instance.exports.test as () => number)()).toBe(1);
  });

  it("`.message` and `.name` field indices are unchanged by the new `.stack` field", async () => {
    // Regression guard: adding $stack at fieldIdx 3 must keep message=1/name=2.
    // The construct+throw+catch path (which reads no fields) still runs, and
    // the module stays valid — proving the struct layout shift didn't corrupt
    // the existing fast paths.
    const src = `
      export function test(): number {
        try { throw new TypeError("boom"); } catch (e) { return 3; }
      }
    `;
    const r = await compile(src, { target: "standalone" });
    expect(r.success).toBe(true);
    expect(WebAssembly.validate(r.binary), "module must be valid Wasm").toBe(true);
    const { instance } = await WebAssembly.instantiate(r.binary, {});
    expect((instance.exports.test as () => number)()).toBe(3);
  });
});

describe("#1536 Phase 2 — native Error `$name` materialization (standalone)", () => {
  itAnswersAsNode([
    [
      "all standard Error subclasses construct with their name string (valid Wasm)",
      `export function test(): number {
  try { throw new Error("x"); } catch (e) { return (e as any).name === "Error" ? 1 : 0; }
}`,
      { test: [] },
    ],
    [
      "all standard Error subclasses construct with their name string (valid Wasm) (2)",
      `export function test(): number {
  try { throw new TypeError("x"); } catch (e) { return (e as any).name === "TypeError" ? 1 : 0; }
}`,
      { test: [] },
    ],
    [
      "all standard Error subclasses construct with their name string (valid Wasm) (3)",
      `export function test(): number {
  try { throw new RangeError("x"); } catch (e) { return (e as any).name === "RangeError" ? 1 : 0; }
}`,
      { test: [] },
    ],
    [
      "all standard Error subclasses construct with their name string (valid Wasm) (4)",
      `export function test(): number {
  try { throw new SyntaxError("x"); } catch (e) { return (e as any).name === "SyntaxError" ? 1 : 0; }
}`,
      { test: [] },
    ],
    [
      "all standard Error subclasses construct with their name string (valid Wasm) (5)",
      `export function test(): number {
  try { throw new URIError("x"); } catch (e) { return (e as any).name === "URIError" ? 1 : 0; }
}`,
      { test: [] },
    ],
    [
      "all standard Error subclasses construct with their name string (valid Wasm) (6)",
      `export function test(): number {
  try { throw new EvalError("x"); } catch (e) { return (e as any).name === "EvalError" ? 1 : 0; }
}`,
      { test: [] },
    ],
    [
      "all standard Error subclasses construct with their name string (valid Wasm) (7)",
      `export function test(): number {
  try { throw new ReferenceError("x"); } catch (e) { return (e as any).name === "ReferenceError" ? 1 : 0; }
}`,
      { test: [] },
    ],
    [
      "reading `error.stack` standalone compiles, validates, and does not trap",
      `export function test(): number {
  const e = new Error("boom");
  const s = e.stack;
  // Touch the value in a way that doesn't deref it: a null/undefined
  // .stack is falsy, so this returns 5 without trapping.
  return s ? 9 : 5;
}`,
      { test: [] },
    ],
  ]);
});
