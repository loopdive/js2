// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, it } from "vitest";
import { expectCompiledCompletes, itAnswersAsNode, itCompletesAsNode } from "./helpers/answers-as-node.js";

/** Annex B.3.3: a function declared in a block of sloppy code also has a `var` around the block. Each script throws when something is wrong. */
const SCRIPTS = {
  "typeof after the block ran": `function test() { { function f() { return 7; } } return typeof f; }
if (test() !== "function") throw new Error(test());`,
  "typeof when the block did not run": `function test() { if (false) { function f() { return 7; } } return typeof f; }
if (test() !== "undefined") throw new Error(test());`,
  "a call after the block": `function test() { { function f() { return 42; } } return f(); }
if (test() !== 42) throw new Error("" + test());`,
  "typeof before the block": `function test() { var t = typeof f; { function f() { return 1; } } return t; }
if (test() !== "undefined") throw new Error(test());`,
  "a read before the block is no ReferenceError": `function test() { var r = "x"; r = f; { function f() {} } { function f() {} } return typeof r; }
if (test() !== "undefined") throw new Error(test());`,
  "a read after the block": `function test() { var r; { function f() { return 1; } } r = f; return typeof r; }
if (test() !== "function") throw new Error(test());`,
  "each declaration that runs replaces the function": `
{ function f1() { return 1; } }
{ function f1() { return 2; } }
if (f1() !== 2) throw new Error("second");
{ function f2() { return 1; } }
if (false) { function f2() { return 2; } }
if (f2() !== 1) throw new Error("not run");`,
  "an assignment in the block leaves the var alone": `function test() { { function f() { return 1; } f = 123; } return typeof f; }
if (test() !== "function") throw new Error(test());`,
  "a let around the block hides the var": `function test() { try { f; } catch (e) { return e instanceof ReferenceError; } { let f = 123; { function f() {} } } }
if (test() !== true) throw new Error("no ReferenceError");`,
};

describe("#2552 a function declared in a block of sloppy code", () => {
  itCompletesAsNode(SCRIPTS);

  // V8 answers 2 here, against B.3.3.1: the block around the inner function already has an `f` of its own.
  it("a function in a block that has one of the same name does not reach the var", async () => {
    await expectCompiledCompletes(`function nested() {
  { function f() { return 1; } { function f() { return 2; } } }
  return f();
}
if (nested() !== 1) throw new Error("" + nested());`);
  });
});

describe("#2552 a function declared in a block of a module", () => {
  itAnswersAsNode([
    [
      "is known in its block only",
      `export function inBlock(): number { let r = 0; { function h(x: number) { return x * 2; } r = h(3) + h(4); } return r; }
      export function outside(): string { { function f() { return 1; } } return typeof f; }
      export function undeclared(): string { return typeof totallyNotDeclared; }`,
      { inBlock: [], outside: [], undeclared: [] },
    ],
  ]);
});
