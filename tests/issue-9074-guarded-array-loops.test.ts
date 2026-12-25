// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9074: a loop that only reads arrays takes their elements as Numbers, and starts over on the general loop at the first
// element that is none. Each program below gives its loops arrays of every kind and is checked against node.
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
var throwing = { valueOf: function () { asked++; throw new RangeError("asked"); } };
function getter(at) {
  var a = [1, 2, 3, 4];
  Object.defineProperty(a, at, { get: function () { asked++; return 9; }, configurable: true });
  return a;
}
var grown = [1, 2]; grown[5] = 6;
var far = [1, 2]; far[5000000] = 1;
var short = [1, 2, 3, 4]; short.length = 2;
var named = [1, 2, 3]; named.extra = 5; named[-1] = 7;
function args() { return arguments; }
var ARRAYS = [
  [], [4], [1, 2, 3], [0.5, -0, 1e300], [1073741824, -2147483648, 4294967295], [-0], [NaN, 1], [1, Infinity, -Infinity],
  [1, 2, "3"], ["a", "b"], [1, null, 2], [1, undefined, 2], [true, 1], [1, , 3], [1, 2, counted, 4], [counted, throwing],
  [1, [2], 3], getter(0), getter(3), grown, short, named, new Array(3), Object.freeze([5, 6]),
  new Uint8Array([1, 2, 255]), new Float64Array([0.5, 2]), "123", args(1, 2, 3), { length: 2, 0: 8, 1: 9 },
  { get length() { asked++; return 2; }, 0: 1, 1: 2 }, null, undefined,
  new Proxy([1, 2], { get: function (t, k) { asked++; return t[k]; } }),
];
function each(loop) {
  for (var i = 0; i < ARRAYS.length; i++) {
    asked = 0;
    try { put(loop(ARRAYS[i], [2, "1", undefined, counted][i % 4])); } catch (e) { put(e.name); }
    try { put(loop(ARRAYS[i], 2)); } catch (e) { put(e.name); }
    put(asked);
  }
}
`;

const ROWS: readonly (readonly [string, string])[] = [
  [
    "a sum, with the length asked for in each pass and once",
    `each(function (a) { var s = 0; for (var i = 0; i < a.length; i++) s += a[i]; return s; });
each(function (a) { var s = 0; for (var i = 0, n = a.length; i < n; i++) s = s + a[i] * 2; return s; });`,
  ],
  [
    "the largest element, and the place of the smallest",
    `each(function (a) { var m = a[0]; for (var i = 1; i < a.length; i++) if (a[i] > m) m = a[i]; return m; });
each(function (a) { var at = 0; for (var i = 1; i < a.length; i++) if (a[i] < a[at]) at = i; return at; });`,
  ],
  [
    "indices that are no place of the array",
    `each(function (a, k) { var s = 0; for (var i = -2; i < 6; i++) s += a[i]; return s; });
each(function (a, k) { var s = 0; for (var i = 0; i < 2; i += 0.5) s += a[i]; return s; });
each(function (a, k) { var s = 0; for (var i = 0; i < 3; i++) s += a[k - i]; return s; });
each(function (a, k) { var s = 0; for (var i = 4294967294; i < 4294967298; i++) s -= a[i]; return s; });
each(function (a, k) { var s = 0; for (var i = -0; i < 2; i++) s -= a[i * -1 + 1]; return s; });`,
  ],
  [
    "elements that others see, and elements of several kinds",
    `each(function (a) { var s = 0, last; for (var i = 0; i < a.length; i++) { last = a[i]; s += last * 2; } return s + "/" + typeof last; });
