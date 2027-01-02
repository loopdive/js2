// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9364 — `f.apply(x, arguments)` passes the arguments on, without an arguments object.
import { describe, expect, it } from "vitest";
import { laneOptions } from "./helpers/backend-parity.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, runPrepared, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { watCallTargets, watFunction, watFunctionNames } from "./helpers/wat-functions.js";

const SLOW = 300_000;

const SOURCE = `
function shown(a, b) {
  return [this === undefined ? "none" : this && this.tag, arguments.length, a, b, arguments[2]].join();
}
function forward() { return this.target.apply(this, arguments); }
function restAll(...r) { return this.target.apply(this, r); }
function restSome(a,b,...r) { return this.target["apply"](this, r); }
const arrow = (tag,...r) => shown.apply({ tag }, r);
function restLoop(...r) { let text=""; for(let i=0;i<2;i++)text+=this.target.apply(this,r);return text; }
function restTwice(...r) { return this.target.apply(this,r) + this.target.apply(this,r); }
function changing(a, b) { arguments[0] = "changed"; arguments.length = 1; return a + "," + shown.apply(this, arguments); }
function mapped(a, b) { a = "assigned"; return this.target.apply(this, arguments); }
function twice() { return this.target.apply(this, arguments) + "/" + this.target.apply(null, arguments); }
function looped() { let text = ""; for (let i = 0; i < 2; i++) text += this.target.apply(this, arguments); return text; }
function defaults(a = "default", ...rest) { return this.target.apply(this, arguments) + rest.length; }
function branch(a) { return a ? this.target.apply(this, arguments) : "not called"; }
function nested() { return (() => this.target.apply(this, arguments))(); }
function late() { const list = arguments; this.target = shown; return this.target.apply(this, list); }
function keeps(a) { this.kept = arguments; arguments[0] = "kept"; return this.kept.length + this.kept[0] + a; }
function sum() { let text = ""; for (let i = 0; i < arguments.length; i++) text += arguments[i]; return text; }
class Strict { constructor(target) { this.target = target; this.tag = "strict"; } go() { return this.target.apply(this, arguments); } }
const kindOf = (list) => Object.prototype.toString.call(list) + list.length + Array.isArray(list);
const own = Object.assign(function () {}, { apply(self, list) { return "own" + (self && self.tag) + kindOf(list); } });
const stored = [];
const keeping = { apply(self, list) { stored.push(list); return stored.length + ":" + (stored[0] === list) + list[0]; } };
const callable = { apply: Function.prototype.apply };
const proxy = new Proxy(shown, { apply(target, self, list) { return "trap" + self.tag + kindOf(list) + list[0]; } });
const targets = [shown, changing, keeps, sum, own, keeping, callable, proxy, shown.bind({ tag: "bound" }, "first"), Math.max,
  String, Array, Strict, (...rest) => rest.length + rest.join("+"), {}, undefined, null, 5, "text", { apply: 1 }];
const callers = [forward, restAll, restSome, arrow, restLoop, restTwice, mapped, twice, looped, defaults, branch, nested, late];
const attempt = (f) => { try { return String(f()); } catch (e) { return e.name; } };
function answer() {
  const lines = [];
  for (const target of targets) {
    for (const call of callers) {
      const o = { target, call, tag: "o" };
      lines.push(attempt(() => o.call()), attempt(() => o.call(7)), attempt(() => o.call(1, "two", 3, 4, 5, 6)));
    }
    const o = new Strict(target);
    lines.push(attempt(() => o.go()), attempt(() => o.go(undefined, null)));
  }
  const apply = Function.prototype.apply;
  Function.prototype.apply = function (self, list) { return "replaced" + kindOf(list); };
  lines.push(attempt(() => new Strict(shown).go(1, 2)));
  lines.push(attempt(() => ({target: shown, run: restSome}).run(0, 1, 2)));
  lines.push(attempt(() => arrow("tag", 1, 2)));
  Function.prototype.apply = apply;
  return lines.join(";");
}
var out = answer();
`;

