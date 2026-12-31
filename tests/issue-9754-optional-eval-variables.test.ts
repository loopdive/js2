// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9754) Variables that a direct eval may or may not give the function around it, on the strict Prepared entry against
// Node.
import { describe, it } from "vitest";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";

const agree = (rows: Record<string, string>) => {
  for (const [title, source] of Object.entries(rows)) it(title, () => printsAsNode(`${source}\nprint("end");`));
};

describe("#9754 names that only some texts declare", () => {
  agree({
    "a variable of one text and the global one of another": `
      var x = "global"; function f(s) { eval(s); return x; } print(f(""));
      print(f("var x = 'local'"));
      print(x);`,
    "`typeof` of a name without a declaration": `
      function f(s) { eval(s); return typeof x; } print(f(""));
      print(f("var x = 'local'"));
      print(f("var x;"));`,
    "a closure made before a later call": `
      var b = 1; function f(s) { eval(s); return function (a) { var d; { let c = 3; d = function () { a; }; with ({}) {}; return b; } }; } var g1 = f(""), g2 = f("var b = 2;");
      print(g1(0));
      print(g2(0));`,
    "a function, also one of a block": `
      function f(s) { eval(s); return h(1); } function h(a) { return "outer" + a; } print(f(""));
      print(f("function h(a) { return 'inner' + a + typeof this; }"));
      print(f("{ function h(a) { return 'block' + a; } }"));`,
    "functions in functions, each with its own eval": `
      function o() { var x = "o"; return function f(s) { eval(s); return function g(t) { eval(t); x += "!"; var r = [x, typeof x, delete x]; return r.concat([typeof x === "undefined" ? "none" : x]).join(); }; }; } print(o()("")(""));
      print(o()("var x = 'f'")(""));
      print(o()("")("var x = 'g'"));
      print(o()("var x = 'f'")("var x = 'g'"));`,
    "two evals of one function": `
      function f(s, t) { eval(s); eval(t); return [typeof w, typeof v].join(); } print(f("var w = 1", "var v = 1; delete w"));
      print(f("var v", "var w; delete v"));
      print(f("", ""));`,
    "an eval in a loop": `
      function f(s) { for (var i = 0; i < 3; i++) { if (i == 1) eval(s);
      print(typeof z); } } f("var z = 1; function q() {}"); f("");`,
    "an arrow function": `
      var f = (s) => { eval(s); return typeof arguments + typeof q; };
      print(f("var q = 1"));`,
    "a generator": `
      function* f(s) { eval(s); yield x; x = yield 1; yield x; } var x = 0;
      print([...f("var x = 2")].join());
      print(x);
      print([...f("")].join());
      print(x);`,
    "an indirect eval beside it sees the global name": `
      function f(s) { eval(s); return (0, eval)("typeof x") + typeof x; } print(f("var x = 1"));
      print(f(""));`,
    "a parameter of a `catch`": `
      function f(s) { "a directive"; eval(s); try { throw 1 } catch (x) { x = 5; var r = x; } return r + "," + x; } var x = 9;
      print(f("var x = 2"));
      print(f(""));`,
    "a `let` of a block": `
      function f(s) { eval(s); if (1) { let x = 3; x++; return x + g(); } function g() { return x; } } var x = 1;
      print(f("var x = 10"));
      print(f(""));`,
    "a store past the parameter of a `catch`": `
      var x = "global-x"; var log = ""; function g() { try { throw 8; } catch (x) { eval("var x = 42;"); log += x; } x = "g"; log += x; } g();
      print(x + log);`,
    "a strict function gets no names": `
      function f(s) { 'use strict'; eval(s); return typeof x; } print(f("eval('var x = 1')"));
      print(f("var x = 1"));`,
  });
});

describe("#9754 names that code reads before their text declares them", () => {
  agree({
    "in a function made before the eval": `
      function f() { var h = () => x7; try { h(); } catch (e) { print(e.name); } eval("var x7 = 1;"); return h(); }
      print(f());`,
    "a function under the name of a \`catch\` parameter": `
      (function () { try { throw 1; } catch (e) { eval("function e() {}"); print(typeof e); } print(typeof e); })();`,
  });
});

