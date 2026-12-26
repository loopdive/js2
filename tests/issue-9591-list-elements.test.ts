// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #9591: a function called by its name has a typed body, which can give a number or undefined without a box, and the
 * lists of a program are known without a class in it. Each program answers as in the JS engine.
 */
import { describe, expect, it } from "vitest";
import { checkModules, engineAnswerOf, hadArrays, run, textOf } from "./helpers/sealed-programs.js";

const CASES: Readonly<Record<string, string>> = {
  "a read inside, outside and between the elements": `const a = [];
    function push(n) { a.push(n); return a.length; } function read(i) { return a[i]; }
    function test() { push(1); push(2.5); return [read(0), read(1), read(2), read(-1), read(0.5), read(NaN)].join("|"); }`,
  "elements of several types": `const a = [1, "x", null, undefined, true]; function read(i) { return a[i]; }
    function test() { var o = []; for (var i = 0; i < 6; i++) o.push(typeof read(i) + String(read(i))); return o.join(); }`,
  "a hole": `const a = [1, , 3]; function read(i) { return a[i]; }
    function test() { return [read(1) === undefined, 1 in a, a.length, read(0) + read(2)].join(); }`,
  "an index on the prototype": `const a = [1, , 3]; Array.prototype[1] = 9; function read(i) { return a[i]; }
    function test() { var r = read(1); delete Array.prototype[1]; return r; }`,
  "lists in a list": `const m = [[1, 2], [3, 4]]; function at(i, j) { return m[i][j]; }
    function test() { return at(0, 1) + at(1, 1) + String(at(1, 5)); }`,
  "a store behind the end": `const a = []; function set(i, v) { a[i] = v; }
    function test() { set(3, 1); return a.length + "," + String(a[1]) + "," + Object.keys(a).join(); }`,
  "texts and Booleans": `const a = ["ab", "c"], b = [true, false]; function s(i) { return a[i]; } function t(i) { return b[i]; }
    function test() { return s(0) + s(1) + s(2) + s(0).length + [t(0), t(1), t(2), !t(1)].join(); }`,
  "missing and more arguments": `var log = ""; function n(v) { log += v; return v; }
    function f(a, b) { return b === undefined ? a : a + b; }
    function test() { return [f(1), f(1, 2), f(), f(n(1), n(2), n(3)), log].join(); }`,
  "a function that gets a new value": `function f(a) { return a; } function g() { f = function (a) { return a * 2; }; }
    function test() { var x = f(2); g(); return x + "," + f(2); }`,
  "a call before the function's statement": `var r = f(3); function f(a) { return typeof v + a; } var v = 1;
    function test() { return r + f(1); }`,
  "this of a sloppy and a strict function": `var q = 5; function f() { return this === undefined ? "u" : typeof this; }
    function g() { "use strict"; return String(this); } function h() { return this.q; }
    function test() { return [f(), g(), h()].join(); }`,
  "results that are missing or null": `function f(a) { if (a) return 1.5; } function g(a) { return a ? 1.5 : null; }
    function test() { return [f(1), f(0), typeof f(0), f(0) + 1, g(1), g(0), typeof g(0), g(0) + 1].join(); }`,
  "results of several types": `function f(a) { if (a > 1) return a; if (a > 0) return "s"; }
    function test() { return [f(2), f(1), f(0)].join(); }`,
  "a parameter that gets a new value": `function f(a, s) { a += 1; s = s + "!"; return a + s; }
    function test() { return f(1, "x") + f("q", 2); }`,
  "the function as a value": `function f(a) { return a + 1; } var h = f;
    function test() { return h(1) + f(2) + [1, 2].map(f).join() + f.call(null, 5) + f.name + f.length; }`,
  "arguments, a spread, and default and rest parameters": `function n() { return arguments.length; } const xs = [1, 2];
    function g(a) { arguments[0] = 7; return a; } function f(a, b) { return a + b; } function d(a = 3) { return a; }
    function r(...all) { return all.length; } function test() { return [n(1, 2, 3), g(1), f(...xs), d(), d(1), r(1, 2)].join(); }`,
  "a class called like a function": `const a = [1]; class A { constructor() {} } class B {} class C { x = 1; }
    function t(f) { try { f(); return "ran"; } catch (e) { return e.name; } }
    function test() { return t(() => A()) + t(() => B()) + t(() => C()) + a[0]; }`,
  "an exception": `function f(a) { if (a) throw new TypeError("x"); return 3; }
    function test() { try { f(1); } catch (e) { return e.name + f(0); } }`,
  "a return that no run gets to": `const a = [1, 2.5]; function f(c) { if (c) return; return; return a.length; }
    function g(c) { if (c) return; return; return { x: a[0] }; }
    function test() { return String(f(0)) + g(1) + a[1]; }`,
  "an index that is never there": `const a = [1, 0]; function none(k) { throw new Error("no " + k); } var nothing;
    function get(k) { let v = a[none(k)]; if (v === undefined) v = false; return v; }
    function set(k) { let v = a[nothing[0]]; v ||= true; return v; }
    function test() { try { get("x"); } catch (e) { try { set("x"); } catch (o) { return e.message + o.name; } } }`,
  "`call` without arguments": `const a = [1, 0]; function f(x) { return x === undefined ? 5 : a[x]; }
    function test() { return f.call() + "," + f.call(null, 0); }`,
  recursion: `function fib(n) { return n < 2 ? n : fib(n - 1) + fib(n - 2); } function test() { return fib(15); }`,
};

