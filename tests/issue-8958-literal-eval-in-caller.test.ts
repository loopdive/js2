// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8958) `eval` with a literal text runs in the scopes of its caller, on the strict Prepared entry against Node.
import { describe, expect, it } from "vitest";
import { scriptPrintsAsNode } from "./helpers/prepared-module-agreement.js";
import { runPreparedScript, TEST262_SCRIPT } from "./helpers/prepared-script-run.js";

const agree = (rows: Record<string, string>) => {
  for (const [title, source] of Object.entries(rows)) it(title, () => scriptPrintsAsNode(source, {}));
};

describe("#8958 a block binding with the name of an outer local", () => {
  agree({
    "hides a captured parameter from closures of the block alone": `(function (f) {
      const set = (v) => { f = v; };
      { let f = 2; set(7); f++; console.log(f, (() => f)()); }
      console.log(f);
    })(5);`,
    "nests, with a function of the body called in the initializer": `(function (f) {
      { let f = ten(); f += 1; { const f = "in"; console.log(f); } console.log(f); }
      console.log(f);
      function ten() { return 10; }
    })(5);`,
    "is new in each iteration": `(function () {
      let x = 1; const all = [];
      for (let i = 0; i < 3; i++) { let x = i * 2; all.push(() => x++); }
      console.log(all[1](), all[1](), all[0](), x);
    })();`,
    "comes from a pattern": `(function (x) {
      x = 9; if (x) { let { x, y = x } = { x: 1 }; console.log(x + y); x = 3; console.log(x); }
      console.log(x);
    })(1);`,
    "stands in a try, a catch and a finally": `(function (x) {
      try { let x = 4; throw x; } catch (e) { let x = e + 1; console.log(x); } finally { let x = 6; console.log(x); }
      console.log(x);
    })(1);`,
    "holds another type, or nothing": `(function (x) {
      { let x; console.log(x); x = "t"; console.log(x); }
      x = x + 1; console.log(x);
    })(1);`,
    "hides a var of the body that is written": `(function () {
      var f = 1; f = 2;
      { let f = function () { return "function"; }; console.log(f()); }
      { let f = 3; f = "text"; console.log(f); }
      console.log(f);
    })();`,
    "is a function that calls itself": `(function (x) {
      { let x = (n) => (n ? x(n - 1) : "end"); console.log(x(2)); }
      console.log(x);
    })(1);`,
    "hides a binding of the script": `
      let x = "outside"; var before = () => x, inside, count = 0;
      { let x = "inside"; inside = () => x; }
      { let count = 5; count++; inside = [inside(), count]; }
      { let late = 1; late++; } var late;
      { let { x: [x] } = { x: ["leaf"] }; console.log(x); }
      console.log(before(), inside.join(), x, count, late);`,
    "is in its TDZ before the declaration": `(function (x) {
      { try { x; } catch (e) { console.log(e instanceof ReferenceError); } let x = 2; console.log(x); }
      console.log(x);
    })(1);`,
  });
});

describe("#8958 eval of a literal text", () => {
  agree({
    "reads and writes the locals, this, arguments and new.target of its caller": `
      function F(a) { let b = 2; eval("b += a; this.c = b"); console.log(b, this.c, eval("arguments.length; new.target === F")); }
      new F(3);`,
    "returns the completion of its statements": `(function (n) {
      console.log(eval("if (n) 'yes'; else 'no'"), eval("for (let i = 0; i < 3; i++) i * n"), eval("1; do { 2; break; } while (0)"));
      console.log(eval("var z;"), eval("5; var z = 1;"), eval("try { 7 } finally { 8 }"), eval(""), eval("switch (n) { case 2: 'c' }"));
    })(2);`,
    "declares variables in its caller": `(function () {
      eval("var x = 1; function f() { return x; }");
      console.log(typeof x, f()); x = 2; console.log(f());
    })();`,
    "keeps the bindings a strict text declares": `(function () {
      var x = 0; eval("'use strict'; var x = 1; let y = 2;"); console.log(x, typeof y);
    })();`,
    "updates the variable of a block function when it runs": `(function (f) {
      eval("console.log(f); { function f() { return 1; } } console.log(f());"); console.log(typeof f);
    })(123);`,
    "creates global variables that can be deleted": `
      (0, eval)("var made = 1; function fn() { return made; }");
      var d = Object.getOwnPropertyDescriptor(globalThis, "made");
      console.log(d.configurable, d.enumerable, d.writable, d.value, globalThis.fn());`,
    "runs an indirect text in the global scope": `
      (function () { var h = 1; console.log((0, eval)("var shown = typeof Math; shown"), h, typeof shown); })();`,
    "reads its text from a constant": `(function (v) { const text = "v * 2"; console.log(eval(text)); })(21);`,
    "sees the private names of its class": `
      class C { #p = 4; read() { return eval("this.#p"); } }
      console.log(new C().read());`,
    "throws for a var that meets a lexical binding": `(function () {
      { let x = 1; try { eval("var x = 2;"); } catch (e) { console.log(e.name, x); } }
    })();`,
  });
});

