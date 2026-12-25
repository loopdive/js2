// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9364 — `f.apply(x, arguments)` passes the arguments on, without an arguments object.
import { describe, expect, it } from "vitest";
import { laneOptions } from "./helpers/backend-parity.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { watFunction, watFunctionNames } from "./helpers/wat-functions.js";

const SLOW = 300_000;

const SOURCE = `
function shown(a, b) {
  return [this === undefined ? "none" : this && this.tag, arguments.length, a, b, arguments[2]].join();
}
function forward() { return this.target.apply(this, arguments); }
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
const callers = [forward, mapped, twice, looped, defaults, branch, nested, late];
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

it(
  "makes the object only for another apply",
  async () => {
    const result = await compileAfterRpc(SOURCE, { ...runnerOptions(), emitWat: true });
    expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
    const names = watFunctionNames(result.wat!);
    const callsOf = (name: string) => {
      const body = watFunction(result.wat!, names.find((candidate) => new RegExp(`\\b${name}\\b`).test(candidate))!);
      return [...body.matchAll(/\bcall (\d+)/g)].map((call) => names[Number(call[1])]!);
    };
    expect(callsOf("forward")).toContain("__builtin_apply_arguments");
    expect(callsOf("looped")).not.toContain("__builtin_apply_arguments");
  },
  SLOW,
);
