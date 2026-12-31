// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #10125: the copy of a loop that takes the elements of an array as Numbers writes to variables of its own. They come
// back to the program where the copy ran to its end, and the general loop begins with what the program had.
import { describe, expect, it } from "vitest";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { watFunction } from "./helpers/wat-functions.js";

const SLOW = 300_000;

/** Each loop runs over arrays of Numbers alone, and over some that end the copy at the first, a middle or the last element. */
const PRELUDE = `"use strict";
var out = "";
var ARRAYS = [[], [4], [1, 2, 3, 4, 5], [0.5, -0, 7], ["1", 2, 3], [1, 2, "3", 4], [1, 2, 3, null], [1, , 3], [NaN, 1],
  [3, { valueOf: function () { return 2; } }, 1], { length: 3, 0: 5, 1: 6, 2: 7 }, { length: "2", 0: 5, 1: 6 }];
function put(v) { out += (Object.is(v, -0) ? "-0" : typeof v + String(v)) + ";"; }
function each(loop) {
  ARRAYS.forEach(function (a) { [0, 2, 2.5, 4294967295].forEach(function (k) {
    try { loop(a, k); } catch (e) { put(e.name); }
  }); });
}
`;

/** Only a loop that computes gets a copy, on variables known to begin with a Number. `put` shows them behind the loop. */
const ROWS: readonly (readonly [string, string])[] = [
  [
    "variables written in some passes only, and read behind the loop",
    `each(function (a, k) {
  var s = 0, last = "none", even = false, n = 0, i = 0;
  for (; i < a.length; i++) { s += a[i]; if (a[i] > 1) { last = "above"; n = i; } else even = !even; }
  put(s); put(last); put(even); put(n); put(i);
});`,
  ],
  [
    "a loop that is left early, by break, by continue and by return",
    `each(function (a, k) {
  var s = 0, seen = 0, i = 0;
  for (; i < a.length; i++) { if (a[i] === 2) continue; seen = i; if (s > 5) break; s += a[i]; }
  put(s); put(seen); put(i);
});
each(function (a, k) {
  function f() { var s = 0, i = 0, n = 10; while (i < a.length) { s += a[i]; i++; n--; if (s > k) return n; } return s; }
  put(f());
});`,
  ],
  [
    "a loop in a loop, and one behind another with the same variables",
    `each(function (a, k) {
  var s = 0, i = 0, j = 0, t = 1;
  for (; i < a.length; i++) for (j = i; j < a.length; j++) { s += a[j]; t = -t; }
  put(s); put(i); put(j); put(t);
  for (i = 0; i < a.length; i++) { s -= a[i]; t = i; }
  put(s); put(i); put(t);
});`,
  ],
  [
    "a variable that only the next run of the loop reads",
    `each(function (a, k) {
  var s = 0, last = 1;
  for (var r = 0; r < 3; r++) { for (var i = 0; i < a.length; i++) { s += a[i] * last; last = i; } put(r); }
  put(s);
});`,
  ],
  [
    "a counter that comes from the program, steps by a part, or runs down",
    `each(function (a, k) { var s = 0, i = k; for (; i < a.length; i++) s += a[i]; put(s); put(i); });
each(function (a, k) { var s = 0, i = 0; for (; i < a.length; i += 0.5) s += a[i]; put(s); put(i); });
each(function (a, k) { var s = 0, i = a.length; while (i--) s += a[i]; put(s); put(i); });
each(function (a, k) { var s = 0, i = 2147483646; for (; i < 2147483650; i++) s += a[i]; put(s); put(i); });`,
  ],
];

describe("#10125 the copy of a loop has variables of its own", () => {
  it.each(ROWS)(
    "%s",
    async (_, source) => agreesWithNode(PRELUDE + source, false, runnerOptions(), freshRealmOut),
    SLOW,
  );

  it.each([
    ["the counter", "s += list[i];"],
    ["the counter of a loop in it", "for (let j = 0; j < list.length; j++) s += list[j];"],
  ])(
    "%s of the copy is an integer",
    async (_, body) => {
      const source = `var out = "", lists = [[1, 2], ["3"]];
function sum(list) { var s = 0; for (var i = 0; i < list.length; i++) ${body} return s; }
lists.forEach(function (list) { out += sum(list); });`;
      const { errors, wat } = await compileAfterRpc(source, { ...runnerOptions(), emitWat: true });
      expect(errors.filter(({ severity }) => severity !== "warning")).toEqual([]);
      // The copy comes first. Its counters are converted neither for the comparison nor for the element.
      const loops = watFunction(wat!, "sum")
        .split(/\(loop\b/)
        .slice(1);
      const copy = loops.slice(0, loops.length / 2).join();
      expect(copy).toMatch(/i32\.lt_s/);
      expect(copy).not.toMatch(/i32\.trunc_sat_f64_s/);
    },
    SLOW,
  );
});
