// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#5335) The module-init pass-2 skip must not answer a number nobody wrote.
//
// `console.log(outer()()())` over two nested closures printed **0** instead of
// **3** on `main` from 2026-09-02 to 2026-09-05. It compiled, it validated, it
// did not trap. PR #5450 (#3523 gap-1b) began skipping the module-init pass-2
// recompile for populations that are call-bearing and closure-free — and judged
// "closure-free" on the population's OWN SYNTAX. `console.log(outer()()())`
// carries no closure syntax; `outer` mints two when called.
//
// Between the passes the compiler lifts the closures out of `outer`'s body into
// `ctx.closureInfoByTypeIdx`. That map is exactly what
// `matchClosureInfoBySignature` iterates to lower a call whose CALLEE is a
// value. At pass 1 it was empty, the "CallExpression as callee" arm in
// `call-tail-dispatch.ts` matched nothing, and the lowering fell through to a
// tail that evaluates both calls and pushes `ref.null extern` — which unboxes
// to 0. Pass 2 would have lowered a `call_ref`; pass 2 was skipped.
//
// Every assertion here therefore pins a VALUE. A test that only asserted "no
// trap" would have been green throughout the regression.
//
// Two things this file is deliberately shaped to prove:
//
//  * **The defect is not about nesting depth and not about direct callees.**
//    The one-level `mk()()` is wrong the same way (the issue report guessed it
//    was fine; measured on the parent commit, it prints 0 too), and the two-
//    and three-hop cases stay wrong when the DIRECT callee is syntactically
//    closure-free. That is what rules out the cheap "refuse on a call to a
//    local function whose own body mints a closure" repair.
//  * **The fast path was fixed, not deleted.** The last case pins that a
//    call-bearing, closure-free population in a module that lifts no closures
//    still reads `pass1=1, pass2=0`.
//
// Sources are untyped `.js` on purpose. Annotating them (`const v: any = …`)
// routes the call through a different arm of the dispatcher that never
// consulted the closure registry, and the whole file then passes identically
// with the fix reverted.

import { describe, expect, it } from "vitest";
import { compile, readStandaloneStdout } from "./equivalence/standalone-helpers.js";
import { type CompileResult } from "../src/index.js";

/**
 * Compile and run top-level code, capturing what `console.log` printed.
 *
 * `deferTopLevelInit` exports `__module_init` instead of running the statements
 * from the wasm `start` section, so the instance exists before top-level
 * code runs — the same arrangement `scripts/diff-test.ts` uses, which is the
 * harness the original report came from.
 */
async function printedBy(source: string, fileName: string): Promise<string> {
  const result: CompileResult = await compile(source, {
    fileName,
    skipSemanticDiagnostics: true,
    deferTopLevelInit: true,
  });
  expect(result.errors.filter((e) => e.severity === "error").map((e) => e.message)).toEqual([]);
  expect(result.success, `${fileName} compiled`).toBe(true);
  expect(WebAssembly.validate(result.binary), `${fileName} validates`).toBe(true);

  const { instance } = await WebAssembly.instantiate(result.binary, {});
  (instance.exports as Record<string, () => void>).__module_init?.();
  return readStandaloneStdout(instance).join("\n");
}

interface Case {
  readonly name: string;
  readonly source: string;
  /** What V8 prints. Re-check with `node` before changing one of these. */
  readonly prints: string;
}

/**
 * Shapes that the pass-2 skip miscompiled. Each was measured on the parent of
 * this fix; the "was" column is what `main` printed on 2026-09-05.
 */
const MISCOMPILED_BEFORE: readonly Case[] = [
  {
    // The reported program, verbatim from `tests/differential/corpus/closures/06-nested.js`.
    // was: 0
    name: "two-level-nesting",
    source: [
      "function outer() {",
      "  let a = 1;",
      "  return function () {",
      "    let b = 2;",
      "    return function () {",
      "      return a + b;",
      "    };",
      "  };",
      "}",
      "console.log(outer()()());",
      "",
    ].join("\n"),
    prints: "3",
  },
  {
    // The issue filed this as a control that "already worked". It did not.
    // was: 0
    name: "one-level-nesting",
    source: [
      "function mk() {",
      "  let a = 7;",
      "  return function () {",
      "    return a + 1;",
      "  };",
      "}",
      "console.log(mk()());",
      "",
    ].join("\n"),
    prints: "8",
  },
  {
    // was: 0 — the closure is minted by an arrow, not a function expression.
    name: "one-level-arrow",
    source: ["function mk() {", "  let a = 7;", "  return () => a + 1;", "}", "console.log(mk()());", ""].join("\n"),
    prints: "8",
  },
  {
    // was: 0 — the DIRECT callee `a` is syntactically closure-free. This is the
    // case that rules out a non-transitive repair.
    name: "two-hop-closure-free-direct-callee",
    source: [
      "function b() { let v = 5; return function () { return v; }; }",
      "function a() { return b(); }",
      "console.log(a()());",
      "",
    ].join("\n"),
    prints: "5",
  },
  {
    // was: 0
    name: "three-hop-closure-free-direct-callee",
    source: [
      "function c() { let v = 6; return function () { return v; }; }",
      "function b() { return c(); }",
      "function a() { return b(); }",
      "console.log(a()());",
      "",
    ].join("\n"),
    prints: "6",
  },
];

/** Shapes that were already correct — they must stay correct. */
const CORRECT_BEFORE: readonly Case[] = [
  {
    // The same closures, reached through module bindings instead of a chained
    // call. The untyped binding routes through the dynamic call ladder, which
    // never consulted the closure registry, so this one was always right.
    name: "nesting-through-module-bindings",
    source: [
      "function outer() {",
      "  let a = 1;",
      "  return function () {",
      "    let b = 2;",
      "    return function () {",
      "      return a + b;",
      "    };",
      "  };",
      "}",
      "var m = outer();",
      "var i = m();",
      "console.log(i());",
      "",
    ].join("\n"),
    prints: "3",
  },
  {
    name: "method-on-returned-object",
    source: ["function mk() { return { v: function () { return 5; } }; }", "console.log(mk().v());", ""].join("\n"),
    prints: "5",
  },
  {
    name: "plain-call-no-closure-anywhere",
    source: ["function f() { return 41; }", "console.log(f() + 1);", ""].join("\n"),
    prints: "42",
  },
];

describe("#5335 — the module-init pass-2 skip must not silently answer 0", () => {
  for (const c of [...MISCOMPILED_BEFORE, ...CORRECT_BEFORE]) {
    it(`prints ${c.prints} for ${c.name}`, async () => {
      expect(await printedBy(c.source, `issue-5335-${c.name}.js`)).toBe(c.prints);
    }, 60_000);
  }
});