describe.each(["wasmgc", "linear"] as const)("#9364 every kind of target and caller on %s", (backend) => {
  it.each([
    ["sloppy", SOURCE],
    ["strict", `"use strict";${SOURCE}`],
  ])(
    "%s",
    async (_, source) => {
      await agreesWithNode(source, true, { ...runnerOptions(), ...laneOptions(backend) });
    },
    SLOW,
  );
});

it.each(["wasmgc", "linear"] as const)(
  "keeps the original count and a separate rest range on %s",
  async (backend) => {
    const source = `
      function nested(...a) { return a.length; }
      function describe(...a) { return [a.length, String(a[0]), a[1]].join(":"); }
      function forward(a, b = nested(7, 8), ...r) {
        return [b, arguments.length, describe.apply(null, r)].join("/");
      }
      function withObject(a, b, ...r) {
        const original = arguments;
        const copy = describe.apply(null, r);
        r[0] = 99;
        return [original.length, original[2], copy].join("/");
      }
      var out = [forward(), forward(1), forward(1, 2), forward(1, undefined, undefined),
        forward(1, undefined, 3, 4), withObject(1, 2, 3, 4)].join("|");
    `;
    await agreesWithNode(source, true, { ...runnerOptions(), ...laneOptions(backend) });
  },
  SLOW,
);

it(
  "forwards a single arguments or rest list outside loops",
  async () => {
    const result = await compileAfterRpc(SOURCE, { ...runnerOptions(), emitWat: true });
    expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
    const names = watFunctionNames(result.wat!);
    const callsOf = (name: string) => {
      const body = watFunction(result.wat!, names.find((candidate) => new RegExp(`\\b${name}\\b`).test(candidate))!);
      return watCallTargets(result.wat!, body);
    };
    expect(callsOf("forward")).toContain("__builtin_apply_arguments");
    for (const f of ["restAll", "restSome"]) expect(callsOf(f), f).toContain("__builtin_apply_arguments");
    for (const f of ["restLoop", "restTwice"]) expect(callsOf(f), f).not.toContain("__builtin_apply_arguments");
    // A private rest range has one slot. Sharing with arguments keeps both slots of defaults.
    for (const [fn, size] of [
      ["restSome", 1],
      ["defaults", 2],
    ] as const) {
      const calls = callsOf(fn);
      expect(
        calls.filter((name) => name.startsWith("__closure_vector_")),
        fn,
      ).toEqual([`__closure_vector_${size}`]);
      expect(
        calls.filter((name) => name === "__builtin_arguments"),
        fn,
      ).toHaveLength(1);
    }
    expect(callsOf("looped")).not.toContain("__builtin_apply_arguments");
  },
  SLOW,
);

// A bound argument takes the wrapper past the limit without exceeding it in the outer apply.
it.each(["wasmgc", "linear"] as const)(
  "checks the forwarded length after removing fixed parameters on %s",
  async (backend) => {
    const source = `
    function lengthOf() { return arguments.length; }
    function plain() { return lengthOf.apply(null, arguments); }
    function rest(...r) { return lengthOf.apply(null, r); }
    function skip(a, ...r) { return lengthOf.apply(null, r); }
    const fake = { apply: Function.prototype.apply };
    function invalid(...r) { return fake.apply(null, r); }
    function check(fn) {
      try { return fn.bind(null, 1).apply(null, { length: 120000 }); } catch (e) { return e.name; }
    }
    if (check(plain) !== "RangeError" || check(rest) !== "RangeError" ||
        check(skip) !== 120000 || check(invalid) !== "TypeError") throw 1;
  `;
    expect(await runPrepared(source, { ...runnerOptions(), ...laneOptions(backend) })).toBe("returned");
  },
  SLOW,
);
