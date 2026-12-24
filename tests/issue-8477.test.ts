// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8477 — the entry of a function body, a block or a case block binds the `let` and `const` names that a function made
// before their declaration reads (§14.2.3). A use before the declaration ran is a ReferenceError. Each program prints
// as node does.
import { afterEach, expect, it, vi } from "vitest";
import { entryLexicals } from "../src/ir/functions/entry-lexicals.js";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";
import { requiredPreparedAbortBodies } from "../src/test262/test262-prepared-entry.js";
import { ts } from "../src/ts-api.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";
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
  "let r = ''; try { k = 2; } catch (e) { r = e.name; } try { k += 2; } catch (e) { r += e.name; } let k = 1; k = 3; return r + k;",
  "let r = ''; try { g(); } catch (e) { r = e.name; } let k = 1; function g() { k += 2; k++; } g(); return r + k;",
  "let r = ''; try { g(); } catch (e) { r = e.name; } try { k ??= 1; } catch (e) { r += e.name; } let k = 0; function g() { k ||= 3; } g(); return r + k;",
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

// (#8244) A block that no function names has no entry binding: its own name hides the outer one's storage.
agrees(
  "a block's own name beside the outer one",
  "let k = 1, r = ''; { let k = 2; k += 5; r += k; } k++; return r + k;",
  "let k = 1, r = ''; { const k = 'in'; r += k; } { function g() { return r; } r += g(); } return r + k;",
  "let k = 1, r = ''; { let k = 2; { let k = 3; r += k; } r += k; } return r + k;",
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

agrees(
  "a pattern initializes its names one after the other, after its initializer ran",
  "const { a, b = a } = { a: 1 }; return a + b;",
  "try { const { a = b, b = 2 } = {}; return a; } catch (e) { return e.name; }",
  "try { const [a, b = a] = [1, a]; return b; } catch (e) { return e.name; }",
  "function h() { return a; } const { a, b = h() } = { a: 3 }; return b;",
  "function h() { return b; } try { const { a = h(), b = 1 } = {}; return a; } catch (e) { return e.name; }",
  "function h() { return a; } try { const { a } = { a: h() }; return a; } catch (e) { return e.name; }",
  "const { r = (n) => (n ? n + r(n - 1) : 0) } = {}; return r(3);",
);

agrees(
  "a function that calls another before the declaration, and one of the same name in another function",
  "try { a(); } catch (e) { print(e.name); } function a() { return b(); } function b() { return k; } let k = 1; return a();",
  "function a(n) { return n ? b(n - 1) : k; } function b(n) { return n ? a(n - 1) : k + 1; } let k = 1; return a(3);",
  "const r = (function () { function h() { return 5; } return h(); })(); function h() { return k; } let k = 1; return r + h();",
);

it(
  "a generator keeps names that nothing uses early in its frame",
  async () =>
    printsAsNode(`
    function* g(o) { const { a, b = a } = o; yield b; { let { c, d = c } = o; yield d; yield c + d; } yield a + b; }
    for (const v of g({ a: 1, c: 5 })) print(v);
    const o = { *g(p) { const { a, b = [a, 2] } = p; yield* b; yield a; } }; for (const v of o.g({ a: 1 })) print(v);
  `),
  SLOW,
);

it(
  "a function nothing calls does not refuse the program",
  async () =>
    printsAsNode(`
    function u() { const f = (a) => a + 1; const g = (b) => f(b) * 2; function h() { return g(3); } return h() + g(1); }
    function v() { const even = (n) => n === 0 ? true : odd(n - 1); const odd = (n) => n === 0 ? false : even(n - 1); return even(4); }
    function* w() { let k = 1; function h() { return k; } yield h(); }
    print("ok"); print(1);
  `),
  SLOW,
);

it(
  "a block of a try statement enters like any other",
  () =>
    printsAsNode(
      `try { function g() { return k; } let k = 1; print(k + 1); } catch (e) { print(e.name); }
try { print("t"); } finally { function h() { return m; } let m = 1; print(m + h()); }
try { throw 1; } catch (e) { print(typeof q); function q() { return n + e; } let n = 1; print(q()); }`,
    ),
  SLOW,
);

it(
  "a function that only dead code would make leaves its function in place",
  () =>
    printsAsNode(
      `function t(n) { if (false) { function g() { return m; } } let m = n * 2; return "a" + m; }
function u(n) { if (false) { function g() { return m; } } var m = n * 2; return m * 2 + 1; }
print(t(1)); print(u(2));`,
    ),
  SLOW,
);

it(
  "an async function awaits such a function's answer",
  () =>
    printsAsNode(
      `async function u() { let k = 1; function g() { return k; } print(await g()); }
u();
async function v() { const a = await g(); print(a); function g() { return k; } let k = 1; }
v().then(null, function (e) { print(e.name); });`,
    ),
  SLOW,
);

it(
  "a generator's frame keeps such a binding across a yield",
  () =>
    printsAsNode(
      [
        "function* a() { const g = () => k++; yield 0; let k = 1; yield g(); k += 10; yield g(); yield k; } for (const x of a()) print(x);",
        "function* b(n) { let k = n; function inc() { return ++k; } yield inc(); yield inc(); }",
        "const p = b(1), q = b(10); print([p, q, p, q].map((it) => it.next().value).join());",
        "function* c() { for (let i = 0; i < 2; i++) { let r; try { r = g(); } catch (e) { r = e.name; } yield r; let k = i; function g() { return k; } yield g(); } }",
        "for (const x of c()) print(x);",
        "function* d() { const fs = []; for (let i = 0; i < 4; i++) { fs.push(() => i); yield i; i++; } yield fs.map((f) => f()).join(); } for (const x of d()) print(x);",
      ].join("\n"),
    ),
  SLOW,
);

const early = (makes: string, uses = "g().next().value", declares = "let k = 3;") =>
  `${makes} let r = "none"; try { r = ${uses}; } catch (e) { r = e.name; } ${declares} return r + k;`;
agrees(
  "a generator that uses a captured binding before its declaration",
  early("function* g() { yield k; }"),
  early("const g = function* () { yield k; };"),
  early("function* g() { yield typeof k; }"),
  early("function* g() { k = 5; yield 1; }", undefined, "let k;"),
  early("function* g() { k++; yield 1; }"),
  early("function* g() { yield (() => k)(); }"),
  early("function* g(a = k) { yield a; }"),
  early("function* g() { function* h() { yield k; } yield* h(); }"),
  early("const o = { *g() { yield k; } };", "o.g().next().value"),
  "function* g() { yield 1; k += 2; yield k; } const it = g(); let r = '' + it.next().value; try { it.next(); } catch (e) { r += e.name; } let k = 3; return r + k;",
  "function* g() { yield 1; k += 2; yield k; } const it = g(); let r = '' + it.next().value; let k = 3; return r + it.next().value + k;",
  byCase("case 0: let k = 1; case 1: return (function* () { yield k; })().next().value;"),
);

it(
  "an async function rejects for such a use",
  () =>
    printsAsNode(`
    const say = (v) => print("ok " + v), fail = (e) => print("rejected " + e.name);
    function a() { const g = async () => k; g().then(say, fail); let k = 3; g().then(say, fail); } a();
    function b() { async function g() { await 0; return k; } g().then(say, fail); let k = 4; } b();
    function c() { const o = { async m() { return typeof k; } }; o.m().then(say, fail); let k = 5; } c();
    function d() { async function* g() { yield k; } g().next().then(say, fail); let k = 6; } d();
    function e(n) { switch (n) { case 0: let k = 1; case 1: (async () => k)().then(say, fail); } } e(0); e(1);
  `),
  SLOW,
);

const runs = (what: string, ...sources: readonly string[]) =>
  it.each(sources)(
    what,
    async (source) => {
      const result = await compileAfterRpc(source, { ...runnerOptions(), fileName: "test.ts" });
      expect(result.success, result.errors.map(({ message }) => message).join()).toBe(true);
      expect(() => instantiatePreparedArtifact(result).instance.exports.__module_init()).not.toThrow();
    },
    SLOW,
  );

runs(
  "an annotated function keeps the typed value of a declaration before it: %s",
  "function f(x: number): number { let self: number = x; function g(): number { return self; } return g(); } if (f(4) !== 4) throw 1;",
  "function f(x: string): number { const s: string = x; function g(): number { return s.length; } return g(); } if (f('abc') !== 3) throw 1;",
  "function f(x: number): boolean { const s: number = x; function g(): boolean { return s > 3; } return g(); } if (!f(5)) throw 1;",
);

runs(
  "a call passes the captured binding, not one of the same name at the call: %s",
  "function f(x: number): number { const a: number = x; function g(): number { return a; } { const a: number = 50; if (a > 3) return g() + a; } return 0; } if (f(1) !== 51) throw 1;",
  "function f(x: number): number { const a: number = x; function g(y: number): number { return a * y; } let r: number = 0; for (let i = 0; i < 3; i++) { const a: number = 100; r += g(i) + a; } return r; } if (f(2) !== 306) throw 1;",
  "function f(a: number): number { function g(): number { return a; } let r: number = 0; { const a: number = 50; r = g() + a; } return r; } if (f(1) !== 51) throw 1;",
  "function f(x: number): number { const e: number = x; function g(): number { return e; } let r: number = 0; try { throw 50; } catch (e) { r = g(); } return r; } if (f(1) !== 1) throw 1;",
);

runs(
  "a program without a closure can have such a binding: %s",
  "function f(n) { switch (n) { case 1: let b = 2; b++; return b; default: b = 4; return b; } } if (f(1) !== 3) throw 1;",
  "function f(n) { switch (n) { case 1: let b = 2; b++; return b; default: b = 4; return b; } } if (1 + 1 !== 2) throw 1;",
  "function f(n) { if (n) { k; } let k = 1; return k; } if (f(0) !== 1) throw 1;",
);

it.each([
  "function f(): number { let k: number = 1; function inc(): number { k++; return k; } inc(); return k; }",
  "function f(x: number): number { function g(): number { x++; return x; } let s: number = 0; { let x: number = 9; x++; s = g() + x; } return s; }",
  "function f(x: number): number { let k: number = x; function h() { return k; } function g(): number { k = 5; return 1; } h(); g(); return 1; }",
])(
  "an annotated function that writes a captured binding refuses the function around it, not the program: %s",
  async (source) => {
    const options = { ...runnerOptions(), fileName: "test.ts" };
    const result = await compileAfterRpc(`${source} if (1 + 1 !== 2) throw 1;`, options);
    expect(result.success, result.errors.map(({ message }) => message).join()).toBe(true);
    expect((requiredPreparedAbortBodies(result) ?? []).map(({ detail }) => detail)).toEqual([
      expect.stringContaining("an annotated nested function shares the written"),
    ]);
    expect(() => instantiatePreparedArtifact(result).instance.exports.__module_init()).not.toThrow();
  },
  SLOW,
);

// Printing goes through closures, and test262's harness holds some: these programs hold none.
it.each([
  ["a declaration that reads itself", "function never(n) { let x = x + 1; return x; } var out = 'ok';"],
  ["a pattern", "function never() { const { a = b, b = 2 } = {}; return a; } var out = 'ok';"],
  [
    "a clause",
    "function f(v) { switch (v) { case 0: let z = 1; return z; case 1: z = 2; return z; } } var out = 'z' + f(0);",
  ],
  ["a throw", "function f() { let x = x + 1; return x; } var out = ''; try { f(); } catch (e) { out += e.name; }"],
])("a checked binding in a program without a closure: %s", (_, program) =>
  agreesWithNode(program, true, runnerOptions()),
);

it("the calls before a declaration are found in one pass over the body", () => {
  const names = Array.from({ length: 300 }, (_, n) => n);
  const text = `{ ${names.map((n) => `function g${n}() { return k${n} + g${n + 1}(); }`).join(" ")} g0(); ${names
    .map((n) => `let k${n} = ${n};`)
    .join(" ")} }`;
  const file = "body.js";
  const host = ts.createCompilerHost({ noLib: true, allowJs: true });
  const read = host.getSourceFile;
  host.getSourceFile = (name, ...rest) =>
    name === file ? ts.createSourceFile(name, text, ts.ScriptTarget.ES2022, true) : read(name, ...rest);
  const program = ts.createProgram([file], { noLib: true, allowJs: true }, host);
  const block = program.getSourceFile(file)!.statements[0] as ts.Block;
  const start = performance.now();
  expect([...entryLexicals(block, program.getTypeChecker()).values()].every(({ checked }) => checked)).toBe(true);
  // It takes less than a second. A scan of the body for each pair of a function and a name takes minutes.
  expect(performance.now() - start).toBeLessThan(20_000);
});