describe("#8958 the declarations of a text", () => {
  agree({
    "keep their value when the text runs again": `
      (function () {
        for (var i = 0; i < 3; i++) eval("var x; if (i == 0) x = 7; console.log(x);");
        for (i = 0; i < 2; i++) eval("console.log(typeof g); { function g() { return i; } }");
      })();
      function count() { (0, eval)("var seen; seen = (seen || 0) + 1; console.log(seen);"); }
      count(); count();`,
    "are shared by several texts": `
      eval("var a = 1;"); eval("var a; console.log(a);");
      (function () {
        eval("var x = 1; if (1) 2"); eval("var x; x += 1"); eval("function get() { return x; }"); console.log(x, get());
      })();`,
    "may store into a function of the text": `(function () {
      eval("console.log(f()); f = 5; console.log(f); function f() { return 33; }"); console.log(typeof f);
    })();`,
    "end where their line ends": `
      var b = 1; eval("var b\\n(console.log('ran'))"); console.log(b);
      (function (g) { eval("g\\nfunction f(){}\\n(5)"); })(function () { console.log("called"); });`,
    "store into a catch parameter of the name": `(function () {
      try { throw 1; } catch (e) { eval("var e = 2;"); console.log(e); }
    })();`,
  });
});

describe("#8958 what the rewrite of a text must not show", () => {
  agree({
    "the source of a function": `
      function f() { eval("var x = 1;"); return x; }
      f(); console.log(String(f));
      eval("function h(a) { return a ? h(0) : 5; } var z = 1;"); console.log(h.toString(), h.name, h(1));
      eval("'use strict'; function s(a) { return a; } console.log(String(s));");`,
    "the value that a try block had when it threw": `console.log(eval("try { 9; null.x } catch (e) { }"));`,
    "a statement of a finally block without a semicolon": `
      console.log(eval("try { 1 } finally { var c = 2 }"), c);`,
  });

  // Scripts that check themselves: the checker reports a read of an undeclared or uninitialized name.
  it.each([
    [
      "an earlier text means the outer binding of a name a later one declares",
      `var q = "outer";
      (function () { if (eval("q") !== "outer") throw 1; eval("var q = 1;"); if (q !== 1) throw 2; })();`,
    ],
    [
      "an earlier text finds no binding of a name a later one declares",
      `(function () {
        try { eval("late"); throw 1; } catch (e) { if (!(e instanceof ReferenceError)) throw e; }
        eval("var late = 1;"); if (late !== 1) throw 2;
      })();`,
    ],
    [
      "an indirect text sees no var of a direct one",
      `(function () { eval("var y = 1;"); if ((0, eval)("typeof y") + y !== "undefined1") throw 1; })();`,
    ],
    ["a default value that reads a later parameter, never called", `(function (a = eval("b"), b = 2) { return a; });`],
  ])("%s", async (_title, source) => {
    expect(await runPreparedScript(source, "test.js", TEST262_SCRIPT)).toBe("returned");
  });

  // These abort rather than run the text with the wrong bindings.
  it.each([
    ["an indirect text sees no arguments object", `(function () { (0, eval)("typeof arguments"); })();`],
    [
      "a function is no value of a catch parameter",
      `(function () { try { throw 1; } catch (e) { eval("function e() {}"); if (typeof e !== "number") return; } })();`,
    ],
    ["a held text may change", `(function () { let t = "1"; eval("\\u0074 = '2'"); return eval(t); })();`],
    [
      "a name of the rewrite is the program's",
      `(function () { var __js2wasm_inlined_completion = 5; return eval("if (1) 2"); })();`,
    ],
  ])("%s", async (_title, source) => {
    await expect(runPreparedScript(source, "test.js", TEST262_SCRIPT)).rejects.toThrow("RuntimeError");
  });
});
