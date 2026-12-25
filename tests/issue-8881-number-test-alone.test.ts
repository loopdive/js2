// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8881 — A site that converts an untyped value to a Number tests for a Number alone, and the program's one shared
// function converts everything else. The answers are node's; what a site costs is read from the module.
import { describe, expect, it } from "vitest";
import { compile } from "../src/test262/test262-prepared-entry.js";
import { agreesWithNode, freshRealmOut, runnerOptions, yieldToRpc } from "./helpers/prepared-node-agreement.js";
import { watCallTargets, watFunction } from "./helpers/wat-functions.js";

/** One value of every kind ToNumber tells apart; `trace` records the conversions. */
const VALUES = [
  "3",
  "-0",
  "2.5",
  "NaN",
  "4294967297",
  "'12'",
  "''",
  "' 0x10 '",
  "'q'",
  "true",
  "false",
  "undefined",
  "null",
  "[]",
  "[7]",
  "({})",
  "function () {}",
  "new Number(6)",
  "({ valueOf: function () { trace += 'v'; return 5; } })",
  "({ valueOf: function () { trace += 'o'; return {}; }, toString: function () { trace += 't'; return '9'; } })",
  "({ valueOf: function () { trace += 'x'; throw 8; } })",
  "({ valueOf: function () { return {}; }, toString: function () { return {}; } })",
];

const everyPair = (setup: string, extra: readonly string[] = []) => `var trace = "", out = "";
${setup}
function show(v) { return v === 0 && 1 / v < 0 ? "-0" : typeof v + String(v); }
function run(a, b) {
  var c = a, d = a;
  return [a - b, a * b, a & b, a << b, a >>> b, -a, +b, ~a, ++c, d--, d].map(show).join();
}
var values = [${[...VALUES, ...extra].join(", ")}];
for (var i = 0; i < values.length; i++) for (var j = 0; j < values.length; j++) {
  try { out += run(values[i], values[j]); } catch (e) { out += typeof e == "number" ? e : e instanceof TypeError; }
  out += trace + ";";
  trace = "";
}`;

describe("#8881 — ToNumber of an untyped value", { timeout: 600_000 }, () => {
  it("answers as node for every pair of kinds, converting left before right", () =>
    agreesWithNode(everyPair(""), true, runnerOptions(), freshRealmOut));

  it("answers as node where the program holds Symbols", () =>
    agreesWithNode(
      everyPair("", ["Symbol('s')", "({ [Symbol.toPrimitive]: function (hint) { trace += hint; return '4'; } })"]),
      true,
      runnerOptions(),
      freshRealmOut,
    ));

  // (#9380) The realm's console and iteration hold Symbols, so most programs do.
  it.each(["", "Symbol('s');"])("tests for a Number alone at the site: %s", async (more) => {
    await yieldToRpc();
    const source = `function low(v) { return v & 255; }
var out = low({ valueOf: function () { return low(511) + low; } });${more}`;
    const { success, wat } = await compile(source, { ...runnerOptions(), emitWat: true });
    expect(success).toBe(true);
    const targets = watCallTargets(wat!, watFunction(wat!, "low")).filter((name) => name !== "__box_number");
    expect(targets.sort()).toEqual(["__project_number", "__to_number_slow"]);
  });
});
