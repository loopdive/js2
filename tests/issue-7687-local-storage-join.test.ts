// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7687 — on the Prepared whole-program path a function-level local's storage is the join of all its stores. A local
// created with a number, a Boolean, `undefined` or `null` and stored a value that may be the dynamic one later lives
// on the dynamic carrier instead of refusing the store; a cycle of locals passing only typed values among themselves
// stays typed (the least fixpoint), and one dynamic source in it widens all of it.
import { afterEach, describe, expect, it, vi } from "vitest";
import { compile, type Test262CompileOptions } from "../src/test262/test262-prepared-entry.js";
import {
  abortBodies,
  agreesWithNode,
  preparedOptions,
  refusal,
  yieldToRpc,
} from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

// A script the checker does not type-check, as the test262 runner compiles one: `var val = void 0; val = 1` is valid.
const script = (): Test262CompileOptions => ({ ...preparedOptions(), skipSemanticDiagnostics: true });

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
out += show(digit(98)) + "," + show(digit(5)) + "," + show(digit(0)) + ",";
out += show(element({ p: function () { return { k: 3 }; } }, false)) + "," + show(element({}, true)) + ",";
out += show(nulled({ ok: true, v: 4 })) + "," + show(nulled({ ok: true, v: "w" })) + "," + show(nulled({ ok: false }));`;

const CYCLE = (fed: string) =>
  `function f(n, s) { var a = 0, b = 1; for (var i = 0; i < n; i++) { var t = a + b; a = b; b = ${fed}; } return a; }`;

const CYCLES = `${SHOW}
${CYCLE("t")}
function g(n, s) { var a = 0, b = 1; for (var i = 0; i < n; i++) { var t = a; a = b; b = s.v; } return a + t; }
function h(n, s) { var a = 0, b = 1; for (var i = 0; i < n; i++) { var t = a + b; a = b; b = t + s.v; } return a; }
out += show(f(10)) + "," + show(g(3, { v: 2 })) + "," + show(g(3, { v: "x" })) + ",";
out += show(h(4, { v: 1 })) + "," + show(h(4, { v: "x" }));`;

// Refused by name before #7687 (tests/issue-7354-h-script-var-dynamic-home.test.ts, issue-7354-t-truthiness-null):
// the value of a script var's dynamic home, and an operand value of `&&`, stored into a local.
const MOVED_REFUSALS = `${SHOW}
var e = f0(); var x = 1; function f0() { return x; } function k() { var t = 0; t = x; return t; }
function and(b, c) { var r = 0; r = (b > 1) && c; return r; }
out += show(e) + "," + show(k()) + "," + show(and(5, 7)) + "," + show(and(0, 7)) + "," + show(and(5, "c"));`;

describe("#7687 a local's storage is the join of its stores", () => {
  for (const [name, body] of [
    ["a dynamic home's value and an && operand stored into a local", MOVED_REFUSALS],
    ["number locals stored a call result and a member", NUMBER_LOCALS],
    ["Boolean locals stored a call result and an &&", BOOLEAN_LOCALS],
    ["void 0 / null locals stored a number and an object", SLOTLESS_LOCALS],
    ["typed and mixed copy cycles", CYCLES],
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
    expect(await slots("t + s.v")).toEqual(["a:externref", "b:externref"]);
  }, 120_000);

  it("a syntactically annotated local stored a dynamic value still refuses by name", async () => {
    const message = await refusal(
      `function f(state: any): number { var ch: number = 0; ch = state.current(); return ch; }\nvar r = f({ current: () => 1 });`,
      { ...preparedOptions(), fileName: "test.ts", allowJs: false } as Test262CompileOptions,
    );
    expect(message).toContain('assignment to "ch" (f64) got dynamic');
  }, 120_000);
});