describe("#9754 names that code deletes", () => {
  agree({
    "a function that deletes itself": `
      var initial, post; (function () { eval('initial = f; delete f; post = function() { f; }; function f() { return 33; }'); }());
      print([typeof initial, initial(), initial.name, String(initial)].join()); try { post() } catch (e) { print(e.name) } print(String(post));`,
    "a `delete` in a closure": `
      function g() { return eval("var x; (function () { return delete x; })"); } var f = g();
      print([f(), f()].join());
      print(f.toString());`,
    "the variable of a loop": `
      function g() { return eval("for (var x in {}); (function () { return delete x; })"); } var f = g();
      print([f(), f()].join());`,
    "the same below a `with`": `
      function g() { return eval("with ({}) { for (var x in {}); } (function () { return delete x; })"); } var f = g();
      print([f(), f()].join());`,
    "a `delete` in the declaration": `
      (function () { eval("var x=delete(x)");
      print(1) })();`,
    "a call after the `delete`": `
      function f() { var y = 1; eval("var x = 1; function k() { return x + y; } x = 5"); var r = k(); delete k; try { k() } catch (e) { r += e.name } return r; } print(f());`,
    "a block function made again": `
      function h() { var log = ""; eval("log += delete q; { function q() { log += 'q'; } log += delete q; }"); q(); return log; } print(h());`,
    "a `delete` in a text": `
      function f(s) { eval(s); eval("var w = 3"); return [w, delete w, typeof w].join(); } print(f("var w = 1"));
      print(f("delete w"));`,
  });
});

describe("#9754 every form of a reference", () => {
  agree({
    "operators that store": `
      var x = 10; function f(s) { eval(s); x += 1; x++; ++x; x = x * 2; var n = x--; x ||= 5; x &&= x + 1; x ??= 3; return [x, n].join(); } print(f(""));
      print(x);
      print(f("var x = 1"));
      print(x);`,
    "a pattern with a default": `
      var x = 10; function f(s) { eval(s); [x, { a: x = 9 }] = [x + 1, {}]; return x; } print(f(""));
      print(x);
      print(f("var x = 1"));
      print(x);`,
    "the target of a loop": `
      var x = 10; function f(s) { eval(s); for (x of [x, x + 1]); return x; } print(f(""));
      print(x);
      print(f("var x = 1"));
      print(x);`,
    "shorthand properties": `
      var x = 10; function f(s) { eval(s); var o = { x }; ({ x } = { x: 3 }); ({ x = 5 } = {}); return \`\${x}\` + o.x; } print(f(""));
      print(x);
      print(f("var x = 1"));
      print(x);`,
    "the name of a function": `
      function f(s) { eval(s); x = function () {}; return x.name; } var x;
      print(f(""));
      print(x.name); x = 0;
      print(f("var x"));
      print(x);`,
    "calls and tagged templates": `
      function f(s) { eval(s); return x\`a\` + x(1) + (x)(2); } function x(a) { return "o" + (this === undefined ? 1 : 2); } print(f("function x() { return 'i' }"));
      print(f(""));`,
    "a comparison": `
      function f(s) { eval(s); return undefined === x; } var x = 1;
      print(f("var x"));
      print(f("var x = 2"));
      print(f("var x; var x = 3; delete x"));`,
    "functions answer their own text": `
      function f(s) { eval(s); return { m() { return x; }, a: () => x }; } var x = 0; var o = f("var x = 1");
      print(o.m() + o.a());
      print(o.a.toString());
      print(o.m.toString());`,
    "functions of a text": `
      function f(s) { return eval(s); } var x = 0;
      print(f("var x = 1; (() => x)")());
      print(f("var x = 1; ({ get a() { return x; } })").a);`,
  });
});

