// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9786) Many texts of one `eval` or `Function`, and texts that hold evals, on the strict Prepared entry against Node.
import { describe, it } from "vitest";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";

const agree = (rows: Record<string, string>) => {
  for (const [title, source] of Object.entries(rows)) it(title, () => printsAsNode(`${source}\nprint("end");`));
};

describe("#9786 tables of texts", () => {
  agree({
    "90 texts of one eval": `
      var made = 0; for (var i = 0; i < 90; i++) { var text = "{ " + i + " }"; made += eval(text); } print(made);`,
    "90 bodies of one Function": `
      var made = 0; for (var i = 0; i < 90; i++) { var text = "return " + i + " + 1"; made += Function(text)(); } print(made);`,
    "texts of two arguments of Function": `
      var s = ""; for (var p of ["a", "b", "a, b"]) for (var i = 0; i < 30; i++) s += Function(p, "return " + p[0] + " + " + i)(i);
      print(s);`,
    "a text beyond the guesses": `
      function run(t) { return eval(t); } for (var i = 0; i < 70; i++) run("{ " + i + " }");
      print(run("{ 7 }"));
      print(typeof run);`,
    "tagged templates in texts of Function": `
      function run(s) { try { return Function(s)(); } catch (e) { return e.name; } } function tag(t) { return t.raw.join("|"); } for (var e of ["tag", "none"]) print(run("return " + e + "\`x\${1}y\`"));
      print(run("return tag\`\`.length"));`,
  });
});

describe("#9786 escaped keywords", () => {
  agree({
    "`let` as a label": `
      print(eval("l\\\\u0065t: 42;"));`,
    "`let` in strict code": `
      try { eval("'use strict'; l\\\\u0065t: 42;");
      print("no"); } catch (e) { print(e.name); }`,
    "`let` as a variable": `
      (function(){ print(eval("var l\\\\u0065t = 5; l\\\\u0065t")); })();`,
    "`static` as a label": `
      (function(){ eval("st\\\\u0061tic: 42;");
      print("ok") })();`,
    "`let` in a text of a loop": `
      for (var t of ["l\\\\u0065t: 42;"]) print(eval(t));`,
    "`let` in a strict text of a loop": `
      for (var t of ["'use strict'; l\\\\u0065t: 42;"]) try { eval(t);
      print("no") } catch (e) { print(e.name) }`,
    "`let` as a label of the script": `
      l\\u0065t: 42;
      print("script");`,
    "other names in texts": `
      (function(){ for (var t of ["var l\\\\u0065t = 5; l\\\\u0065t + 1", "typeof st\\\\u0061tic", "({ g\\\\u0065t: 7 }).g\\\\u0065t", "'use strict'; var \\\\u0061sync = 4; \\\\u0061sync"]) print(eval(t)); })();`,
    "names in texts of Function": `
      for (var t of ["return l\\\\u0065t => l\\\\u0065t", "var l\\\\u0065t = () => st\\\\u0061tic; return l\\\\u0065t"]) { var f = Function(t);
      print(JSON.stringify(f + "|" + f())); }`,
  });
});

