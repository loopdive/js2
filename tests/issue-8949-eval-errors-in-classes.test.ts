// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8949 — a direct `eval` in a class whose literal text PerformEval rejects (`frontend/eval/early-errors.ts`).
import { afterEach, describe, expect, it, vi } from "vitest";
import { elideDeadTopLevelBindings } from "../src/deadcode-elide.js";
import { rejectsLiteralEvalText } from "../src/ir/eval/literal-dynamic-code.js";
import { isDirectEvalCall } from "../src/shared/body-references-own-this.js";
import { ts } from "../src/ts-api.js";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

/** Whether the one direct `eval` of `source` is rejected. */
function rejected(source: string): boolean {
  const file = ts.createSourceFile("test.js", source, ts.ScriptTarget.Latest, true);
  const find = (node: ts.Node): ts.CallExpression | undefined =>
    isDirectEvalCall(node) ? node : ts.forEachChild(node, find);
  return rejectsLiteralEvalText(find(file)!);
}

/** Whether node throws a SyntaxError when `source` runs. */
function rejectedByNode(source: string): boolean {
  try {
    new Function(source)();
    return false;
  } catch (error) {
    if (error instanceof SyntaxError) return true;
    throw error;
  }
}

describe("#8949 — which texts are rejected", () => {
  it.each([
    [`new (class { x = eval("arguments"); })`, true],
    [`new (class { x = (() => eval("() => arguments"))(); })`, true],
    [`new (class { static x = eval("({ arguments })"); })`, true],
    [`new (class { x = eval("(function () { return arguments; })"); })`, false],
    [`new (class { x = eval("({ arguments: 1 }).arguments"); })`, false],
    [`new (class { x = (function () { return eval("arguments"); })(); })`, false],
    [`new (class { x() { return eval("arguments"); } })().x()`, false],
    [`(function () { return class { [eval("arguments.length")] = 1; }; })()`, false],
    [`new (class { x = eval("var { static: y, package: z } = {}; y"); })`, false],
    [`new (class { x = eval("var { y: static } = {};"); })`, true],
    [`new (class extends Object { x = eval("super()"); })`, true],
    [`new (class extends Object { x = eval("super.y"); })`, false],
    [`new (class { x = eval("new.target"); })`, false],
    [`class C { static { eval("new.target"); } }`, false],
    [`class C { static { eval("super.x"); } }`, false],
    [`new (class { constructor() { eval("this.#x"); } })`, true],
    [`class C { #x; } eval("new C().#x")`, true],
    [`new (class { #x; y = eval("this.#x"); })`, false],
    [`new (class { #x; y = eval("(class { z = 1; w(o) { return #x in o; } })"); })`, false],
    [`eval("(class { #x; y(o) { return o.#x; } })")`, false],
  ])("%s: %s", (source, expected) => {
    expect(rejectedByNode(source)).toBe(expected);
    expect(rejected(source)).toBe(expected);
  });
});

describe("#8949 — on the Prepared path", () => {
  it("throws where the site runs, before anything of the text does", async () => {
    await agreesWithNode(
      `var ran = 0, out = "";
class A {}
class C extends A {
  #f = () => eval("ran++; arguments;");
  f() { return this.#f(); }
  g() { eval("ran++; this.#h;"); }
  h = () => eval("ran++; super();");
}
var c = new C();
for (var name of ["f", "g", "h"]) {
  try { c[name](); out += "ran|"; } catch (e) { out += (e instanceof SyntaxError) + "|"; }
}
out += ran;`,
      true,
      runnerOptions(),
    );
  });
});

describe("#8949 — dead bindings", () => {
  const elided = (source: string) => elideDeadTopLevelBindings(source, ts.ScriptKind.JS, [], true).elided.length;

  it("a private member access keeps no Script variable alive, any other access by \`this\` may", () => {
    expect(elided(`var dead = 1; class C { #m() {} n() { this.#m(); } } new C().n();`)).toBe(1);
    expect(elided(`var kept = 1; class C { m() {} n() { this.m(); } } new C().n();`)).toBe(0);
  });
});
