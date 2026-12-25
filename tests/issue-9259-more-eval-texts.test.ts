// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9259) More `eval` and `Function` texts that run where they stand, on the Prepared entry against Node.
import { describe, it } from "vitest";
import { abortsAtRunTime, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";

const agree = (rows: Record<string, string>) => {
  for (const [title, source] of Object.entries(rows)) it(title, () => printsAsNode(`${source}\nprint("end");`));
};

describe("#9259 an eval of a text known in part", () => {
  agree({
    "makes a regular expression": `
      for (var cu of [65, 0x20, 0xd800, 0x2a, 0x2e]) {
        var x = String.fromCharCode(cu);
        try { print(eval("/a" + "/").source); var p = eval("/" + (cu === 0x2a ? "a*" : x) + "/"); print(p.source); print(p.test("A")); } catch (e) { print(e.name); }
      }`,
    "holds a line comment that a line terminator ends": `
      for (var c of ["a", "\\n", "\\u2028", "*"]) {
        var yy = 0; eval("//var " + c + "yy = -1"); print(yy); print(eval("//" + c + "yy = 5"));
      }`,
    "holds a block comment that an asterisk does not end": `
      for (var c of ["a", "\\n", "*", "/"]) {
        var xx = 0; eval("/*var " + c + "xx = 1*/"); print(xx); print(eval("/*" + c + "*/ xx + 2"));
      }`,
  });
});

describe("#9259 an eval of a text that is no program", () => {
  agree({
    "throws where the eval is called by another name": `
      var ie = eval;
      function t() { ie("'use strict'; var arguments;"); }
      try { t(); print("no"); } catch (e) { print(e.name); }`,
    "throws inside a function's text": `
      var f = new Function("a", "'use strict'; eval('public = 1;');");
      try { f(); } catch (e) { print(e.name); }`,
    "keeps the value of a text that is no string": `
      var x = {};
      print((0, eval)(x) === x);
      x = new String("1+1");
      print((0, eval)(x) === x);`,
  });
});

describe("#9259 a var whose binding the realm has already", () => {
  agree({
    "leaves the realm's value": `
      var s = eval;
      s('var parseInt;');
      print(typeof parseInt);
      (0, eval)("var NaN; var Object;");
      print(typeof Object);`,
  });
});

describe("#9259 a name that an eval declares after the code that reads it", () => {
  agree({
    "is a ReferenceError before the eval": `
      function F() { this.id = 0; this.id = func(); eval("function func(){return 'x';}"); }
      try { new F(); } catch (e) { print(e.name); }`,
    "is not defined, as the error says": `
      function F() { try { q1; } catch (e) { print(e.message); } eval("var q1 = 1;"); print(q1); }
      F();`,
    "is one of two that a statement declares": `
      function F() {
        try { a1; } catch (e) { print(e.name); } try { b1; } catch (e) { print(e.name); }
        eval("var a1 = 1;"), eval("var b1 = 2;"); print(a1 + b1);
      }
      F();
      F();`,
    "is the inherited property of the global object before the eval": `
      Object.prototype.foo9 = 7;
      function F() { print("" + foo9); eval("var foo9 = 1;"); print("" + foo9); }
      F();`,
    "is one binding in each call": `
      function F() { try { fuu; } catch (e) { print(e.name); } eval("var fuu = 1;"); print(fuu); }
      F();
      F();`,
    "leaves a name elsewhere alone": `
      function g(fuu) { return fuu; }
      function F() { print(typeof fuu); eval("var fuu = 1;"); print(fuu); }
      F();
      print(g(3));`,
  });
});

describe("#9259 an eval inside with", () => {
  agree({
    "reads the object's property": `
      var o = { x1: "s2" };
      function t() { var x1 = "s1"; with (o) { print(eval("x1")); } }
      t();
      var o2 = { x2: 2 };
      with (o2) { print(eval("x2")); }`,
    "takes the object's RegExp for none of a literal": `
      var x = "ab";
      with ({ RegExp: function (p) { this.source = "with" + p; } }) { print(eval("/" + x + "/").source); }`,
    "does not see the object where it is indirect": `
      var x1 = "g";
      with ({ x1: 2 }) { print((0, eval)("x1")); }`,
  });
});

describe("#9259 a Function text with an arguments object", () => {
  agree({
    "writes it": `
      var f = Function("arguments = 42; return arguments;");
      print(f(1,2));`,
    "reads it": `
      var f = Function("return arguments[0] + arguments.length;");
      print(f(1,2));
      print(Function("arguments[0] = 5; return arguments[0];")(1, 2));`,
  });
});

describe("#9259 a function an eval declares in a catch with a parameter of its name", () => {
  agree({
    "is a property of the global object, not the parameter's value": `
      try { throw null; } catch (err) { eval("function err(a) {}"); print("" + err); print(typeof this.err); }
      print(err.name + err.length);
      print([delete this.err, typeof err].join());`,
    "may be a generator or an async function": `
      try { throw null; } catch (err) {
        eval("function* err() {}"); eval("async function err() {}"); print("" + err);
      }
      print(typeof err);`,
  });
});

it("#9259 a function made before the eval that reads its name ends at the run-time abort", async () => {
  const source = `function F() { var h = () => x7; try { h(); } catch (e) {} eval("var x7 = 1;"); return h(); } var out = F();`;
  await abortsAtRunTime(source, runnerOptions(), undefined);
});
