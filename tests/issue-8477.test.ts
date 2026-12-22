// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8477 — the entry of a function body, a block or a case block binds the `let` and `const` names that a function made
// before their declaration reads (§14.2.3). A use before the declaration ran is a ReferenceError. Each program prints
// as node does.
import { afterEach, it, vi } from "vitest";
import { abortsAtRunTime, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 600_000;
/** Each body is a function `f<n>` of its own, called once, whose answer is printed. */
const functions = (bodies: readonly string[]): string =>
  bodies.map((body, n) => `function f${n}() { ${body} } print(f${n}());`).join("\n");
const agrees = (what: string, ...bodies: readonly string[]) =>
  it(what, async () => printsAsNode(functions(bodies)), SLOW);

agrees(
  "a hoisted function shares the binding of its body or block",
  "let self = 3; function inner() { return self; } return inner();",
  "const { a, b: [c] } = { a: 1, b: [2] }; function g() { return a + c; } return g();",
  "let n = 0; function inc() { n++; } inc(); inc(); return n;",
  "let s = ''; function add(x) { s += x; } add('a'); add('b'); s += 'c'; return s + s.length;",
  "let k; function set() { k = 5; } const u = k; set(); return u + ',' + k;",
  "let k = 1; function a() { function b() { return k; } k = 9; return b(); } return a();",
  "let k = 1; function a() { return { k }; } k = 2; return a().k;",
  "{ function g() { return k; } let k = 3; return g(); }",
  "try { throw 3; } catch (e) { const k = e; function g() { return k + e; } return g(); }",
  "let done = false; function fin() { done = true; } fin(); return done ? 'y' : 'n';",
);

agrees(
  "functions that name each other or themselves",
  "function even(n) { return n === 0 ? base : odd(n - 1); } function odd(n) { return n === 0 ? 'odd' : even(n - 1); } const base = 'even'; return even(4) + odd(4);",
  "const f = (n) => n < 2 ? 1 : n * f(n - 1); return f(5);",
  "let f = function (n) { return n < 2 ? 1 : n * f(n - 1); }; return f(5);",
  "const p = { v: 4, m() { return p.v; } }; return p.m();",
  "const g = () => k; let k = 1; k = 2; return g();",
  "const memo = {}; function fib(n) { if (n < 2) return n; if (memo[n]) return memo[n]; return memo[n] = fib(n - 1) + fib(n - 2); } return fib(20);",
);

agrees(
  "a use before the declaration is a ReferenceError, and none after it",
  "let r = ''; try { r += g(); } catch (e) { r += e.name; } const k = 1; function g() { return k; } return r + g();",
  "let r = ''; try { g(); } catch (e) { r = e.name; } let k = 1; function g() { k = 2; } g(); return r + k;",
  "let r = ''; try { g(); } catch (e) { r = e.name; } let k = 1; function g() { k += 2; k++; } g(); return r + k;",
  "let r = ''; try { g(); } catch (e) { r = e.name; } let k = 1; function g() { return typeof k; } return r + g();",
  "let r = ''; function g() { a = (r += 'x'); } try { g(); } catch (e) { return r + e.name; } let a = 1;",
  "function a() { return b(); } try { a(); } catch (e) { return e.name; } let k = 1; function b() { return k; }",
  "function g() { return k; } try { k; } catch (e) { return e.name; } let k = 1; return g();",
  "try { let a = g(); function g() { return a; } } catch (e) { return e.name; }",
  "try { const [a = g()] = []; function g() { return a; } } catch (e) { return e.name; }",
  "let r = ''; try { g(); } catch (e) { r = e.name; } const [a, { b }] = [1, { b: 2 }]; function g() { return a + b; } return r + g();",
  "try { k; } catch (e) { return e.name; } let k = 1; return k;",
  "try { { let k = k + 1; } } catch (e) { return e.name; }",
  "let r = ''; for (let i = 0; i < 2; i++) { try { typeof k; } catch (e) { r += e.name; } const k = i; r += k; } return r;",
  "a: { function g() { return k; } if (true) break a; let k = 1; } try { return g(); } catch (e) { return e.name; }",
  "let r = ''; for (let i = 0; i < 2; i++) { function g() { return k; } if (i) continue; let k = 'k'; } try { r += g(); } catch (e) { r += e.name; } return r;",
  "{ function g() { return k; } let k = 1; } return g();",
  "let r = ''; const h = () => k; try { h(); } catch (e) { r = e.name; } let k = 1; return r + h();",
);

agrees(
  "each round of a loop has its own",
  "const fs = []; for (let i = 0; i < 3; i++) { let k = i * 2; function g() { return k++; } fs.push(g); } return fs[0]() + ',' + fs[0]() + ',' + fs[2]();",
  "const fs = []; let i = 0; while (i < 3) { const k = i; fs.push(g); function g() { return k; } i++; } return fs.map((f) => f()).join();",
  "const fs = []; for (const x of [1, 2]) { const k = x; function g() { return k; } fs.push(g); } return fs[0]() + fs[1]();",
  "let r = ''; for (let j = 0; j < 2; j++) { try { r += g(); } catch (e) { r += e.name; } let k = j; r += g(); function g() { return k; } } return r;",
);

const byCase = (cases: string) =>
  `let r = ''; for (const t of [0, 1]) try { r += (() => { switch (t) { ${cases} } })(); } catch (e) { r += e.name; } return r;`;
agrees(
  "the clauses of a switch share one block, and a clause can skip the declaration",
  byCase("case 0: let s = 5; case 1: return s + 1;"),
  byCase("case 0: let s; case 1: s = 2; return s;"),
  byCase("case 0: const s = 5; case 1: return typeof s;"),
  byCase("case 0: let s = 5; case 1: s += 2; s++; return s;"),
  byCase("case 0: let k = 1; g(); case 1: return g(); function g() { return k; }"),
  "let s = 9; switch (0) { case 0: let s = 5; case 1: s = 6; } return s;",
  "let s = 1; try { switch (1) { case s: return 1; default: let s = 5; } } catch (e) { return e.name; }",
);

it(
  "a block of the script, and the bodies of methods and arrows",
  async () =>
    printsAsNode(`
    { let k = 3; function fn() { return k; } k += 1; print(fn()); }
    { try { fn2(); } catch (e) { print(e instanceof ReferenceError); } let k = 3; function fn2() { return k; } }
    switch (1) { case 0: let s = 5; case 1: try { print(s); } catch (e) { print(e.name); } }
    try { { early; let early = 1; } } catch (e) { print(e.name); }
    var q = { m() { let k = 1; function g() { return k; } return g(); } };
    print(q.m());
    class Q { m() { let k = 2; function g() { return k; } return g(); } }
    print(new Q().m());
    print((() => { let k = 3; function g() { return k; } return g(); })());
  `),
  SLOW,
);

it(
  "refuses a generator whose frame would hold such a binding",
  () =>
    abortsAtRunTime(
      "function* g() { let k = 1; function read() { return k; } yield read(); k = 2; yield read(); }\ng().next();",
      runnerOptions(),
    ),
  SLOW,
);
