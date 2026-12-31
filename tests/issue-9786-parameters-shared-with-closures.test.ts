// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9786) Parameters and `arguments` that functions in the parameter list share with the body, on the strict Prepared entry against Node.
import { describe, it } from "vitest";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";

const agree = (rows: Record<string, string>) => {
  for (const [title, source] of Object.entries(rows)) it(title, () => printsAsNode(`${source}\nprint("end");`));
};

describe("#9786 parameters that a function in the list shares", () => {
  agree({
    "a write before the parameter is there": `
      try { ((a = (b &&= 0), b) => {})();
      print("no") } catch (e) { print(e.name) }`,
    "a plain write before it": `
      try { ((a = (b = 1), b) => {})();
      print("no") } catch (e) { print(e.name) }`,
    "an update before it": `
      try { ((a = b++, b) => {})();
      print("no") } catch (e) { print(e.name) }`,
    "a write by the function": `
      var f = (a = () => { b = 5; }, b = 2) => { a(); return b; };
      print(f());`,
    "a read after a write of the body": `
      var f = (a = () => b, b = 2) => { b++; return a(); };
      print(f());`,
    "a write by a function of a later default": `
      var f = (b, a = () => ++b) => { a(); return b; };
      print(f(3));`,
    "writes by both": `
      var f = (b, a = () => ++b) => { a(); b += 10; return a() + "," + b; };
      print(f(3));`,
    "three functions": `
      var f = (a = () => b, b) => { b = 3; var g = () => b++; g(); return a(); };
      print(f());`,
    "with `arguments`": `
      function f(b, a = () => { b = "w"; }) { a(); return b + arguments[0]; } print(f(3));`,
    "in a generator": `
      function* f(b, a = () => ++b) { yield a(); yield b; b = 9; yield a(); } print([...f(3)].join());`,
    "in a class": `
      class C { m(b, a = () => ++b) { a(); return b; } static s(a = (b = 1), b) {} constructor(q, r = () => q++) { r(); this.q = q; } } print(new C(1).m(3) + "," + new C(5).q); try { C.s(); } catch (e) { print(e.name) }`,
    "of a pattern": `
      var f = ({ x }, a = () => ++x) => { a(); return x; };
      print(f({ x: 3 }));`,
    "in a loop": `
      var f = (b = 2, a = () => ++b) => { for (let i = 0; i < 3; i++) a(); return b; };
      print(f());
      print(f(7));`,
    "a function of the body too": `
      function f(b, a = function () { return typeof b; }) { b = "s"; function b2() { b = 1; } b2(); return a(); } print(f());`,
    "a write by an eval in a default": `
      function f(x, c = eval("x = 5")) { return x + c; } print(f(1));`,
    "other reads before it": `
      function f(x = (y ??= 1), y = 2) {} try { f() } catch (e) { print(e.name) } function g(x = typeof y, y) {} try { g() } catch (e) { print(e.name) } f(1);
      print(1);`,
    "a function called in its default": `
      function f(a = (() => { b = 1; })(), b) {} try { f() } catch (e) { print(e.name) }`,
  });
});

describe("#9786 a variable of the body named as a parameter", () => {
  agree({
    "without a value": `
      var f = (a = () => b, b) => { var b; b = 7; return a(); };
      print(f(undefined, 1));`,
    "of a pattern": `
      var f = ({ a }, g = () => a) => { var a; a = 2; return g(); };
      print(f({ a: 1 }));`,
    "of a loop": `
      function f(a, g = () => a) { for (var a of [5, 6]); return g() + "," + a; } print(f(1));`,
    "in a class": `
      class C { m(a, f = () => a) { var a = 2; return f() + "," + a; } } print(new C().m(1));`,
    "in a generator": `
      function* f(a, g = () => ++a) { var a = 9; yield g(); yield a; } print([...f(1)].join());`,
    "a function": `
      function f(b, a = () => b) { function b() { return 1; } return typeof b + a(); } print(f(3));`,
    "a function and a `var`": `
      function f(b, a = () => b) { function b() { return 1; } var b; return typeof b + a(); } print(f(3));`,
    "a function over a default": `
      function f(b = 2) { function b() { return 1; } b = 5; return typeof b; } print(f(3));`,
    "a function in a class": `
      class C { m(a = 1) { function a() {} return typeof a; } } print(new C().m());`,
    "a function that is stored over": `
      class C { static #p = 1; m(a = 1, g = () => a) { function a() {} a = 3; return typeof a + g(); } } print(new C().m());`,
    "a function of a block": `
      function f(a, g = () => a) { { function a() { return 9; } } return typeof a + g(); } print(f(1));`,
    "after a return": `
      function f(a, g = () => a) { return g() + a; var a; } print(f(1));`,
    "in a `with`": `
      function f(a, g = () => a) { var o = { a: 2 }; with (o) { var a = 7; } return g() + "," + a + o.a; } print(f(1));`,
    "beside a default": `
      function f(a = 0, b = a) { var a = 3; return a + "," + b; } print(f(1));`,
    "that keeps the value": `
      function f(a, b = 1) { var a = a || 7; return a + "," + b; } print(f(0));`,
    "in a class, that keeps it": `
      class C { m(a, b = 1) { var a = a || 7; return a + "," + b; } } print(new C().m(0));`,
    "beside a rest parameter": `
      var f = (a, ...r) => { for (var a of r); return a; };
      print(f(0, 4, 5));`,
    "beside a default in a generator": `
      function* f(a, b = 1) { var a = a || 7; yield a; yield b; } print([...f()].join());`,
    "beside a pattern": `
      function f(a, { b }) { var a = 5; return arguments[0] + a + b; } print(f(1, { b: 2 }));`,
    "that a function of the body shares": `
      function f(a, b = 1) { if (b) { var a = "x"; } var g = () => a; a += "y"; return g() + b; } print(f(0));`,
    "of an object pattern": `
      function f({ a }, b = 1) { var a = a || 7; return a + "," + b; } print(f({ a: 0 }));`,
    "of an array pattern": `
      function f([a, c]) { var a = 3, c; return a + "," + c; } print(f([1, 2]));`,
  });
});

