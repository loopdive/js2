// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9673 — a small integer goes to a bitwise operation, a `switch` or the second half of a range test without becoming an
// f64. Every row brings values at and beyond the edges of that shorter way to the same places, and is checked against node.
import { describe, expect, it } from "vitest";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { watFunction } from "./helpers/wat-functions.js";

const SLOW = 300_000;

const PROGRAM = `
var out = "", log = "";
function show(v) { return Object.is(v, -0) ? "-0" : typeof v === "string" ? JSON.stringify(v) : String(v); }
function put(f, a, b) { try { out += show(f(a, b)) + ";"; } catch (e) { out += e.name + ";"; } }
function noisy(name, v) { return { valueOf: function () { log += name; return v; } }; }
var values = [0, -0, 1, -1, 2, 3, 64, 1.5, -1.5, NaN, Infinity, -Infinity, 1073741823, 1073741824, -1073741824,
  -1073741825, 2147483647, 2147483648, -2147483648, -2147483649, 4294967295, 4294967296, 6442450945, 9007199254740993,
  1e21, -1e300, "3", "0x10", "x", "", null, undefined, true, false, [], [4], {}, noisy("v", 7), 5n, Symbol()];
function each(f) { for (var i = 0; i < values.length; i++) put(f, values[i], values[(i * 7 + 3) % values.length]); }
`;

const ROWS: readonly (readonly [string, string])[] = [
  [
    "bitwise operations with a constant",
    `[function (x) { return x & 64; }, function (x) { return x | 1; }, function (x) { return x ^ -1; }, function (x) { return ~x; },
  function (x) { return x << 3; }, function (x) { return x >> 1; }, function (x) { return x >>> 0; }, function (x) { return x >>> 28; },
  function (x) { return x | 0; }, function (x) { return x ^ 0; }, function (x) { return 0 | x; }, function (x) { return x & 0; },
  function (x) { return 1 << x; }, function (x) { return -1 >>> x; }, function (x) { return 5 & x; }].forEach(each);`,
  ],
  [
    "bitwise operations of two values, the left one converted first",
    `[function (x, y) { return x & y; }, function (x, y) { return x | y; }, function (x, y) { return x ^ y; },
  function (x, y) { return x << y; }, function (x, y) { return x >> y; }, function (x, y) { return x >>> y; },
  function (x, y) { return (x & 3 | y) ^ x; }, function (x, y) { return x & ~y; }, function (x, y) { return (x | y) & (x ^ y) | x << 2; }].forEach(each);
put(function () { return noisy("a", 6) & noisy("b", 3); }); put(function () { return noisy("a", 6) | noisy("b", 9) << noisy("c", 1); });
put(function () { return noisy("a", 1) | { valueOf: function () { throw new TypeError(); } }; }); put(function () { return 1n & noisy("d", 1); });
var o = { get p() { log += "p"; return 5; }, get q() { log += "q"; return 6; } }; put(function () { return o.p | o.q; }); out += log;`,
  ],
  [
    "flags in fields, variables and captured variables",
    `function Node(f) { this.flags = f; } var kept = 0;
each(function (x) { var n = new Node(x); n.flags |= 4; n.flags &= ~1; return n.flags; });
each(function (x) { var n = new Node(x); return n.flags & 3 ? "set" : (n.flags & 64) !== 0 ? "bit" : "none"; });
each(function (x) { kept |= x; return kept & 255; }); each(function (x, y) { var f = 0; f |= x; f |= y; f ^= 5; return f; });
each(function (x) { var f = x; function add(y) { f = f | y; } add(8); add(16); return f; });
each(function (x) { var f = +x; return (f & 7) + (f | 0) + (f >>> 1); }); each(function (x) { var f = +x; return (f & 7) + f; });
each(function (x) { var f; for (var i = 0; i < 3; i++) { if (i) out += (f & 3) + ","; f = x * i; } return f & 1; });
each(function (x, y) { var f = +x, g = +y; if (f > 1) f = g; return (f | 0) + (g | 0); });`,
  ],
  [
    "a switch and the halves of a range",
    `each(function (x) { switch (x) { case 0: return "a"; case 1: return "b"; case 2: return "c"; case 3: return "d"; case 64: return "e"; default: return "z"; } });
each(function (x) { switch (x) { case -1: return "a"; case 0: return "b"; case 1: return "c"; case 2: return "d"; } return "z"; });
each(function (x) { switch ({ kind: x }.kind) { case 1: case 2: return "a"; case 3: return "b"; case 4: return "c"; case 7: return "d"; } });
each(function (x) { switch (x & 3) { case 0: return "a"; case 1: return "b"; case 2: return "c"; case 3: return "d"; } });
each(function (x) { return x >= 1 && x <= 64; }); each(function (x) { return x < 0 || x > 2 ? "out" : "in"; });
each(function (x) { return x >= 1 && x <= 1073741823 && x !== 3; }); each(function (x) { var y = +x; return y >= 0 && y < 2; });`,
  ],
  [
    "a variable that a switch reads is read again",
    `each(function (x) { var r = 0; for (var i = 0; i < 2; i++) { const y = +x; switch (y) { case 0: case 1: case 2: case 3: case 64: r += y; } r += "," + y; } return r; });
each(function (x) { if (x !== null) { let y = +x; switch (y) { case 0: return y; case 1: return "b" + y; case 2: y++; case 3: return y; case 5: return "e"; } return "z" + y; } });
each(function (x) { var o = { k: x }, r = ""; for (var i = 0; i < 2; i++) { const y = +o.k; switch (y) { case 1: r += y; case 2: r += "b" + y; break; case 3: case 4: r += y; default: r += "d" + y; } } return r; });
each(function (x) { const y = +x; switch (y) { case 0: case 1: case 2: case 3: return -y; } return y; });
each(function (x) { var y; switch (y = +x) { case 0: case 1: case 2: case 3: case 4: y += 0.5; } return y; });`,
  ],
];

describe("#9673 bitwise operations, switches and range tests without an f64", () => {
  it.each(ROWS)(
    "%s",
    async (_, source) => agreesWithNode(PROGRAM + source, false, runnerOptions(), freshRealmOut),
    SLOW,
  );

  it(
    "a small integer reaches the operation as an i32",
    async () => {
      const source = `var out = ""; function word(x) { return x & 64; } function inside(x) { return x >= 48 && x <= 57; }
function choice(x) { switch (x) { case 0: return "a"; case 1: return "b"; case 2: return "c"; case 3: return "d"; } return "z"; }
[1, 50, "5"].forEach(function (v) { out += word(v) + String(inside(v)) + choice(v); });`;
      const result = await compileAfterRpc(source, { ...runnerOptions(), emitWat: true });
      expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
      // `ref.cast (ref i31); i31.get_s` ends the shorter way of the one, and comes right before the comparison of the other.
      expect(watFunction(result.wat!, "word")).toMatch(/i31\.get_s\s*\)\s*\(else/);
      expect(watFunction(result.wat!, "inside").match(/i31\.get_s\s+i32\.const \d+\s+i32\.[gl]e_s/g)).toHaveLength(2);
      expect(watFunction(result.wat!, "choice")).toMatch(/i31\.get_s\s+local\.tee \d+\s+local\.get/);
    },
    SLOW,
  );
});
