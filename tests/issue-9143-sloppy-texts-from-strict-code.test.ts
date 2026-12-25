// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9143) Sloppy `eval` and `Function` texts that strict code runs, on the strict Prepared entry against Node.
import { describe, expect, it } from "vitest";
import { preparedScriptRefusal, TEST262_SCRIPT } from "./helpers/prepared-script-run.js";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";

const agree = (rows: Record<string, string>) => {
  for (const [title, source] of Object.entries(rows))
    it(title, () => printsAsNode(`"use strict";\n${source}\nprint("end");`));
};

describe("#9143 a Function text that writes a global name", () => {
  agree({
    "makes a property of the global object": `
      var f = Function("zq = 42; return zq");
      print([typeof zq, f(), zq, this.zq, delete this.zq, typeof zq].join());
      try { zp = 1; } catch (e) { print(e.name); }`,
    "by any form of assignment": `
      Function("for (zq in { a: 1 }) {} [zr] = [2]; zs = zr++;")(); print([zq, zr, zs].join());`,
    "may replace eval": `
      Function("eval = 42;")(); print(typeof eval);
      try { eval("1"); } catch (e) { print(e.name); }`,
    "is strict code of its own": `
      try { Function("a", "'use strict'; zq = a;")(1); } catch (e) { print(e.name); }
      print(typeof zq);`,
  });
});

describe("#9143 an indirect eval of a sloppy text in strict code", () => {
  agree({
    "writes undeclared names and answers the text's completion": `
      var s = eval; print([s("y = 4; if (y) { let q = y; q + 1 }"), y].join());
      function f(y) { (0, eval)("y = 5;"); return y; } print([f(1), y].join());`,
    "replaces eval": `var s = eval; s("eval = 42;"); print(typeof eval);`,
    "keeps the functions and vars it declares": `
      var s = eval; s("var fn = function () { return arguments.length; }; q = fn(1, 2);"); print([q, fn(1)].join());`,
    "assigns the global arguments": `
      var s = eval; print(s("(arguments) = 4; if (arguments = 5) 6;")); print(this.arguments);`,
    "assigns an arguments of its own block": `
      var s = eval; s("{ let arguments; arguments = 2; } try { throw 1 } catch (arguments) { arguments = 2; }");
      print(typeof this.arguments);`,
    "reads a member named arguments": `
      var s = eval; s("var o = { arguments: 1 }; o.arguments = 3; zz = 1;"); print([o.arguments, typeof this.arguments].join());`,
  });
});

describe("#9143 the function that runs a sloppy text", () => {
  agree({
    "is made by the built-in, whatever Function names at the call": `
      function f(Function) { return (0, eval)("arguments = 5; 6"); }
      print([f(function () { return function () { return "bad"; }; }), this.arguments].join());
      this.Function = function () { return function () { return "bad"; }; };
      print((0, eval)("arguments = 7; 8"));`,
    "leaves no trace in the text of a function it declares": `
      (0, eval)("function g(a) { zq = a } { function h(a, b) { zq = b } }"); print([String(g), String(h)].join());`,
  });
  it("runs for a strict function of a sloppy script", () =>
    printsAsNode(`
      function f() { "use strict"; var Function = 3; return (0, eval)("arguments = 5; 6"); }
      print([f(), this.arguments].join()); print("end");`));
});

it("an indirect text sees no arguments object of its caller", () =>
  printsAsNode(`
    (function () { print([(0, eval)("typeof arguments"), typeof arguments].join()); })(1);
    (function () { try { (0, eval)("arguments.length"); } catch (e) { print(e.name); } })(1);`));

describe("#9143 a replaced eval in sloppy code", () => {
  it("is what a literal call after the store runs", () =>
    printsAsNode(`
      Function("eval = String")(); function f() { var y = 1; return eval("y"); } print(f());
      Function("eval = 5")(); try { eval("1"); } catch (e) { print(e.name); }`));
  it("by the text of an eval", () =>
    printsAsNode(`(0, eval)("eval = String"); print(typeof eval("7")); print("end");`));
});

it.each([
  ["a lexical arguments of the text", `(0, eval)("let arguments; arguments = 2;");`],
  ["the object of a with", `(0, eval)("var o = { arguments: 1 }; with (o) { arguments = 2 }");`],
  ["a function that takes the name", `(0, eval)("arguments = function () {};");`],
  ["code whose text a program may read", `(0, eval)("var g = () => { arguments = 5 };");`],
])(
  "refuses a store into arguments that is %s",
  async (_label, source) => {
    expect(await preparedScriptRefusal(`"use strict"; ${source}`, "test.js", TEST262_SCRIPT)).toContain("eval");
  },
  60_000,
);

it("refuses a Function text that writes a name the script declares", async () => {
  const source = `"use strict"; var zq = 1; Function("zq = 42;")(); if (zq !== 42) throw 1;`;
  expect(await preparedScriptRefusal(source, "test.js", TEST262_SCRIPT)).toContain("Function(…)");
}, 60_000);