describe("#9786 evals and Function in texts", () => {
  agree({
    "Function with octals": `
      function t(c) { return eval(c); } print(JSON.stringify(String(t("Function('010')"))));
      print(t("Function('return 010')()"));
      print(typeof t("Function('a','b','return a+b+011')(1,2)")); try { t("Function('\\"use strict\\"; 010')");
      print("no") } catch (e) { print(e.name) }`,
    "Function under another binding": `
      function t(c) { return eval(c); } print(t("(function(Function){ return Function('010') })(String)"));`,
    "`new.target`": `
      function t(e){ print(eval('new.target') === e); } t(undefined); new t(t);`,
    "`new.target` in an arrow function": `
      function t(e){ print((()=>eval('new.target'))() === e); } t(undefined); new t(t);`,
    "`new.target` two texts deep": `
      function t(e){ print(eval('eval("new.target")') === e); } t(undefined); new t(t);`,
    "`new.target` three texts deep": `
      function t(e){ print(eval("eval('eval(\`new.target\`)')") === e); } t(undefined); new t(t);`,
    "`super()` in an arrow function": `
      new class extends class { } { constructor() { (()=>eval("super()"))();
      print(this === eval("this"));
      print(this === (()=>this)()); } }();`,
    "`super()` in an arrow function of a text": `
      new class extends class { } { constructor() { eval("(()=>super())()");
      print(this === eval("this")); } }();`,
    "`super()` two texts deep": `
      new class extends class { } { constructor() { eval("eval('super()')");
      print(this === eval("this")); } }();`,
    "`super.m`": `
      class A { m() { return 7; } } class B extends A { m() { return eval("eval('super.m()')"); } } print(new B().m());`,
    "a private name": `
      class B { #x = 5; g() { return eval("eval('this.#x')"); } } print(new B().g());`,
    "an unknown private name": `
      class B { g() { try { return eval("eval('this.#x')"); } catch (e) { return e.name; } } } print(new B().g());`,
    "`super` in a function": `
      function f() { try { return eval("eval('super.x')"); } catch (e) { return e.name; } } print(f());`,
    "`new.target` of a function in a text": `
      try { print(eval("(function(){ return eval('new.target') })()")); } catch (e) { print(e.name) }`,
    "`new.target` in global code": `
      try { print(eval("eval('new.target')")); } catch (e) { print(e.name) }`,
    "`new.target` in a function of Function": `
      var f = Function("return eval('new.target')");
      print(f() === undefined, new f() !== undefined);`,
    "`arguments` in a field": `
      class C { x = eval("eval('arguments')"); } try { new C();
      print("no") } catch (e) { print(e.name) }`,
  });
});

describe("#9786 a `Function` that is another one", () => {
  agree({
    "of a `with`": `
      function t(c){ with({Function: String}){ return eval(c); } } print(t("Function('010')"));`,
    "of an object of a `with`": `
      function t(c, o){ with(o){ return eval(c); } } print(t("Function('010')", {Function: String}));`,
    "of another text": `
      function u(){ eval("var Function = String"); return eval("Function('010')"); } print(u());`,
    "of a text of a parameter": `
      function u(s, c){ eval(s); return eval(c); } print(u("var Function = String", "Function('010')"));`,
  });
});

describe("#9786 functions in blocks of texts", () => {
  agree({
    "`delete` of its variable, and of the function itself": `
      var log = ""; function h() { eval(\`log += (delete q); { function q() { log += "q"; } log += (delete q); }\`); return q; } h()();
      print(log);`,
    "past a `const` of the caller": `
      function f2() { eval("{ function a() { } }"); const a = 1; return a; } print(f2());`,
    "past a `let` of the caller, called in its block": `
      function f2() { let a = 1; { let b; eval("{ function a() { return 5; } print(a()); } print(a);"); } return a; } print(f2());`,
    "past the object of a `with`": `
      function f() { function g() { return "outer"; } var o = { g: 1 }; with (o) { eval("{ function g() { return 'eval'; } }");
      print(typeof g); } print(g());
      print(o.g); } f();`,
    "a function of the text past the object of a `with`": `
      function f() { var g = 1; var o = { g: 1 }; with (o) { eval("function g() { return 'eval'; } print(typeof g);"); } print(g());
      print(o.g); } f();`,
    "one past a `let`, another as a variable": `
      function f() { let a = 1; { eval("{ function a() {} } { function b() { return 3; } }"); } return a + b(); } print(f());`,
    "in a `switch` and an `if`": `
      function f() { let a = 1; { eval("switch (1) { case 1: function a() {} print(typeof a); } if (a) function a() {} print(a);"); } return a; } print(f());`,
    "beside a `var` that a `let` refuses": `
      function f() { let a = 1; { try { eval("var a = 2; { function a() {} }"); } catch (e) { print(e.name); } } return a; } print(f());`,
    "texts of a parameter": `
      function f(t) { let a = 1; { eval(t); } return a; } print(f("{ function a() {} }"));
      print(f("a = 5"));`,
    "past a `let` of the script": `
      let q = 4; { let r; eval("{ function q() {} } print(q)"); } print(q);`,
  });
});

describe("#9786 patterns with optional names", () => {
  agree({
    "a default that is a function gets the name": `
      function f(s) { eval(s); [x = function () {}] = []; ({ y: x = () => {} } = {}); return x.name; } var x;
      print(f("var x"));
      print(f(""));`,
    "a name in parentheses gives none": `
      function f(s) { eval(s); (x) = function () {}; return typeof x + x.name; } var x;
      print(f("var x"));
      print(f(""));`,
  });
});