describe("#9591 functions called by name, and lists", { timeout: 120_000 }, () => {
  it.each(Object.entries(CASES))("%s", async (_name, source) => {
    const expected = engineAnswerOf(source);
    for (const target of ["standalone", "linear"])
      expect({ target, answer: (await run(source, "real", { target })).answer }).toEqual({ target, answer: expected });
  });

  it("knows a list without a class", async () => {
    await run(`const a = [1]; function test() { return a[0]; }`);
    expect(hadArrays()).toBe(true);
  });

  it("gives and takes an element without a box", async () => {
    const text = await textOf(
      `const a = []; function read(i) { return a[i]; }
       function total() { let sum = 0; for (let i = 0; i < 9; i++) sum += read(i); return sum; }
       function test() { for (let i = 0; i < 9; i++) a.push(i); return total(); }`,
      "total__body_0",
    );
    // The one of `read`: none that puts a number in a box or takes it out.
    expect(text.match(/\bcall\b/g)).toHaveLength(1);
  });

  /** `even` and `odd` call each other last. Where one has no body for direct calls, neither may use one. */
  const PARTNERS: Readonly<Record<string, string>> = {
    "typed too": `function odd(n) { if (n === 0) return 2; return even(n - 1); }`,
    "one that asks for its arguments": `function odd(n) { const one = arguments.length; if (n === 0) return 2; return even(n - one); }`,
    "one with a default": `function odd(n, by = 1) { if (n === 0) return 2; return even(n - by); }`,
    "behind another one": `function odd(n) { if (n === 0) return 2; return next(n - 1); } function next(n, by = 1) { return even(n - by); }`,
  };
  it.each(Object.entries(PARTNERS))(
    "keeps the stack of a strict call at the end of a function: %s",
    async (_name, odd) => {
      const source = `"use strict"; const a = [1.5]; function even(n) { if (n === 0) return a[0]; return odd(n - 1); } ${odd}
      function test() { return even(300000); }`;
      const answers = await Promise.all(["standalone", "linear"].map((target) => run(source, "real", { target })));
      expect(answers.map(({ answer }) => answer)).toEqual(["1.5", "1.5"]);
    },
  );

  it("makes a body for direct calls only where it can run", async () => {
    const source = `const a = [1, 2]; function plain(i) { return a[i]; } function counted() { return a[arguments.length]; }
      function preset(i = 1) { return a[i]; } function changed(i) { return a[i]; }
      function typed(i: number): number { return a[i]; }
      function test() { const sum = plain(0) + counted(1) + preset() + changed(0) + typed(0); changed = plain; return sum; }`;
    const direct: string[] = [];
    for (const name of ["plain", "counted", "preset", "changed", "typed"])
      if ((await textOf(source, `${name}__body_0`)) !== "") direct.push(name);
    expect(direct).toEqual(["plain"]);
  });

  it("works for exported functions, a default one too", () =>
    checkModules(
      {
        "list.mjs": `const a = []; export function add(n) { a.push(n); } export function at(i) { return a[i]; }
          export default function size() { return a.length; }`,
        "main.mjs": `import size, { add, at } from "./list.mjs";
          export function test() { add(1.5); add(2); return [at(0) + at(1), at(2), size()].join(); }`,
      },
      [],
    ));
});
