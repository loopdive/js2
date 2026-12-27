// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #3471 — an untyped parameter with one numeric use (`1 / a`) must keep strings
// and objects apart. test262's `isSameValue` does `1 / a` but is called with
// strings: read as numbers both became NaN, and `isSameValue("x", "y")` was true,
// which failed about 433 `built-ins/**/{name,length}.js` files.

import { buildImports } from "../src/runtime.js";
import { describe, expect, it } from "vitest";
import { compile, jsFacingExports } from "./equivalence/standalone-helpers.js";

const HOST_COMPILE_OPTIONS = { fileName: "t.ts" } as const;

/** Compile in host mode, instantiate, and return the exported `test()` value. */
async function runTest(src: string): Promise<unknown> {
  const r = await compile(src, HOST_COMPILE_OPTIONS);
  expect(r.success, r.errors.map((e) => `L${e.line}: ${e.message}`).join("\n")).toBe(true);
  const imports = buildImports(r.imports, {}, r.stringPool);
  const { instance } = await WebAssembly.instantiate(r.binary, imports as WebAssembly.Imports);
  (imports as { setInstance?: (value: WebAssembly.Instance) => void }).setInstance?.(instance);
  const exports = jsFacingExports(r, instance);
  return exports.test();
}

// The SameValue comparator shape from test262's propertyHelper.js, verbatim in
// its numeric-flow structure. Its params are untyped (`any`).
const SAME_VALUE = `
function isSameValue(a, b) {
  if (a === 0 && b === 0) return 1 / a === 1 / b;
  if (a !== a && b !== b) return true;
  return a === b;
}`;

describe("#3471 — polymorphic comparator param must not be narrowed to f64", () => {
  it("isSameValue called with any-typed STRING args compares by value (regression: returned true)", async () => {
    // `check`'s params are `any`, so `isSameValue(obj[key], val)` passes
    // `any`-typed args.
    const src = `${SAME_VALUE}
      function check(obj, key, val) { return isSameValue(obj[key], val); }
      export function test() {
        var o = { name: "slice" };
        return check(o, "name", "unlikelyValue") ? 1 : 0;
      }`;
    // "slice" !== "unlikelyValue" → isSameValue must be false → 0.
    expect(await runTest(src)).toBe(0);
  });

  it("isSameValue of two DIFFERENT any-typed strings is false; equal strings true", async () => {
    const src = `${SAME_VALUE}
      function check(obj, k1, k2) { return isSameValue(obj[k1], obj[k2]); }
      export function test() {
        var o = { a: "foo", b: "bar", c: "foo" };
        var diff = check(o, "a", "b") ? 1 : 0;   // "foo" vs "bar" → 0
        var same = check(o, "a", "c") ? 10 : 0;  // "foo" vs "foo" → 10
        return diff + same;                      // expect 10
      }`;
    expect(await runTest(src)).toBe(10);
  });

  it("numeric args to isSameValue still compare correctly (no over-fix)", async () => {
    const src = `${SAME_VALUE}
      function check(a, b) { return isSameValue(a, b); }
      export function test() {
        var eq = check(1, 1) ? 1 : 0;    // 1
        var ne = check(1, 2) ? 10 : 0;   // 0
        return eq + ne;                  // expect 1
      }`;
    expect(await runTest(src)).toBe(1);
  });
});

describe("#3471 — untyped parameters outside the comparator", () => {
  it("an explicit JSDoc {*} parameter remains polymorphic when called across a module boundary", async () => {
    const src = `
      /** @param {*} value */
      export function baseToString(value) {
        if (typeof value == "string") return value;
        var result = value + "";
        return result == "0" && 1 / value == -Infinity ? "-0" : result;
      }
    `;
    const r = await compile(src, {
      fileName: "lodash-base-to-string.js",
      allowJs: true,
    });
    expect(r.success, r.errors.map((e) => e.message).join("\n")).toBe(true);
    expect(r.wat ?? "").not.toMatch(/\(func \$baseToString \(param f64\)/);
    const imports = buildImports(r.imports, {}, r.stringPool);
    const { instance } = await WebAssembly.instantiate(r.binary, imports as WebAssembly.Imports);
    (imports as { setInstance?: (value: WebAssembly.Instance) => void }).setInstance?.(instance);
    const exports = jsFacingExports(r, instance);
    expect((exports.baseToString as (value: string) => string)("Foo")).toBe("Foo");
  });

  it("a recursive numeric kernel computes its result", async () => {
    const src = `export function fact(n) { return n <= 1 ? 1 : n * fact(n - 1); }
      export function test() { return fact(5); }`;
    expect(await runTest(src)).toBe(120);
  });
});

describe("#3471 — isWritable-shape false-positive revert is fixed", () => {
  it("a failed non-writable-style compare does not spuriously report success", async () => {
    // Mirrors propertyHelper.js's isWritable: after a write that leaves the old
    // value in place, `isSameValue(current, newValue)` must be false so the
    // revert branch is NOT entered. Pre-fix, isSameValue's NaN-coercion made it
    // true, entering the revert (which in the real harness threw uncaught).
    const src = `${SAME_VALUE}
      function isWritableLike(obj, name, newValue) {
        var oldValue = obj[name];
        // (write elided — the property is non-writable so it stays oldValue)
        var writeSucceeded = isSameValue(obj[name], newValue);
        if (writeSucceeded) { return 999; } // revert branch — must NOT run
        return oldValue === "slice" ? 0 : -1;
      }
      export function test() {
        var o = { name: "slice" };
        return isWritableLike(o, "name", "unlikelyValue");
      }`;
    expect(await runTest(src)).toBe(0);
  });
});
