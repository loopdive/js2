// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8958) `eval` with a literal text runs in the scopes of its caller, on the strict Prepared entry against Node.
import { describe, expect, it } from "vitest";
import { scriptPrintsAsNode } from "./helpers/prepared-module-agreement.js";
import { runPreparedScript, TEST262_SCRIPT } from "./helpers/prepared-script-run.js";

// A call of `console.log` with a value of unknown type compiles the whole console library; texts do not.
const PRINT = "function print(...values) { console.log(`${values.map(String).join(' ')}`); }\n";

const agree = (rows: Record<string, string>) => {
  for (const [title, source] of Object.entries(rows)) it(title, () => scriptPrintsAsNode(PRINT + source, {}));
};

describe("#8958 a block binding with the name of an outer local", () => {
  agree({
    "hides a captured parameter from closures of the block alone": `(function (f) {
      const set = (v) => { f = v; };
      { let f = 2; set(7); f++; print(f, (() => f)()); }
      print(f);
    })(5);`,
    "nests, with a function of the body called in the initializer": `(function (f) {
      { let f = ten(); f += 1; { const f = "in"; print(f); } print(f); }
      print(f);
      function ten() { return 10; }
    })(5);`,
    "is new in each iteration": `(function () {
      let x = 1; const all = [];
      for (let i = 0; i < 3; i++) { let x = i * 2; all.push(() => x++); }
      print(all[1](), all[1](), all[0](), x);
    })();`,
    "comes from a pattern": `(function (x) {
      x = 9; if (x) { let { x, y = x } = { x: 1 }; print(x + y); x = 3; print(x); }
      print(x);
    })(1);`,
    "stands in a try, a catch and a finally": `(function (x) {
      try { let x = 4; throw x; } catch (e) { let x = e + 1; print(x); } finally { let x = 6; print(x); }
      print(x);
    })(1);`,
    "holds another type, or nothing": `(function (x) {
      { let x; print(x); x = "t"; print(x); }
      x = x + 1; print(x);
    })(1);`,
    "hides a var of the body that is written": `(function () {
      var f = 1; f = 2;
      { let f = function () { return "function"; }; print(f()); }
      { let f = 3; f = "text"; print(f); }
      print(f);
    })();`,
    "is a function that calls itself": `(function (x) {
      { let x = (n) => (n ? x(n - 1) : "end"); print(x(2)); }
      print(x);
    })(1);`,
    "hides a binding of the script": `
      let x = "outside"; var before = () => x, inside, count = 0;
      { let x = "inside"; inside = () => x; }
      { let count = 5; count++; inside = [inside(), count]; }
      { let late = 1; late++; } var late;
      { let { x: [x] } = { x: ["leaf"] }; print(x); }
      print(before(), inside.join(), x, count, late);`,
    "is in its TDZ before the declaration": `(function (x) {
      { try { x; } catch (e) { print(e instanceof ReferenceError); } let x = 2; print(x); }
      print(x);
    })(1);`,
  });
});

describe("#8958 eval of a literal text", () => {
  agree({
    "reads and writes the locals, this, arguments and new.target of its caller": `
      function F(a) { let b = 2; eval("b += a; this.c = b"); print(b, this.c, eval("arguments.length; new.target === F")); }
      new F(3);`,
    "returns the completion of its statements": `(function (n) {
      print(eval("if (n) 'yes'; else 'no'"), eval("for (let i = 0; i < 3; i++) i * n"), eval("1; do { 2; break; } while (0)"));
      print(eval("var z;"), eval("5; var z = 1;"), eval("try { 7 } finally { 8 }"), eval(""), eval("switch (n) { case 2: 'c' }"));
    })(2);`,
    "declares variables in its caller": `(function () {
      eval("var x = 1; function f() { return x; }");
      print(typeof x, f()); x = 2; print(f());
    })();`,
    "keeps the bindings a strict text declares": `(function () {
      var x = 0; eval("'use strict'; var x = 1; let y = 2;"); print(x, typeof y);
    })();`,
    "updates the variable of a block function when it runs": `(function (f) {
      eval("print(f); { function f() { return 1; } } print(f());"); print(typeof f);
    })(123);`,
    "creates global variables that can be deleted": `
      (0, eval)("var made = 1; function fn() { return made; }");
      var d = Object.getOwnPropertyDescriptor(globalThis, "made");
      print(d.configurable, d.enumerable, d.writable, d.value, globalThis.fn());`,
    "runs an indirect text in the global scope": `
      (function () { var h = 1; print((0, eval)("var shown = typeof Math; shown"), h, typeof shown); })();`,
    "reads its text from a constant": `(function (v) { const text = "v * 2"; print(eval(text)); })(21);`,
    "sees the private names of its class": `
      class C { #p = 4; read() { return eval("this.#p"); } }
      print(new C().read());`,
    "throws for a var that meets a lexical binding": `(function () {
      { let x = 1; try { eval("var x = 2;"); } catch (e) { print(e.name, x); } }
    })();`,
  });
});

describe("#8958 the declarations of a text", () => {
  agree({
    "keep their value when the text runs again": `
      (function () {
        for (var i = 0; i < 3; i++) eval("var x; if (i == 0) x = 7; print(x);");
        for (i = 0; i < 2; i++) eval("print(typeof g); { function g() { return i; } }");
      })();
      function count() { (0, eval)("var seen; seen = (seen || 0) + 1; console.log(String(seen));"); }
      count(); count();`,
    "are shared by several texts": `
      eval("var a = 1;"); eval("var a; print(a);");
      (function () {
        eval("var x = 1; if (1) 2"); eval("var x; x += 1"); eval("function get() { return x; }"); print(x, get());
      })();`,
    "may store into a function of the text": `(function () {
      eval("print(f()); f = 5; print(f); function f() { return 33; }"); print(typeof f);
    })();`,
    "end where their line ends": `
      var b = 1; eval("var b\\n(print('ran'))"); print(b);
      (function (g) { eval("g\\nfunction f(){}\\n(5)"); })(function () { print("called"); });`,
    "store into a catch parameter of the name": `(function () {
      try { throw 1; } catch (e) { eval("var e = 2;"); print(e); }
    })();`,
  });
});

describe("#8958 what the rewrite of a text must not show", () => {
  agree({
    "the source of a function": `
      function f() { eval("var x = 1;"); return x; }
      f(); print(String(f));
      eval("function h(a) { return a ? h(0) : 5; } var z = 1;"); print(h.toString(), h.name, h(1));
      eval("'use strict'; function s(a) { return a; } print(String(s));");`,
    "the value that a try block had when it threw": `print(eval("try { 9; null.x } catch (e) { }"));`,
    "a statement of a finally block without a semicolon": `
      print(eval("try { 1 } finally { var c = 2 }"), c);`,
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
