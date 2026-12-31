// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9180) `for` heads and labelled functions of a sloppy Script that TypeScript misreads.
import { describe, expect, it } from "vitest";
import { maskFunctionLabels } from "../src/shared/function-labels.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

const agrees = (_what: string, source: string) => agreesWithNode(source, true, runnerOptions());

describe("#9180 Prepared path: Script syntax TypeScript misreads", () => {
  it.concurrent.each([
    [
      "a name `let` at the start of a for head",
      `var let = 1, out = ""; for (let; ;) break; out += let; for (let = 3; ;) break; out += let;
       for ([let][0]; let < 5; let++) out += "."; out += let; for (let = function () {}; ;) break; out += let.name;`,
    ],
    [
      "a name `let` as the target of for-in",
      `var let, out = ""; for (let in { a: 1, b: 2 }) out += let; out += let;
       for (/* c */ let /* d */ in { c: 1 }); out += let; for (let x in { d: 1 }) out += x; out += typeof x;`,
    ],
    [
      "a name `let` nothing declares",
      `var out = ""; try { for (let; ;) break; } catch (e) { out += e.name; } for (let in { a: 1 }); out += globalThis.let;`,
    ],
    [
      "`in` in the default of an array target",
      `var x, y, out = ""; for ([x = "a" in {}, y = "a" in { a: 1 }] of [[], [2]]) out += [x, y] + ";";`,
    ],
    [
      "labelled functions",
      `var out = f() + g() + typeof h; a: function f() { return "f1"; } b: c: function g() { return "g"; }
       d:
       function f() { return "f2"; }
       out += f.toString(); { var h = 1; } e: for (;;) { break e; } out += Object.keys({ a: function k() {} });`,
    ],
    ["a comment between a label and its function", `var out = f(); a: /* : */ function f() { return "f"; }`],
    [
      "an arrow function that a head makes",
      `var f, out = ""; for ([f = () => "x" in {}] of [[]]) out += f + f.name + f();`,
    ],
    [
      "an arrow function in the arrow function that a head makes",
      `var f, y, out = ""; for ([f = () => [y = "x" in {}]] of [[]]) out += f() + f; out += y;`,
    ],
    [
      "the text of a function after such a head",
      `var let = 0, out = ""; for (let; ;) break; function f(a) { return a /* here */; } l: function g() {} out += f + g;`,
    ],
  ])("%s", { timeout: 60_000 }, agrees);

  it("keeps the early errors of labelled functions", () => {
    for (const source of [
      "'use strict'; a: function f() {}",
      "a: a: function f() {}",
      "a: function* f() {}",
      "a: async function f() {}",
      "\\u0061: function f() {}",
      "if (1) a: function f() {}",
      "function g() { a: function f() {} }",
    ])
      expect(maskFunctionLabels(source, true)).toBe(source);
  });

  it("refuses where the text of a function would show the edit", async () => {
    const source = "function f() { for (let = 1; ;) break; } f();";
    expect((await compileAfterRpc(source, runnerOptions())).success).toBe(false);
  });

  it("reports an error after such a head at its place in the source", async () => {
    const source = "var let;\nfor (let = 1; ;) { const c; }";
    const result = await compileAfterRpc(source, runnerOptions());
    expect(result.errors.map(({ line, column }) => [line, column])).toContainEqual([
      2,
      source.split("\n")[1]!.indexOf("c;") + 1,
    ]);
  });
});
