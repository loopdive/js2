// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7687 — on the Prepared whole-program path a function-level local a later store of which is evidently the dynamic
// value (the checker types it `any`, or it reads a local known to hold one) lives on the dynamic carrier instead of
// refusing the store. The join is typed-or-dynamic only, and needs evidence: a store the checker types keeps the local
// typed, and a mismatch is refused by name as before. A cycle of locals passing only typed values among themselves
// stays typed (the least fixpoint over the locals), and one dynamic source in it widens all of it.
import { afterEach, describe, expect, it, vi } from "vitest";
import { compile, type Test262CompileOptions } from "../src/test262/test262-prepared-entry.js";
import {
  abortBodies,
  agreesWithNode,
  preparedOptions,
  refusal,
  runPrepared,
  yieldToRpc,
} from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

// A script the checker does not type-check, as the test262 runner compiles one: `var val = void 0; val = 1` is valid.
const script = (): Test262CompileOptions => ({ ...preparedOptions(), skipSemanticDiagnostics: true });

// (#7682) The dynamic carrier as a closed module emits it: `projectClosedEqref` narrows its `anyref`.
const DYNAMIC = "eqref";

// The stored value is read back through `show`, so a run where it is not of the initial type is visible in `out`.
const SHOW = `var out = "";
function show(v) { return typeof v === "object" && v !== null ? "obj" + v.k : typeof v + ":" + v; }`;

const NUMBER_LOCALS = `${SHOW}
function current(state) { var ch = 0; while ((ch = state.current()) !== -1 && ch < 60) { return ch; } return ch; }
function member(state) { var min = 0, max = -1; min = state.last; return min + max; }
var pp = {};
pp.m = function (state) { var ch = 0; while ((ch = state.current()) !== -1 && ch < 60) { return ch; } return ch; };
out += show(current({ current: function () { return 65; } })) + ",";
out += show(current({ current: function () { return 30; } })) + ",";
out += show(current({ current: function () { return "s"; } })) + ",";
out += show(current({ current: function () { return undefined; } })) + ",";
out += show(current({ current: function () { return { k: 1 }; } })) + ",";
out += show(pp.m({ current: function () { return "m"; } })) + ",";
out += show(member({ last: 7 })) + "," + show(member({ last: "7" })) + "," + show(member({}));`;

const BOOLEAN_LOCALS = `${SHOW}
function eat(state) { var lookbehind = false; if (state.v >= 9) { lookbehind = state.eat(60); } return lookbehind; }
function forOf(state) {
  var isForOf = false;
  if (state.x === 1 || (isForOf = state.v >= 6 && state.is("of"))) { return isForOf; }
  return "none";
}
out += show(eat({ v: 9, eat: function (c) { return c === 60; } })) + ",";
out += show(eat({ v: 1 })) + ",";
out += show(eat({ v: 9, eat: function (c) { return "yes"; } })) + ",";
out += show(forOf({ v: 9, is: function (w) { return true; } })) + ",";
out += show(forOf({ v: 9, is: function (w) { return { k: 2 }; } })) + ",";
out += show(forOf({ v: 1 }));`;

const SLOTLESS_LOCALS = `${SHOW}
function digit(code) { var val = (void 0); if (code >= 97) { val = code - 97 + 10; } else if (code > 0) { val = Infinity; } return val; }
function element(state, e) { var elt = (void 0); if (e) { elt = null; } else { elt = state.p(); } return elt; }
function nulled(state) { var found = null; if (state.ok) { found = state.v; } return found; }
function forHead(s) { for (var nextBreak = (void 0), pos = 0; (nextBreak = s.nlb(pos)) > -1;) { pos = nextBreak; } return pos; }
function unset(ok) { var value = null; if (ok) { value = (void 0); } return value; }
out += show(digit(98)) + "," + show(digit(5)) + "," + show(digit(0)) + ",";
out += show(element({ p: function () { return { k: 3 }; } }, false)) + "," + show(element({}, true)) + ",";
out += show(nulled({ ok: true, v: 4 })) + "," + show(nulled({ ok: true, v: "w" })) + "," + show(nulled({ ok: false })) + ",";
out += show(forHead({ nlb: function (p) { if (p < 2) { return p + 1; } return -1; } })) + "," + show(unset(true)) + "," + show(unset(false));`;

const CYCLE = (fed: string) =>
  `function f(n, s) { var a = 0, b = 1; for (var i = 0; i < n; i++) { var t = a + b; a = b; b = ${fed}; } return a; }`;

