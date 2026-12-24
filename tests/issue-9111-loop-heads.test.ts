// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { agreesWithNode, refusal, runnerOptions } from "./helpers/prepared-node-agreement.js";

describe("#9111 for-in heads and the names they declare", () => {
  it.each([
    ["a pattern takes each key apart", `var out = ""; for (let [a, b] in { xy: 1, zw: 2 }) out += b + a;`],
    [
      "a var pattern keeps the last key",
      `var out = ""; for (var [a, b = "-"] in { x: 1, zw: 2 }) out += b + a; out += a + b;`,
    ],
    ["a name twice in a var pattern", `var out = ""; for (var [x, x] in { ab: 1 }) out += x;`],
    ["an object pattern", `var out = ""; for (const { length, 0: c } in { xy: 1, zwq: 2 }) out += length + c;`],
    [
      "a pattern in a function, whose closures keep their own key",
      `function f() { var fs = []; for (let [a] in { xy: 1, zw: 2 }) fs.push(function () { return a; }); return fs[0]() + fs[1](); }
       var out = f();`,
    ],
    [
      "a var pattern that names a catch parameter",
      `function f() { try { throw "q"; } catch (e) { for (var [e] in { ab: 1 }); return e; } } var out = f();`,
    ],
    ["an assignment pattern", `var o = {}; for ([o.a, o.b] in { xy: 1 }); var out = o.a + o.b;`],
    ["a pattern inside a pattern", `var out = ""; for (let { 0: [a] } in { xy: 1 }) out += a;`],
    ...["{ x, b: x + 1 }", "{ a: typeof x, b: x.y }", "{ b: String(x) }", "x.y"].map((rhs) => [
      `the uninitialized name in ${rhs}`,
      `var out = ""; try { for (let x in ${rhs}) out += x; } catch (e) { out = e.name; }`,
    ]),
    [
      "a closure of the right-hand side never sees a key",
      `var out = "", read; for (let x in { i: (read = function () { return typeof x; }) });
       try { read(); } catch (e) { out = e.name; }`,
    ],
    [
      "an outer name is hidden in the right-hand side and visible after the loop",
      `let x = "outside"; var out = "", read;
       for (let [x, _ = (read = function () { return x; })] in { i: 0 });
       out = read() + x;`,
    ],
    ["a for-of pattern over a text literal", `var out = ""; for (var [a] of ["xy", "zw"]) out += a;`],
  ])("%s", async (_, source) => {
    await agreesWithNode(source, true, runnerOptions());
  });

  it("refuses a head that is the name let", async () => {
    expect(await refusal("var let; for (let in { a: 1 });")).toContain("declares nothing");
  });
});
