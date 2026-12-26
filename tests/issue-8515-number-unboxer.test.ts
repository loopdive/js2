// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8515 — the function that reads a Number out of a dynamic value holds a Number's two carriers and leaves every other
// value to a second function. The answers are node's; the size of the first one is what an engine inlines by.
import { afterEach, expect, it, vi } from "vitest";
import { compile } from "../src/test262/test262-prepared-entry.js";
import { agreesWithNode, freshRealmOut, runnerOptions, yieldToRpc } from "./helpers/prepared-node-agreement.js";
import { watCallTargets, watFunction } from "./helpers/wat-functions.js";

afterEach(() => vi.restoreAllMocks());

/** ToNumber's inputs: both carriers of a Number and the edges between them, then every other kind. */
const VALUES = [
  ...["0", "-0", "7", "1073741823", "1073741824", "-1073741824", "-1073741825", "2.5", "1 / 0", "0 / 0"],
  ...["null", "undefined", "true", "false", "''", "'12'", "' 0x1f '", "'1e3'", "'-0'", "'abc'"],
  ...["[]", "[7]", "[1, 2]", "{}", "function () {}", "new Number(4)", "new String('5')", "new Boolean(true)"],
  "{ valueOf: function () { trace += 'v'; return '8'; } }",
  "{ valueOf: function () { return {}; }, toString: function () { trace += 't'; return null; } }",
  "{ valueOf: function () { throw new RangeError('x'); } }",
  "Symbol('s')",
];

it("converts every kind of value as node does", async () => {
  await agreesWithNode(
    `var out = "", trace = "", VALUES = [${VALUES.join(", ")}];\n` +
      `function product(v) { return v * 1; }\n` +
      `function others(v) { var up = v, down = v; up++; --down; return [up, down, v - 1, -v, v | 0, v >>> 1, v < 2, Math.floor(v)].join(); }\n` +
      `VALUES.forEach(function (v) {\n` +
      `  try { var n = product(v); out += n + (n === 0 ? "/" + 1 / n : "") + " " + others(v); } catch (e) { out += e.name; }\n` +
      `  out += trace + "|"; trace = "";\n});`,
    true,
    runnerOptions(),
    freshRealmOut,
  );
});

it("a dynamic key indexes as node does", async () => {
  await agreesWithNode(
    `var A = [1, 2, 3]; function at(k) { return A[k]; }\n` +
      `var out = [1, "1", 1.5, null, true, -0, { toString: function () { return "2"; } }].map(at).join();`,
    true,
    runnerOptions(),
    freshRealmOut,
  );
});

it("the unboxer tests a Number's two carriers, the rest a boolean and a string", async () => {
  await yieldToRpc();
  const { success, wat } = await compile(
    "function f(a, b) { return a * b; }\nif (f(3, 4) !== 12 || f('3', true) !== 3) throw 1;",
    {
      ...runnerOptions(),
      emitWat: true,
    },
  );
  expect(success).toBe(true);
  const unboxer = watFunction(wat!, "__unbox_number");
  expect(unboxer.match(/ref\.test/g)).toHaveLength(2);
  expect(watCallTargets(wat!, unboxer)).toEqual(["__unbox_number_rest"]);
  expect(watFunction(wat!, "__unbox_number_rest").match(/ref\.test/g)).toHaveLength(2);
});