const CYCLES = `${SHOW}
${CYCLE("t")}
function g(n, s) { var a = 0, b = 1; for (var i = 0; i < n; i++) { var t = a; a = b; b = s.v; } return a + t; }
function h(n, s) { var a = 0, b = 1; for (var i = 0; i < n; i++) { var t = a + b; a = b; b = t + s.v; } return a; }
out += show(f(10)) + "," + show(g(3, { v: 2 })) + "," + show(g(3, { v: "x" })) + ",";
out += show(h(4, { v: 1 })) + "," + show(h(4, { v: "x" }));`;

// Refused by name before #7687 (tests/issue-7354-t-truthiness-null.test.ts): an operand value of `&&` stored into a
// local.
const MOVED_REFUSALS = `${SHOW}
function and(b, c) { var r = 0; r = (b > 1) && c; return r; }
out += show(and(5, 7)) + "," + show(and(0, 7)) + "," + show(and(5, "c"));`;

// A member of the ambient `this` and the result of a call through it are dynamic whatever the checker types them
// (acorn's `useStrict = this.strictDirective(this.end)`, `chunkStart = this.pos`).
const THIS_MEMBERS = `${SHOW}
function P(pos, verdict) { this.end = 3; this.pos = pos; this.verdict = verdict; this.x = { k: pos }; }
P.prototype.sd = function (e) { return this.verdict === undefined ? e > 2 : this.verdict; };
P.prototype.body = function () { var useStrict = false; useStrict = this.sd(this.end); return useStrict; };
P.prototype.rs = function () { var chunkStart = 0; chunkStart = this.pos; return chunkStart; };
P.prototype.viaLocal = function () { var s = this.x; var viaS = 0; viaS = s.k; return viaS; };
var runs = [new P(0), new P("p", "yes"), new P(undefined, 0), new P({ k: 1 }, null)];
for (var i = 0; i < runs.length; i++) out += show(runs[i].body()) + "," + show(runs[i].rs()) + "," + show(runs[i].viaLocal()) + ";";`;

// More local shapes: a `let`, a local a closure stores into, `+=` on a widened local, a chain of three, a local created
// by a call of a function without a result (`Void`).
const MORE_LOCALS = `${SHOW}
function lets(o) { let x = 0; x = o.p; return x; }
function captured(o) { var c = 0; var g = function () { c = o.p; }; g(); return c; }
function plusEq(o) { var s = 0; s = o.p; s += 1; return s; }
function three(o) { var a = 0, b = 1, c = 2; for (var i = 0; i < 3; i = i + 1) { a = b; b = c; c = o.p; } return a + "|" + b + "|" + c; }
function nothing() { }
function voided(c) { var x = nothing(); if (c) { x = 1; } return x; }
out += show(lets({ p: "s" })) + "," + show(lets({})) + "," + show(captured({ p: "s" })) + "," + show(captured({ p: 1 })) + ",";
out += show(plusEq({ p: "s" })) + "," + show(plusEq({ p: 2 })) + ",";
out += show(three({ p: "s" })) + "," + show(voided(true)) + "," + show(voided(false));`;

// A script var's value is no evidence, whatever its home: a cycle of numbers through one keeps its local typed, as
// before #7687 (pinned below).
const SCRIPT_VAR_CYCLES = `${SHOW}
var count = 0;
function inc() { var cInc = 0; cInc = count + 1; count = cInc; return cInc; }
var g = 1;
function swap() { var aSwap = 1; aSwap = g; g = aSwap; return aSwap; }
inc();
out += show(inc()) + "," + show(count) + "," + show(swap()) + "," + show(g);`;

// A later store the checker types is no evidence of a dynamic value: these locals stay typed.
const TYPED_STORES = `var out = "";
function len() { var nLen = 0; var s = "abc"; nLen = s.length; var mNext = nLen; mNext = mNext + 1; return mNext; }
function bools(y) { var bNaN = false; bNaN = isNaN(y); var cAnd = true; cAnd = bNaN && y > 1; return bNaN + "," + cAnd; }
function post() { var iPost = 0, jPost = 0; jPost = iPost++; return iPost + jPost; }
out += len() + "," + bools(NaN) + "," + bools(2) + "," + post();`;

/** The slot types of the function-level locals `names` in `body` (WAT), in declaration order. */
async function slots(body: string, names: readonly string[]): Promise<string[]> {
  await yieldToRpc();
  const result = await compile(body, { ...script(), emitWat: true } as Test262CompileOptions);
  const found = [...(result.wat ?? "").matchAll(/\(local \$\$slot_(\w+) (\w+)\)/g)];
  return found.filter(([, slot]) => names.includes(slot!)).map(([, slot, type]) => `${slot}:${type}`);
}

