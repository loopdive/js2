// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8856 — a local created with a number is stored what the dispatcher answers: a call of a closure through its name, a
// member of what `new` makes, a built-in's method, a global in its dynamic home. The local kept an f64 slot, from-ast
// got the dynamic value for it, and the function aborted (`assignment to "c" (f64) got dynamic`).
import { afterEach, expect, it, vi } from "vitest";
import {
  abortBodies,
  agreesWithNode,
  preparedOptions,
  runnerOptions,
  slotTypes,
} from "./helpers/prepared-node-agreement.js";
import { modulesAgreeWithNode } from "./helpers/prepared-module-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 900_000;

/** Bodies of functions; each answer is shown with its type. */
const BODIES = {
  "a closure called by its name": [
    "function h() { return 3 } var c = 0; c = h(); return c;",
    "function h() { return 3 } var c = 0; c += h(); return c;",
    "function h() { return '1' } var c = 1; c += h(); return c;",
    "function h() { return '5' } let c = 0; c = h(); c++; return c;",
    "function h() {} let c = 1; c = h(); return c;",
    "function h() { return -0 } let c = 1; c = h(); return 1 / c;",
    "function h() { return true } let c = false; c = h(); return c;",
    "function h() { return 3 } const k = h; let c = 0; c = k(); return c;",
    "let c = 0; c = g('abc').length; return c;",
    "let c = 0; c = (function () { return 9 })(); return c;",
    "let c = 0; c = (() => 'q')(); return c;",
    "function h() { return 3 } let c = 0; (function () { c = h(); })(); return c;",
    "function h() { return 3 } let c = 0; c = c || h(); return c;",
    "function h() { return 3 } let c = 0; c = c ? 1 : h(); return c;",
    "function h(i) { return i > 2 } let c = false, n = 0; for (var i = 0; !c; i++) { c = h(i); n++; } return n;",
    "function h() { return 'q' } let a = 1, b = 2, t = 0; t = a; a = b; b = t; a = h(); return t + b + a;",
    "function h() { return 3 } let c = 0; try { throw 1 } catch (e) { c = h(); } finally { c += h(); } return c;",
    "function h() { log += 'h'; return 2 } let c = 1; c = c + h() * L('a') + c; c += h(L('z')); return c;",
  ],
  "what new makes": [
    "let c = 0; c += new E().a; return c;",
    "let c = 0; c = new E().b; return c;",
    "let c = 0; c = new E().aliased(); return c;",
    "let c = 0; c = new Array(4).length; return c;",
    "let c = 0; c += new Uint8Array(4).length; return c;",
    "let c = 0; c = new Error('abc').message.length; return c;",
  ],
  "a built-in's method or function": [
    "let c = 0; c = Object.keys({ a: 1, b: 2 }).length; return c;",
    "let c = false; c = Array.isArray([]); return c;",
    "let c = true; c = Number.isInteger(5.5); return c;",
    "let c = 0; c = JSON.stringify({ a: 1 }).length; return c;",
    "let c = 0; c = encodeURIComponent('\\u00e9').length; return c;",
    "let c = 0; c = parseInt('12', 10); return c;",
  ],
  "a global in its dynamic home": [
    "let c = 0; c = mixed; return c;",
    "let c = 0; if (typeof mixed === 'number') c = mixed; return c;",
    "let c = 0; c += numbers; return c;",
  ],
  "a shadowed name": [
    "function top() { return 'xy' } let c = 0; c = top(); return c;",
    "const Math = { max() { return 'zz' } }; let c = 0; c = Math.max(1, 2); return c;",
    "let c = 0; c = top(); return c;",
  ],
} as const;

const PRELUDE = `var out = "", log = "", mixed = 1, numbers = 4;
const g = (x) => x + "";
function E() { this.a = 4; this.b = "s"; }
E.prototype.aliased = function () { var x = this, c = 1; c = x.a; return c; };
function top() { return 1 }
function L(x) { log += x; return 1 }
function mix() { mixed = "abc"; }
function show(v) { return typeof v + ":" + String(v) + ";"; }`;

const program = (bodies: readonly string[]): string =>
  [PRELUDE, ...bodies.map((body, i) => `function f${i}() { ${body} }\nout += show(f${i}());`), "mix();"]
    .concat(
      bodies.map((_, i) => `out += show(f${i}());`),
      "out += log;",
    )
    .join("\n");

for (const [name, bodies] of Object.entries(BODIES))
  it(`stores ${name} as node does`, async () => agreesWithNode(program(bodies), true, runnerOptions()), SLOW);

it(
  "stores the result of an imported function as node does",
  async () =>
    modulesAgreeWithNode({
      "o.mjs":
        "export function f() { return 3 }\nexport function g(o) { return o.x }\nexport default function d() { return 'd' }",
      "entry.mjs": `import d, { f, g as h } from "./o.mjs"; let out = "";
function run() { let a = 0, b = 0, c = 0; a = f(); b = h({ x: "s" }); c = d(); return a + b + c; }
out += run();`,
    }),
  SLOW,
);

const script = { ...preparedOptions(), scriptGoal: true };

it(
  "keeps a local stored typed results typed",
  async () => {
    const source = `var k = 4;
      function sq(x) { var n = 2; return n * n; }
      function f(s) { var a = 0; for (var i = 0; i < 9; i++) a = sq(i); return a; }
      function g(s) { var b = 0; b = Math.max(b, 2); b += Math.floor(s); return b; }
      function h(s) { var c = 0; c = parseInt(s, 10); c += Number(s); return c; }
      function m(s) { var d = 0; d = k; return d; }
      function r(s) { var e = 0; e = isNaN(s) ? 1 : 2; return e; }
      var out = f("1") + g("1") + h("1") + m("1") + r("1");`;
    const locals = ["f.a", "g.b", "h.c", "m.d", "r.e"];
    expect((await slotTypes(source, locals, script)).sort()).toEqual(locals.map((local) => `${local}:f64`));
  },
  SLOW,
);

it(
  "keeps a TypeScript local stored an annotated closure's result typed",
  async () => {
    const source = `export function run(): number { const h = (x: number): number => x * 2; let c = 0;
      for (let i = 0; i < 5; i++) c = c * 0.5 + h(i); return c; }`;
    const options = { ...preparedOptions(), fileName: "test.ts", allowJs: false };
    expect(await slotTypes(source, ["run.c"], options)).toEqual(["run.c:f64"]);
    expect(await abortBodies(source, options)).toEqual([]);
  },
  SLOW,
);