describe("#9754 evals in the text of an eval", () => {
  agree({
    "the value of the inner text": `
      function f(s) { return eval(s); } print(f("eval('var x = 2;'); typeof x"));
      print(f("'use strict'; eval('var x = 2;'); typeof x"));
      print(f("eval('var x = 2; typeof x')"));`,
    "names that the inner text gives the function": `
      function f(s) { eval(s); return typeof x; } print(f("eval('var x = 2;');"));
      print(f("eval('function x() {}');"));
      print(f("if (0) eval('var x = 2;');"));`,
    "three levels, and a function between": `
      function f(s) { eval(s); return typeof x; } print(f("eval(\\"eval('var x = 2;')\\");"));
      print(f("(function () { eval('var x = 2;') })();"));
      print(f("var x = 'a'; eval('var x')"));
      print(f("eval('var x = 2'); delete x"));`,
    stores: `
      function f(s) { eval(s); return x; } var x = 0;
      print(f("eval('var x = 2'); x++"));
      print(f("{ let x = 5; eval('x = 7') }"));
      print(x);`,
    "a `let` around the inner eval": `
      function f(s) { try { eval(s); } catch (e) { return e.name; } return x; } var x = 0;
      print(f("{ let x = 5; eval('var x = 7') }"));
      print(f("var x = 8"));`,
    "functions made after it": `
      function f(s) { eval(s); return (function () { return typeof x; })(); } print(f("eval('var x = 2;'); eval('x = {}')"));
      print(f("eval('function x() {} x = 1')"));`,
    "a function of the text with a variable of its own": `
      function f(s) { eval(s); return x; } var x = 0;
      print(f("function g() { eval('var x = 1'); return x; } print(g()); print(x); var x = 4; print(g())"));`,
    "beside a text without one": `
      function f(s) { eval(s); eval("eval('var x = 5')"); return x; } var x = 0;
      print(f("var x = 1"));
      print(f(""));
      print(x);`,
    "octal literals and an `eval` in a variable": `
      var evil = eval; function f(s) { try { eval(s); return true; } catch (e) { return e.name; } } print(f("var evil=eval; evil('010')"));
      print(f("'use strict'; var evil=eval; evil('010')"));
      print(f("'use strict'; eval('010')"));`,
    "in the body of `Function`": `
      print(new Function("eval('var foo = 915805'); return foo;")());
      print(new Function("eval('function foo() { return 7; }'); return foo;")()());
      print(new Function("eval('function foo() { return 7; }'); return foo;").toString().split("\\n").join("|"));`,
    "in a strict program": `
      "use strict";
      print(new Function("eval('var foo = 915805'); return foo;")()); var o = { run: eval };
      print(o.run("function test() { eval('var x = 2;'); return typeof x; } test();"));`,
    "in a function of a global text": `
      var o = { run: eval };
      print(o.run("function test() { eval('var x = 2;'); return typeof x; } test();"));
      print(String(test));`,
  });
});

describe("#9754 scopes around a reference", () => {
  agree({
    "a function that the caller declares itself": `
      function f(s) { eval(s); return h(); function h() { return "own"; } }
      print(f("function h() { return 'n'; }")); print(f(""));`,
    "the same for one text": `
      function f() { eval("function h() { return 'n'; }"); return h(); function h() { return "own"; } }
      print(f());`,
    "the same in the body of `Function`": `
      print(new Function("s", "eval('function h() { return 1; }'); return h(); function h() { return 2; }")());`,
    "a value whose code deletes the name": `
      var x = 1; function f(s) { eval(s); x = (delete x, 5); return typeof x === "undefined" ? "none" : x; }
      print(f("var x = 3")); print(f(""));`,
    "assignments in assignments, with a function's name": `
      var x = 0, y = 0; function f(s) { eval(s); x = y = function () {}; return x.name; }
      print(f("")); print(f("var x, y"));`,
    "an assignment in a function that is assigned": `
      var x = 0, y = 0; function f(s) { eval(s); x = () => y += 1; return x() + y; }
      print(f("")); print(f("var x, y = 5"));`,
    "a default of a parameter beside the eval": `
      var x = "G"; function f(s, g = () => x) { eval(s); return g() + x; }
      print(f("")); print(f("var x = 'l'"));`,
    "a default of a method's parameter": `
      var x = "G"; function f(s) { eval(s); return { m(t, a = x) { eval(t); return a + x; } }; }
      print(f("").m("")); print(f("var x = 'l'").m("var x = 'm'"));`,
    "a default beside a `var` of its name": `
      var x = 1; function f(s) { eval(s); return x + ":" + (function (a = x) { var x = 5; return a + x; })(); }
      print(f("var x = 10")); print(f(""));`,
    "a default that names a parameter, and one that names its function": `
      function f(s) { eval(s); return (function (x, a = x) { return a + x; })(2) + x + (function x(b = typeof x) { return b; })(); } var x = 1;
      print(f("var x = 10")); print(f(""));`,
    "a `with` whose object inherits the name": `
      function f(s) { eval(s); Object.prototype.x = "P"; with ({}) { var r = x; } delete Object.prototype.x; return r; }
      print(f(""));`,
    "a parameter of the function": `
      function f(x, s) { eval(s); return x; } print(f(1, "var x = 2")); print(f(1, "")); print(f(1, "function x() {}").name);`,
  });
});