each(function (a) { var s = ""; for (var i = 0; i < a.length; i++) s += a[i] + 1; return s; });
each(function (a) { var n = 0; for (var i = 0; i < a.length; i++) { if (a[i] === 2) n += 1; if (a[i]) n += 10; if (a[i] == null) n += 100; } return n; });`,
  ],
  [
    "variables of the loop start over with it",
    `each(function (a, k) {
  var s = 0, n = 10, seen = false, passes = 0, t = "";
  for (var i = 0; i < a.length; i++) { n--; passes += 1; if (a[i] > 1) seen = !seen; t = seen ? "x" : t; s = s * 3 + a[i]; }
  return [s, n, seen, passes, t, i].join("/");
});
each(function (a, k) { var i = 3, s = 1; while (i--) s = s * k + a[i]; return s + "/" + i; });`,
  ],
  [
    "two arrays, a loop in a loop, jumps and returns",
    `each(function (a, k) {
  var b = [2, 3, 4], s = 0;
  outer: for (var i = 0; i < a.length; i++) {
    for (var j = 0; j < b.length; j++) {
      if (a[i] * b[j] > 9) continue outer;
      if (a[i] === 5) return "five" + i;
      if (s > 40) break outer;
      s += a[i] * b[j];
    }
  }
  return s + "/" + i + "/" + j;
});
each(function (a, k) { for (var i = 0; i < a.length; i++) if (a[i] * 1 === k) return i; return -1; });`,
  ],
  [
    "loops that change what they read",
    `each(function (a) { a = a && Array.isArray(a) ? a.slice() : a; var s = 0; for (var i = 0; i < a.length && i < 9; i++) { s += a[i]; if (i === 1) a = [1, 2, "x"]; } return s; });
each(function (a) { a = Array.isArray(a) ? a.slice(0, 9) : [1, 2, "x"]; var s = 0; for (var i = 0; i < a.length && i < 9; i++) { s += a[i]; a[i + 1] = s; } return s; });
each(function (a) { a = a && Array.isArray(a) ? a.slice(0, 9) : a; var s = 0; for (var i = 0; i < a.length && i < 9; i++) { s += a[i]; if (a.pop) a.pop(); } return s; });
var held = [1, 2, 3]; function swap() { held = [7, "8", 9]; return 1; }
function total() { var s = 0; for (var i = 0; i < held.length; i++) s += held[i]; return s; }
put(total()); swap(); put(total());
function swapped() { var s = 0; for (var i = 0; i < held.length; i++) { s += held[i]; if (i === 0) swap(); } return s; }
held = [1, 2, 3]; put(swapped());`,
  ],
  [
    "a loop that calls the program in a hidden way does not start over",
    `var told = 0, teller = { toString: function () { told++; return "t"; }, get [Symbol.toStringTag]() { told++; return "T"; } };
each(function (a) { var s = 0, t = ""; for (var i = 0; i < a.length; i++) { t = \`\${teller}\`; s += a[i] * 1; } return s + t + told; });
each(function (a) { var s = 0, t = ""; for (var i = 0; i < a.length; i++) { t = Object.prototype.toString.call(teller); s += a[i] * 1; } return s + t + told; });`,
  ],
  [
    "variables that stay on Numbers where an element is none",
    `each(function (a, k) { var x = k, s = 0; for (var i = 0; i < a.length; i++) { for (var j = 0; j < 3; j++) x = x * 0.5 - i; s = s + a[i] * 1; } return x + "/" + s; });`,
  ],
  [
    "elements that the prototype answers for a hole",
    `Array.prototype[1] = 40;
each(function (a) { var s = 0; for (var i = 0; i < a.length; i++) s += a[i]; return s; });
delete Array.prototype[1];`,
  ],
];

async function loopsOf(body: string): Promise<number> {
  const source = `var out = ""; var o = { a: [1, 2, 3] };
function f(a, s) { ${body} return s; }
out += f(o.a, 0); out += f("a", o);`;
  const result = await compileAfterRpc(source, { ...runnerOptions(), emitWat: true });
  expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
  return watFunction(result.wat!, "f").match(/\(loop\b/g)?.length ?? 0;
}

describe("#9074 loops that take array elements as Numbers", () => {
  it.each(ROWS)(
    "%s",
    async (_, source) => {
      await agreesWithNode(PRELUDE + source, true, runnerOptions(), freshRealmOut);
    },
    SLOW,
  );

  it(
    "only a loop that no one can see starts over",
    async () => {
      const loop = (body: string): string => `for (var i = 0; i < a.length; i++) { ${body} }`;
      expect(await loopsOf(loop("if (a[i] > 1) i++;"))).toBe(2);
      expect(await loopsOf(loop("if (a[i] > 1) o.x = i;"))).toBe(1);
      expect(await loopsOf(loop("if (a[i] > 1) a = o.a;"))).toBe(1);
      expect(await loopsOf(loop('if (a[i] === "x") i++;'))).toBe(1);
      // On elements, on Numbers without them, and in general.
      expect(await loopsOf(`let x = o.x; ${loop("x = x * 2 - i; s = s - a[i];")} s -= x;`)).toBe(3);
    },
    SLOW,
  );
});
