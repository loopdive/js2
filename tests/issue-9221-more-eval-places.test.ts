// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9221) Literal evals in a parameter's default, a class field, a `with` head, with a spread argument and through a
// parameter that holds `eval`, on the Prepared entry against Node.
import { describe, expect, it } from "vitest";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";

const agree = (rows: Record<string, string>) => {
  for (const [title, source] of Object.entries(rows))
    it(title, () => printsAsNode(`${source}\nprint("end");`), 120_000);
};

describe("#9221 a var that an eval in a parameter's default declares", () => {
  agree({
    "is seen by closures of the parameters and the body": `
      var x = "out", p, q, b;
      (function (_ = p = function () { return x; }, __ = (eval('var x = "in";'), q = function () { return x; })) {
        b = function () { return x; };
      })();
      print([p(), q(), b(), x].join());`,
    "is seen through a rest pattern of a generator": `
      var x = "out", p, q;
      (function* (_ = p = function () { return x; }, ...[__ = (eval('var x = "in";'), q = () => x)]) {})().next();
      print([p(), q(), x].join());`,
    "is not there where the argument is": `
      var x = "out";
      function f(a, b = eval("var x = a; x + 1"), c) { return [a, b, c, x, arguments.length].join(); }
      print([f(1), f(1, 2, 3), f(4), f.length, x].join(" "));`,
    "is one of its own in each call": `
      var x = "out", all = [];
      function f(a = (eval('var x = "in" + all.length'), 0)) {
        all.push(() => x);
        if (all.length < 3) f(all.length === 1 ? 9 : undefined);
        return x;
      }
      print(f() + all.map((g) => g()));`,
    "works in methods, constructors and arrow functions": `
      var x = "out";
      var o = { m(a = eval("var x; x")) { return [a, x].join(); }, *g(a = (eval("var x = 3"), x)) { yield a; yield x; } };
      class C { constructor(a = eval("var x = 5; x")) { this.a = [a, x].join(); } }
      const h = (a = eval("var x = 6, y = 7; y")) => [a, x].join();
      print([o.m(), o.m(1), [...o.g()], new C().a, new C(1).a, h(), h(1)].join(" "));`,
    "leaves the statement around a read alone": `
      var x = "out";
      function f(a = eval("var x = 1; ({ x }).x"), b = eval("var y = 2; y")) {
        let s = 0
        x
        return [a, b, x, s, ((x) => x)(8)].join();
      }
      print(f());`,
    "does not change the function's text": `
      var x = 1; function f(a = eval("var x = 2"), b) { return x; } print(f() + String(f));`,
    "may not have a parameter's name": `
      function f(a, b = eval("var a = 1")) {} try { f(); print("no"); } catch (e) { print(e.name); }`,
  });

  const aborts = (rows: Record<string, string>) => {
    for (const [title, source] of Object.entries(rows))
      it(
        `aborts where ${title}`,
        () => expect(printsAsNode(`print("start"); ${source}`)).rejects.toThrow("unreachable"),
        120_000,
      );
  };
  aborts({
    "code stores into the name": `
      var x = 0; function f(a = eval("var x = 1")) { x = 2; return x; } print(f()); print(x);`,
    "a text from outside the function may name it": `
      var x = "out", s = "x"; function f(a = eval("var x = 1; 2"), b = eval(s)) { return b + "" + x; } print(f());`,
    "a function would show the name it was given": `
      var x = "out"; function f(a = eval("var x = function () {}")) { return x.name; } print(f());`,
    "a missing argument may be found on a prototype": `
      Array.prototype[1] = 8; var x = "out"; function f(a = eval("var x = 1; x"), b) { return a + x + b; } print(f() + "");`,
  });
  agree({
    "stands in a pattern of a list without defaults (#9742)": `
      var x = "out"; function f({ a = eval("var x = 1; 2") }) { return a + x; } print(f({}));`,
    "leaves a method's computed key alone": `
      var x = "k", o = { [x](a = eval("var x = 1; x")) { return a + x; } }; print(o.k() + x);`,
  });
});

describe("#9221 an eval in other places", () => {
  agree({
    "of a class field runs an indirect text in the global scope": `
      var arguments = 1;
      class C { x = (0, eval)("arguments;"); #y = (0, eval)("this === globalThis"); y() { return this.#y; } }
      print([new C().x, new C().y()].join());`,
    "through a parameter that holds it or another function": `
      var text = "(class { get #m() { return 'm'; } read(o) { return o.#m; } })";
      function make(run) { return new (run(text))(); }
      var a = make(eval), b = make(eval); print(a.read(a) + b.read(b));
      try { a.read(b); print("no"); } catch (e) { print(e.name); }
      function call(run, value) { return run(value); } print([call(eval, 5), call((x) => x + 1, 5)].join());`,
    "of a with head declares outside its object": `
      var x = 0, o = { x: 2 }, before = () => x, head, body;
      with (eval("var x = 1;"), head = function () { return x; }, o) var x = 3, _ = (body = function () { return x; });
      print([before(), head(), body(), o.x].join());`,
    "with spread and other arguments": `
      var n = 0, none = { [Symbol.iterator]() { return { next() { n++; return { done: true }; } }; } }, x = "global";
      (function () {
        var x = "local"; eval(...none, "x = 0;"); print(x); eval("x = 5;", ...none); print(x); eval("x = 6;", n += 9); print(x);
      })();
      print(x + n);`,
  });
});

describe("#9221 texts", () => {
  agree({
    "that start with a hashbang comment, in strict code": `
      (function () { "use strict"; print([eval("#!\\n"), eval("#!\\n1"), eval("#!"), eval("#!2\\n")].join()); })();`,
    "with an invalid regular expression": `
      for (const run of [() => eval("/(?<a/u"), () => eval("/(?<a\\uD801>.)/"), () => eval("/a/gg")])
        try { run(); print("no"); } catch (e) { print(e.name); }`,
  });
});
