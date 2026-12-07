// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7916 (#7915 S1) — %Date.prototype% and %RegExp.prototype% are complete rows: every catalog member is a realm value the
// family pins by key (`pinnedMembers`), as the wrapper families' are. Before, each held only its identity and a few
// named properties, and any other key, own-name query or prototype walk trapped in
// `…:builtins:unmodelled:%Date.prototype%` / `%RegExp.prototype%`. A member without an algorithm is still a function
// value; only its call aborts.
import { runInNewContext } from "node:vm";
import { describe, it } from "vitest";
import { abortsAtRunTime, agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 180_000;

describe("#7916: complete Date.prototype and RegExp.prototype rows", () => {
  it.each([
    [
      "a Date.prototype member's descriptor (15.2.3.3-4-120)",
      `var d = Object.getOwnPropertyDescriptor(Date.prototype, "getFullYear");
var out = [d.value === Date.prototype.getFullYear, d.writable, d.enumerable, d.configurable].join();`,
    ],
    [
      "a member without an algorithm is a function value",
      `var out = typeof Date.prototype.getDay + Date.prototype.getDay.length;`,
    ],
    [
      "an own-key query on Date.prototype",
      `var out = [Date.prototype.hasOwnProperty("toISOString"), Date.prototype.hasOwnProperty("nope")].join();`,
    ],
    ["a [[Set]] through Date.prototype (S15.6.4.2_A2_T3)", `var d = new Date(0); d.myX = 1; var out = String(d.myX);`],
    ["an Annex B Date member", `var out = typeof Date.prototype.getYear + Date.prototype.setYear.length;`],
    [
      "a RegExp.prototype member's own properties (S15.10.6.3_A8)",
      `var t = RegExp.prototype.test, n = 0;
for (var p in t) n++;
var out = [t.hasOwnProperty("length"), t.propertyIsEnumerable("length"), n].join();`,
    ],
    ["Annex B RegExp.prototype.compile", `var out = typeof /a/.compile + RegExp.prototype.compile.length;`],
    [
      "a RegExp.prototype descriptor (15.2.3.3-4-165)",
      `var d = Object.getOwnPropertyDescriptor(RegExp.prototype, "toString");
var out = [d.value === RegExp.prototype.toString, d.writable, d.enumerable, d.configurable].join();`,
    ],
    [
      "a Date.prototype member through a constructor value",
      `function f(C) { return C.prototype.toISOString; } var out = typeof f(Date);`,
    ],
    [
      "RegExp.prototype.compile through a constructor value",
      `function f(C) { return C.prototype.compile; } var out = typeof f(RegExp);`,
    ],
    [
      "Annex B toGMTString is toUTCString",
      `var out = String(Date.prototype.toGMTString === Date.prototype.toUTCString);`,
    ],
    ["a key no ES2026 Date.prototype has", `var out = String(Date.prototype.hasOwnProperty("toTemporalInstant"));`],
  ])("%s agrees with node", (_, body) => agreesWithNode(body), SLOW);

  // RegExp.prototype's `fixed` members stay fixed: the IR answers them without reading them, so a write aborts.
  it.each([
    ["a write to RegExp.prototype.exec", "RegExp.prototype.exec = function () { return null; };"],
    [
      "a redefinition of a flag accessor",
      'Object.defineProperty(RegExp.prototype, "global", { get: function () { return 1; } });',
    ],
  ])(
    "%s still aborts",
    // A fresh realm for node: the write must not reach this worker's RegExp.prototype.
    (_, source) =>
      abortsAtRunTime(`${source}\nvar k = function () { return 1; }; k();`, runnerOptions(), undefined, (body) =>
        runInNewContext(body, {}),
      ),
    SLOW,
  );

  it(
    "a call of a member without an algorithm still aborts at run time",
    () => abortsAtRunTime("new Date(0).getYear();\nvar k = function () { return 1; }; k();", runnerOptions()),
    SLOW,
  );
});