describe("#9786 a variable of an eval named as a parameter", () => {
  agree({
    "with a value": `
      function f(a, g = () => a){ eval("var a = 'z'"); return g() + a; } print(f("1"));`,
    "without one": `
      function f(a, g = () => a){ eval("var a"); a = "z"; return g() + a; } print(f("1"));`,
    "of a loop": `
      function f(a, g = () => a){ eval("for (var a of ['z']);"); return g() + a; } print(f("1"));`,
    "a function": `
      function f(a, g = () => a){ eval("function a() {}"); return typeof g() + typeof a; } print(f("1"));`,
    "`arguments`": `
      function f(g = () => arguments.length){ eval("var arguments = 9"); return g() + "," + arguments; } print(f());`,
    "a function `arguments`": `
      function f(g = () => arguments){ eval("{ function arguments() {} }"); return typeof g() + typeof arguments; } print(f());`,
    "beside a default": `
      function f(a, b = 1){ eval("var a"); return a; } print(f("1"));`,
    "after a read": `
      function f(a, b = 1){ var r = a; eval("var a = 2"); return r + "," + a; } print(f("1"));`,
    "before and after a read of the text": `
      function f(a, b = 1){ a = 5; eval("print(a); var a;print(a);"); return a; } print(f("1"));`,
    "beside a `var` of the body": `
      function f(a, b = 1){ var a; eval("var a"); return a; } print(f("1"));`,
    "two texts deep": `
      function f(a, b = 1){ eval("eval('var a = 3')"); return a + b; } print(f("1"));`,
    "in a class": `
      class C { m(a, b = 1) { eval("var a = 4"); return a; } } try { print(new C().m("1")); } catch (e) { print(e.name); }`,
    "of a text of a parameter": `
      function f(s, a = 1){ eval(s); return a; } print(f("var a = 3"));
      print(f(""));`,
    "a store alone": `
      function f(a, b = 1){ eval("a = 4"); return a + "," + arguments[0]; } print(f("1"));`,
  });
});

describe("#9786 `arguments` that an arrow function shares", () => {
  agree({
    "stored over": `
      function g8(h = () => arguments) { var arguments = 0;
      print(arguments);
      print(arguments === h());
      print(h().length); } g8();`,
    "declared alone": `
      function g9(h = () => arguments) { var arguments;
      print(typeof arguments);
      print(h() === arguments); arguments = 0;
      print(arguments === h()); } g9();`,
    "a function of the body": `
      function g(h = () => arguments) { function arguments() {} print(typeof arguments);
      print(typeof h()); } g();`,
    "stored over in the body": `
      function g() { var a = () => arguments; var b = a(); arguments = 5;
      print(a());
      print(b.length); } g(1, 2);`,
    "stored over by the arrow function": `
      function g() { var a = () => { arguments = [7]; }; a(); return arguments[0]; } print(g(1, 2));`,
    "in a generator": `
      function* g(h = () => arguments.length) { var arguments = 3; yield h(); yield arguments; } print([...g()].join());`,
    "mapped to a parameter": `
      function g(x) { var a = () => arguments; var arguments; x = 4; return a()[0] + "," + arguments.length; } print(g(1));`,
    "in strict code": `
      function g(x) { "use strict"; var a = () => arguments; x = 4; return a()[0]; } print(g(1));`,
    "a function with its own": `
      function g(h = function () { return arguments.length; }) { var arguments; return h(1, 2) + "," + typeof arguments; } print(g());`,
  });
});
