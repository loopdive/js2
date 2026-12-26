// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9371 — a sloppy function's own `caller` reads `undefined` on the Prepared path, where node answers the active
// sloppy caller or `null`. Both are implementation-defined; the probes compare what a program may rely on.
import { describe, it } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

const agrees = (source: string) =>
  agreesWithNode(`var out = [];\n${source}\nout = out.join(" ");`, true, runnerOptions());

it("calls the caller back, or takes `undefined` as the extension not supported", async () => {
  await agrees(`
    var called = false;
    function test1(flag) { if (flag !== true) test2(); else called = true; }
    function test2() {
      var caller = arguments.callee.caller;
      if (caller === undefined) called = true;
      else caller(true);
    }
    test1();
    out.push(called);
  `);
}, 600_000);

// Where node's versions and this model may differ, pin this model's answer: a script that reads a function's `caller` by
// name gets the calling function or null (#9733), and the property itself holds `undefined`.
describe("#9371 — the pinned answer: a sloppy function's own caller", () => {
  it.each([
    ["a declaration's", `function g() {} var out = String(g.caller);`, "null"],
    ["an expression's", `var e = function () {}; var out = String(e.caller);`, "null"],
    ["a named expression's, read inside", `var e = function n() { return n.caller; }; var out = String(e());`, "null"],
    [
      "a running declaration's",
      `function g() { return g.caller; } function h() { return g(); } var out = String(h() === h);`,
      "true",
    ],
    ["arguments.callee's", `function g() { return arguments.callee.caller; } var out = String(g());`, "null"],
    [
      "the own descriptor's",
      `function g() {}
var d = Object.getOwnPropertyDescriptor(g, "caller");
var out = String(d.value) + d.writable + d.enumerable + d.configurable;`,
      "undefinedfalsefalsefalse",
    ],
    [
      "the own key order's",
      `function g() {} var out = String("caller" in g) + Object.getOwnPropertyNames(g).join(",");`,
      "truelength,name,caller,prototype",
    ],
  ])("%s", (_label, body, expected) => agreesWithNode(body, true, runnerOptions(), () => expected), 600_000);

  it.each([
    ["a bound function", `function g() {} var out = String(g.bind(null).hasOwnProperty("caller"));`],
    ["a method", `var o = { m() {} }; var out = String(o.m.hasOwnProperty("caller"));`],
    ["an arrow", `var a = () => 1; var out = String(a.hasOwnProperty("caller"));`],
  ])("%s owns no caller", (_label, body) => agreesWithNode(body, true, runnerOptions(), () => "false"), 600_000);
});
