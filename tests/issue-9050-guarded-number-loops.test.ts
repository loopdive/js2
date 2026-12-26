// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9050: a loop whose variables come in with an unknown value, but only ever get Numbers, runs on f64 after one test
// in front of it. Each program below calls its loops with Numbers and with everything else, and is checked against
// node.
import { describe, expect, it } from "vitest";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { watFunction } from "./helpers/wat-functions.js";

const SLOW = 300_000;

const PRELUDE = `"use strict";
var out = "";
function put(v) { out += (v === 0 && 1 / v < 0 ? "-0" : typeof v + String(v)) + ";"; }
var asked = 0;
var counted = { valueOf: function () { asked++; return 3; } };
var throwing = { valueOf: function () { throw new RangeError("asked"); } };
var VALUES = [4, -0, NaN, 0.5, "7", "text", null, undefined, true, counted, throwing];
function each(loop) {
  for (var i = 0; i < VALUES.length; i++)
    for (var j = 0; j < 4; j++) {
      asked = 0;
      try { put(loop(VALUES[i], [2, "1", undefined, counted][j])); } catch (e) { put(e.name); }
      put(asked);
    }
}
`;

const ROWS: readonly (readonly [string, string])[] = [
  [
    "sums, products and conditional values",
    `each(function (x, y) {
  for (var i = 0; i < 5; i++) { var q = x * 1.5 - y; y = x + 0.5; x = q > 2 ? q - 3 : q; }
  return x + "/" + y;
});`,
  ],
  [
    "comparisons, equality, truth and the integer operators",
    `each(function (x, y) {
  var n = 0;
  for (var i = 0; i < 6; i++) {
    if (x < y) n += 1; if (x === y) n += 10; if (x != y) n += 100; if (!x) n += 1000; if (x >= y) n -= 1;
    x = x - 1; y = (y | 0) + (x >>> 1) - (x << 2);
  }
  return n + "/" + x + "/" + y;
});`,
  ],
  [
    "a jump past the code behind the loop",
    `each(function (x, y) {
  past: {
    for (var i = 0; i < 6; i++) { x = x - 1; y = y + x; if (x < 1) break past; }
    x = x + 100;
  }
  return x + "/" + y;
});`,
  ],
  [
    "jumps out of and between nested loops",
    `each(function (x, y) {
  outer: for (var i = 0; i < 6; i++) {
    x *= 2;
    for (var j = 0; j < 4; j++) {
      y -= 1;
      if (y < -9) break outer;
      if (x > 40) continue outer;
      if (y === -5) break;
    }
    if (x === 128) return "early" + x;
  }
  return x + "/" + y;
});`,
  ],
  [
    "a variable of one pass, and one that no pass has written yet",
    `each(function (x, y) {
  var seen = "";
  for (var i = 0; i < 4; i++) {
    var before = last, last = x + 1;
    let step = x * y;
    if (step > 3) step = step - y;
    x -= step;
    seen += before;
  }
  return seen + x;
});`,
  ],
  [
    "values that leave the loop on the way",
    `each(function (x, y) {
  var kept = [], holder = { x: 0 };
  for (var i = 0; i < 3; i++) { x = x * 2; y += x; kept.push(x); holder.x = y; holder["k" + y] = 1; }
  return kept.join() + Object.keys(holder).join() + holder.x;
});`,
  ],
  [
    "a loop that never runs keeps what the variables hold",
    `each(function (x, y) {
  for (var i = 0; i < 0; i++) { x = x * 2; y -= 1; }
  put(x === counted || x === throwing ? "object" : x);
  do { y = y - 1; } while (y > 0);
  return y;
});`,
  ],
  [
    "a handler reads the variables where the error left them",
    `each(function (x, y) {
  try {
    for (var i = 0; i < 5; i++) { x = x * 2; if (i === y) throw new Error("stop"); }
  } catch (e) { put(x === counted || x === throwing ? "object" : x); }
  for (var k = 0; k < 3; k++) { try { y = y * 2; if (y > 5) throw y; } catch (e) { y = e - 4; } finally { y += 1; } }
  return y;
});`,
  ],
  [
    "a variable that becomes a string or an object",
    `each(function (x, y) {
  for (var i = 0; i < 4; i++) { x = x - 1; if (i === 2) y = "s" + x; else y = y + 1; }
  for (var k = 0; k < 3; k++) { y = k === 1 ? { valueOf: function () { return x; } } : y - 1; }
  return x + "/" + typeof y + "/" + (y - 1);
});`,
  ],
  [
    "a loop that runs again after its variables turned into something else",
    `each(function (x, y) {
  var last = 0, seen = "";
  for (var i = 0; i < 3; i++) {
    for (var j = 0; j < 2; j++) { if (last > 100) seen += "big"; last = last + x; }
    seen += typeof last + last + ";";
    x = i ? "t" : y;
  }
  return seen;
});`,
  ],
  [
    "a switch, and a loop inside a switch",
    `each(function (x, y) {
  for (var i = 0; i < 6; i++) {
    switch (i % 3) { case 0: x -= 1; break; case 1: y = y * 2; default: x = x * 2; }
  }
  switch (y) { case 8: while (x < 100 && x > -100) x = x * 3 + 7; break; default: x = -x; }
  return x + "/" + y;
});`,
  ],
];

/** The loops and the tests for a Number that the function `f` has in the module of \`source\`. */
async function shapeOf(source: string): Promise<{ loops: number; result: string }> {
  const result = await compileAfterRpc(source, { ...runnerOptions(), emitWat: true });
  expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
  const wat = watFunction(result.wat!, "f");
  return { loops: wat.match(/\(loop\b/g)?.length ?? 0, result: wat };
}

describe("#9050 number loops behind one test", () => {
  it.each(ROWS)(
    "%s",
    async (_, source) => {
      await agreesWithNode(PRELUDE + source, true, runnerOptions(), freshRealmOut);
    },
    SLOW,
  );

  // No parameters: a function gets a version of its own for numbers in them (#9569).
  const call = (body: string): string => `var out = "";
function f(o) { var x = o.x, y = o.y; ${body} return x; }
out += f({ x: 1, y: 2 }); out += f({ x: "a", y: {} });`;

  it(
    "a loop is copied once, behind the test, and only where the copy saves something",
    async () => {
      const copied = await shapeOf(call(`for (var i = 0; i < 9; i++) { x = x * 2 - y; }`));
      expect(copied.loops).toBe(2);
      // The outer loop's copies hold the inner loop, which is not copied again.
      const nested = await shapeOf(
        call(`for (var i = 0; i < 9; i++) { x = x - 1; for (var j = 0; j < 9; j++) x *= y; }`),
      );
      expect(nested.loops).toBe(4);
      const text = await shapeOf(call(`for (var i = 0; i < 9; i++) { x = x + ("" + y); }`));
      expect(text.loops).toBe(1);
      const wide = Array.from({ length: 200 }, (_, i) => `x = x * ${i + 2} - y;`).join(" ");
      expect((await shapeOf(call(`for (var i = 0; i < 9; i++) { ${wide} }`))).loops).toBe(1);
    },
    SLOW,
  );
});
