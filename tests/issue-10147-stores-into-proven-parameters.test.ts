// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10147) A parameter that only ever holds numbers takes a number that the lowering has as a dynamic value: an element
 * of an array that is an object of the realm, since it has a second name. Each program runs compiled and in the JS
 * engine.
 */
import { describe, expect, it } from "vitest";
import { compileMulti } from "../src/test262/test262-prepared-entry.js";
import { laneOptions } from "./helpers/backend-parity.js";
import { expectSameNumber } from "./helpers/number-programs.js";

/** `Y` may be another object. The elements 4 and up are missing. */
const DATA = `const X = new Int32Array(4); X[1] = 5; X[2] = 7; let Y = X; Y = [Y, {}][0];
  let calls = 0; function next() { return ++calls; }`;

const FUNCTIONS: Readonly<Record<string, string>> = {
  "a compound sum": "function f(a) { a += X[a]; return a; }",
  "a sum": "function f(a) { a = a + X[a]; return a; }",
  "a sum by way of a constant": "function f(a) { const n = a + X[a]; a = n; return a; }",
  "a sum by way of a variable": "function f(a) { let n = 1; n += X[a]; a = n; return a; }",
  "a sum in a branch": "function f(a) { if (a > 1) a = X[a] + 1; return a; }",
  "a store that nothing reads": "function f(a) { const old = a; a += X[a]; return old; }",
  "a store whose value is used": "function f(a) { return (a = X[a] + 1) * 2 + (a += X[1]) + a; }",
  "a store in a closure": "function f(a) { const g = () => { a = a + X[a]; a += X[1]; }; g(); return a; }",
  "logical assignments": "function f(a) { a &&= a + X[a]; a ||= X[1] + a; return a; }",
  "a chain": "function f(a, b = 1) { a = b = a + X[a]; return a * 10 + b; }",
  "a `var` of the same name": "function f(a) { var a; a = a + X[a]; return a; }",
  "a store in a loop": "function f(a) { for (let i = 0; i < 4; i++) a += X[i]; return a; }",
  "a key with an effect": "function f(a) { a += X[next() & 3] + calls; return a; }",
};

describe.each(["wasmgc", "linear"] as const)("stores into proven parameters on %s", (backend) => {
  it.each(Object.entries(FUNCTIONS))("%s", (_name, fn) =>
    expectSameNumber(
      [`${DATA}\n${fn}`, "let t = 7; for (let i = 0; i < 7; i++) t = (t * 31 + (f(i) | 0)) | 0; return t;"],
      backend,
    ),
  );
  // The checker expects a number there, and `refuseImplicitDynamicFlows` refuses a dynamic value that is not converted.
  it.each(["a = a + X[a]", "a &&= a + X[a]", "a ||= a + X[a]", "(a) = (a + X[a])", "a = a = a + X[a]"])(
    "%s in TypeScript",
    async (store) => {
      const source = `const X = new Int32Array(4); X[1] = 5; let Y: any = X; Y = [Y, {}][0];
      function f(a) { ${store}; return a; } export function run() { return f(1) * 10 + f(0); }`;
      const result = await compileMulti({ "main.ts": source }, "main.ts", {
        ...laneOptions(backend),
        skipSemanticDiagnostics: true,
        wholeProgram: { kind: "prepared-program-required", version: 1 },
      });
      const { exports } = new WebAssembly.Instance(new WebAssembly.Module(result.binary as BufferSource));
      expect((exports.run as () => number)()).toBe(store.includes("||") ? 10 : 60);
    },
  );
});
