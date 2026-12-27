// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10182: `eval`, `Function` and `with` in a function that never runs change nothing. */
import { describe, expect, it } from "vitest";
import { comparedWithNode } from "./helpers/functions-that-run.js";
import { check, checkScript } from "./helpers/sealed-programs.js";

const program = (top: string, use = ""): string => `
function P(x) { this.x = x; }
P.prototype.next = function () { return new P(this.x + 1); };
var last = new P(0);
${top}
function test() {
  var p = new P(1), out = [];
  for (var i = 0; i < 3; i++) p = p.next();
  last = p;
  ${use}
  return out.join() + p.x + last.x;
}`;

const NEVER: Record<string, string> = {
  "a direct `eval`": `function make(c) { var text = "new c("; return eval(text + ")"); }`,
  "one in a function in it": `function make() { return [1].map(function (c) { return eval("new P(c)"); }); }`,
  "one in a default value": `function make(c = eval("last")) { return c; }`,
  "`Function`": `function make(a) { return Function("return " + a)() || new Function(a); }`,
  "both, and a call of one from the other": `function make(a) { return eval(a); } function twice(a) { return make(a) + new Function(a)(); }`,
  "one in a method": `P.prototype.make = function (text) { return eval(text); };`,
};

/** It runs, by a call that only the last rounds of the analysis find in some of them. The instances can still be structs. */
const RUNS: Record<string, readonly [top: string, use: string, sealed?: readonly string[]]> = {
  "in a call": [`function make(a) { return eval(a); }`, `make("last.x = 's'"); out.push(typeof last.x);`, ["P"]],
  "as a getter": [`var o = { get make() { return eval("last = 5; p => 1"); } };`, `o.make; out.push(last);`],
  "as a callback": [`function make(a) { return eval(a); }`, `["last = 7"].forEach(make); out.push(last);`],
  "in a conversion": [
    `var o = { toString: function () { return eval("last = 8; 'o'"); } };`,
    `out.push("" + o, last);`,
  ],
  "one of two": [
    `function never(a) { return eval(a); } function make(a) { return Function(a)(); }`,
    `make("last = 9"); out.push(last);`,
  ],
  "at the top": [`eval("last = new P(3)"); function never(a) { return eval(a); }`, `out.push(last.x);`, ["P"]],
};

const CALLS: readonly string[] = [
  `function e(t){return eval(t)};function f(){ran()};e("f()")`,
  `function e(t){return eval(t)};var o={f(){ran()}};e("o.f()")`,
  `function e(o){with(o){f()}};e({f(){ran()}})`,
  `function e(){var f=()=>ran();with({}){(()=>eval("f()"))()}};[1].forEach(e)`,
  `function e(t){return eval(t)};var o={valueOf(){return e("f()")}};function f(){ran()};+o`,
  `function e(t){return eval(t)};function n(t){with(t){return eval("n")}};function f(){ran()};e("f")()`,
  `class A{x=eval("f()")};function f(){ran()};new A()`,
  `class A{static{eval("f()")}};function f(){ran()}`,
  `class A{static x=eval("f()")};function f(){ran()}`,
  `var o={[eval("f()")]:1};function f(){ran()}`,
];

describe("#10182 dynamic code", () => {
  it.each(Object.entries(NEVER))("that never runs leaves the layouts of a script: %s", (_name, top) =>
    checkScript(program(top), ["P"]),
  );

  it("that never runs leaves the layouts of a module", () => check(program(NEVER["a direct `eval`"]!), ["P"]));

  it("leaves the layouts where `with` never runs", () =>
    checkScript(program(`function make(o) { with (o) { return last; } }`), ["P"]));

  it.each(Object.entries(RUNS))("counts where it runs: %s", (_name, [top, use, sealed]) =>
    checkScript(program(top, use), sealed ?? []),
  );

  it.each(CALLS)("knows what runs in Node: %s", async (code) => {
    const { wrong, calls } = await comparedWithNode(code);
    expect(wrong).toEqual([]);
    expect(calls).toBeGreaterThan(0);
  });
});