// TypeScript locals stored a typed call result or member read: typed before #7687, and still. `[label, source, call,
// answer]`.
const TYPED_TS: readonly (readonly [string, string, string, number])[] = [
  ["a Math call", "function f(y: number): number { let x = 0; x = Math.sqrt(y); return x; }", "f(4)", 2],
  [
    "a Math call passed on",
    "function g(a: number): number { return a + 1; }\nfunction f(y: number): number { let x = 0; x = Math.sqrt(y); return g(x); }",
    "f(4)",
    3,
  ],
  ["a string length", "function f(s: string): number { let n = 0; n = s.length; return n; }", 'f("abc")', 3],
  [
    "its own recursive result",
    "function f(n: number) { let r = 0; if (n > 0) r = n + f(n - 1); return r; }\nfunction main(): number { return f(3); }",
    "main()",
    6,
  ],
  [
    "a copy of a local created with a string length",
    "function f(s: string): number { const b = s.length; let a = 0; a = b; return a; }",
    'f("abc")',
    3,
  ],
  [
    "a Math call in a loop",
    "function f(n: number): number { let r = 0; for (let i = 0; i < n; i++) { r = r + i; r = Math.abs(r); } return r; }",
    "f(4)",
    6,
  ],
];

describe("#7687 a local's storage is the join of its stores", () => {
  for (const [name, body] of [
    ["an && operand stored into a local", MOVED_REFUSALS],
    ["number locals stored a call result and a member", NUMBER_LOCALS],
    ["Boolean locals stored a call result and an &&", BOOLEAN_LOCALS],
    ["void 0 / null locals stored a number and an object", SLOTLESS_LOCALS],
    ["typed and mixed copy cycles", CYCLES],
    ["locals stored a member of this and a call through it", THIS_MEMBERS],
    ["let, captured, +=, a chain of three, a void call", MORE_LOCALS],
    ["a cycle through a script var", SCRIPT_VAR_CYCLES],
    ["locals stored typed values", TYPED_STORES],
  ] as const) {
    it(`${name}: no abort body, agrees with node`, async () => {
      expect(await abortBodies(body, script())).toEqual([]);
      await agreesWithNode(body, true, script());
    }, 240_000);
  }

  it("a copy cycle of typed values keeps its locals unboxed; one dynamic source widens the cycle", async () => {
    const slots = async (fed: string) => {
      await yieldToRpc();
      const result = await compile(`var s = { v: 3 };\n${CYCLE(fed)}\nvar r = f(10, s);`, {
        ...preparedOptions(),
        emitWat: true,
      } as Test262CompileOptions);
      return [...(result.wat ?? "").matchAll(/\(local \$\$slot_([ab]) (\w+)\)/g)].map(
        ([, slot, type]) => `${slot}:${type}`,
      );
    };
    expect(await slots("t")).toEqual(["a:f64", "b:f64"]);
    expect(await slots("t + s.v")).toEqual([`a:${DYNAMIC}`, `b:${DYNAMIC}`]);
  }, 120_000);

  it("keeps locals stored typed values typed, a cycle through a script var too", async () => {
    expect(await slots(TYPED_STORES, ["nLen", "mNext", "bNaN", "cAnd", "iPost", "jPost"])).toEqual([
      "nLen:f64",
      "mNext:f64",
      "bNaN:i32",
      "cAnd:i32",
      "iPost:f64",
      "jPost:f64",
    ]);
    expect(await slots(SCRIPT_VAR_CYCLES, ["cInc", "aSwap"])).toEqual(["cInc:f64", "aSwap:f64"]);
  }, 120_000);

  it.each(TYPED_TS)(
    "compiles a TypeScript local stored %s typed",
    async (_, source, call, answer) => {
      const options = { ...preparedOptions(), fileName: "test.ts", allowJs: false } as Test262CompileOptions;
      expect(await abortBodies(`${source}\nexport const r = ${call};`, options)).toEqual([]);
      expect(await runPrepared(`${source}\nif (${call} !== ${answer}) throw 1;`, options)).toBe("returned");
      expect(await runPrepared(`${source}\nif (${call} !== ${answer + 1}) throw 1;`, options)).toBe("threw");
    },
    120_000,
  );

  it("widens a local stored a member of this, a call through this, or a member of such a local", async () => {
    expect(await slots(THIS_MEMBERS, ["useStrict", "chunkStart", "viaS"])).toEqual([
      `useStrict:${DYNAMIC}`,
      `chunkStart:${DYNAMIC}`,
      `viaS:${DYNAMIC}`,
    ]);
  }, 120_000);

  it("a syntactically annotated local stored a dynamic value still refuses by name", async () => {
    const message = await refusal(
      `function f(state: any): number { var ch: number = 0; ch = state.current(); return ch; }\nvar r = f({ current: () => 1 });`,
      { ...preparedOptions(), fileName: "test.ts", allowJs: false } as Test262CompileOptions,
    );
    expect(message).toContain('assignment to "ch" (f64) got dynamic');
  }, 120_000);
});
