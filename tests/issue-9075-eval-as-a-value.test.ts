// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9075) `eval` called through a value, and `eval` and `Function` with computed texts, on the strict Prepared entry
// against Node.
import { describe, it } from "vitest";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";

const agree = (rows: Record<string, string>) => {
  for (const [title, source] of Object.entries(rows)) it(title, () => printsAsNode(`${source}\nprint("end");`));
};

describe("#9075 eval through a value", () => {
  agree({
    "is not the value of a script's own let or const of its name": `
      let eval; const isNaN = () => "mine"; function fn() { eval = 1; return isNaN(1); } print([fn(), eval + 1].join());`,
    "held in a global variable": `
      var s = eval; print([s("1 + 1"), s === eval].join());
      s("var made = 3"); print([made, this.made, s(5), s()].join());`,
    "sees the globals, not the caller's locals": `
      var x = "global";
      function t() { var _e = eval; var x = "local"; return _e("x") + _e("typeof this") + (1, eval)("var y1 = x; y1"); }
      print([t(), y1].join());`,
    "from strict code": `
      "use strict"; var x;
      print([(0, eval)("x = 1"), x, (0, eval)("var x2 = 4"), x2].join());`,
    "a variable that no longer holds it": `
      var f = eval; f = function (t) { return "own " + t; };
      print([f("1")].join());`,
    "a text that is a SyntaxError": `
      var s = eval;
      try { s("'use strict'; var arguments;"); } catch (e) { print([e instanceof SyntaxError].join()); }
     `,
  });
});

describe("#9075 evals the literal rewrite did not take", () => {
  agree({
    "an argument that is no string is the result": `
      var x = {}; print([eval(x) === x, eval(1), eval(null), (0, eval)(x) === x, typeof eval(undefined)].join());
      x = new String("1+1"); print([eval(x) === x].join());`,
    "several arguments": `
      var x; eval("x = 1", "x = 2"); print([x, String(eval())].join());`,
    "a text put together from known values": `
      var x, r; x = "5+1|0===0"; r = eval(x); print([r].join()); r = eval("2*" + x + ">-1"); print([r].join());`,
    "an eval inside the text": `
      var c = 0; print([eval("while (c < 5) eval(\\"c++\\");"), c].join());
      print([1, eval("eval('2') + 1")].join());`,
    "after a declaration of the outer text": `
      var a = "str"; function t() { var a = "str1"; return eval("var a = 'str2'; eval(\\"'str2' === a\\")"); }
      print([t()].join());`,
  });
});

describe("#9075 Function", () => {
  agree({
    "called through call": `
      var planet = "mars"; var f = Function.call(this, "return this.planet;"); print([f()].join());
      try { Function.call(null, "var x / = 1;"); } catch (e) { print(e.name); }`,
    "whose body stores globals": `
      var q = Function("y5 = 5;"); q(); print([y5].join());
      function h() { var y6 = 1; Function("y6 = 3")(); return y6; } print([h(), y6].join());`,
    "whose body has an eval": `
      var g = new Function("a", "eval('public = 1;'); 'use strict'; anotherVariable = 2;"); print([g.length].join());
      g(); print([public, anotherVariable].join()); print(String(g).split("\\n").join("|"));`,
    "with arguments converted in order": `
      var i = 0; var p = { toString: function () { return "a" + (++i); } };
      var f = new Function(p, p, p, "return a1 + a2 + a3;");
      print([f(1, 2, 3), f instanceof Function, f.constructor === Function].join());`,
    "with an argument whose conversion throws": `
      var body = { toString: function () { throw 7; } };
      try { new Function(body); } catch (e) { print(String(e)); }`,
    "with a parameter of its caller": `
      function sub(t) { return new Function("return class My" + t + " extends " + t + " {}")(); }
      var A = sub("Array"), B = sub("Map"); print([A.name, new A(3).length, new B().size].join());`,
    "syntax errors in its parameters": `
      try { Function("1,1", "return this;"); } catch (e) { print(e.name); }
      try { new Function("z;x", "return this;"); } catch (e) { print(e.name); }`,
  });
});

describe("#9075 what the rewrite must not change", () => {
  agree({
    "a host object of the program's own": `
      var $262 = { evalScript: function (s) { return "own " + s; } }; print($262.evalScript("1 + 1"));`,
    "the receiver a with gives": `
      var e = eval; var o = { e: function () { return this === o; } }; var r; with (o) { r = e("1"); } print(String(r));`,
    "a delete that strict code refuses": `
      "use strict"; var o = Object.freeze([1]); print(String((0, eval)("delete o[0]")));`,
    "a guess that is wrong": `
      var s = "var y = 1"; var y = 7; function f() { eval(s); return y; } s = 5; print(String(f()));`,
    "a yield among the arguments": `
      var e = eval; function* g(e) { print(e(yield 1)); }
      var i = g(function (v) { return "own " + v; }); i.next(); i.next(5);`,
    "a function made for a new": `
      print([new new Function("this.a = 1")().a, new new Function("this.a = 1; zz = 2")().a].join());`,
    "a text with a lone surrogate": `
      print(String(Function("zq = 1; return '\ud800'")().length));`,
  });
});

describe("#9075 names of the global object", () => {
  agree({
    "a store replaces the built-in": `
      eval = 42; parseInt = 43;
      print([eval, parseInt, this.eval].join());`,
    "its functions, read through an alias": `
      var g = this; var d = Object.getOwnPropertyDescriptor(g, "decodeURI");
      print([d.value === g.decodeURI, d.writable, d.enumerable, d.configurable].join());`,
    "its constructors, read as members of this": `
      var o = Object;
      print([o === this.Object, typeof this.Array, typeof this["Math"], this.Date === Date].join());`,
  });
});
