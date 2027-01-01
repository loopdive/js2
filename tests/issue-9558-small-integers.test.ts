// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9558 — a small integer that is moved by a constant, read from a text or used as an index stays an integer. Every row
// brings values at and beyond the edges of that shorter way to the same places, and is checked against node.
import { describe, expect, it } from "vitest";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { watFunctionNames } from "./helpers/wat-functions.js";

const SLOW = 300_000;

const PROGRAM = `
var out = "", calls = 0;
function show(v) { return Object.is(v, -0) ? "-0" : typeof v === "string" ? JSON.stringify(v) : String(v); }
function put(f, v) { try { out += show(f(v)) + ";"; } catch (e) { out += e.name + ";"; } }
var counting = { valueOf: function () { return ++calls; } };
var values = [0, -0, 1, -1, 2, 1.5, -0.5, NaN, Infinity, -Infinity, 1073741822, 1073741823, 1073741824, -1073741823,
  -1073741824, -1073741825, 2147483647, 2147483648, -2147483648, 4294967295, 4294967296, 9007199254740991, "3", "x", "",
  null, undefined, true, false, [], [4], {}, counting, 5n, Symbol()];
function each(f) { for (var i = 0; i < values.length; i++) put(f, values[i]); }
`;

const ROWS: readonly (readonly [string, string])[] = [
  [
    "a constant is added and taken away",
    `each(function (x) { return x + 1; }); each(function (x) { return x - 1; }); each(function (x) { return 1 + x; });
each(function (x) { return x + 1073741823; }); each(function (x) { return x - 1073741823; });
each(function (x) { return x + 1073741824; }); each(function (x) { return x - 2147483648; });
each(function (x) { return x + 0; }); each(function (x) { return x - 0; }); each(function (x) { return x + -0; });
each(function (x) { return x + 0.5; }); each(function (x) { return x - -1; });`,
  ],
  [
    "a value is compared with a constant",
    `[function (x) { return x === 1; }, function (x) { return x !== 0; }, function (x) { return x == -1; }, function (x) { return x < 1; },
  function (x) { return x <= -1; }, function (x) { return x > 1073741822; }, function (x) { return x >= 1073741823; },
  function (x) { return x < 1073741824; }, function (x) { return x === 2147483647; }, function (x) { return x === 1.5; },
  function (x) { return x < 0 || x === 3 ? "a" : x > 1 && x !== 2 ? "b" : "c"; }].forEach(each);`,
  ],
  [
    "a variable counts up and down",
    `each(function (x) { x++; return x; }); each(function (x) { return x++; }); each(function (x) { return --x; });
each(function (x) { x += 2; x -= 3; return x; }); each(function (x) { var o = { p: x }; o.p++; o.p += 5; return o.p; });
var i = 1073741820, seen = []; while (i < 1073741828) { seen.push(i); i++; } out += seen.join() + ";";
i = -1073741820; seen = []; while (i > -1073741828) { seen.push(i); i--; } out += seen.join() + ";";`,
  ],
  [
    "a text is read at every kind of index",
    `var texts = ["", "abc", "a\\u{1F600}b", "\\ud83d", "x\\udc00", "\\uffff\\u0000"];
texts.forEach(function (t) {
  each(function (x) { return t.charCodeAt(x); }); each(function (x) { return t.codePointAt(x); });
  each(function (x) { return t.charCodeAt(x + 1); }); each(function (x) { return t.charCodeAt(x) + 1; });
  each(function (x) { return t.charCodeAt(x) | 0; }); each(function (x) { return t.at(x); });
  put(function () { return t.charCodeAt(); }); put(function () { return t.codePointAt(); });
});
out += ("ab" + texts[2]).charCodeAt(2) + ";" + ("ab" + texts[2]).codePointAt(3) + ";";`,
  ],
  [
    "two values are added",
    `values.forEach(function (y) { each(function (x) { return x + y; }); each(function (x) { x += y; return x; }); });`,
  ],
  [
    "one of some small constants is added, compared and used as an index",
    `function size(v) { if (v > 65535) return 2; if (v === -1) return 0; return 1; }
function wide(v) { return v === 1 ? 1073741823 : v === 2 ? -1073741823 : v === 3 ? -0 : 0; }
function sized(v) { var p = v; p += size(v); return p; }
each(sized); each(function (x) { return x - size(x); }); each(function (x) { return x < size(x); }); each(function (x) { return x + wide(x); });
[1, 2, 3, 4].forEach(function (k) { each(function (x) { return x + wide(k); }); each(function (x) { return x - wide(k); }); });
each(function (x) { var at = size(x), t = "abc"; return t.charCodeAt(at) + "," + at + "," + 1 / wide(3); });
each(function (x) { var d = x === 1 ? -0 : 2; return 1 / d + "," + (x + d); });
each(function (x) { var at = x === 1 ? 2.5 : x === 2 ? NaN : x; return "abcdef".charCodeAt(at) + "abcdef".charCodeAt(at + 1); });`,
  ],
  [
    "a scanner's loop",
    `function scan(text) { var pos = 0, end = text.length, names = []; while (pos < end) { var ch = text.charCodeAt(pos), start = pos;
  if (ch >= 97 && ch <= 122) { pos++; while (pos < end && (ch = text.charCodeAt(pos)) >= 97 && ch <= 122) pos++; names.push(text.slice(start, pos)); }
  else { pos += ch === 13 && text.charCodeAt(pos + 1) === 10 ? 2 : 1; } names.push(pos); } return names.join(); }
out += scan("let abc = def;\\r\\nx y\\r") + ";"; var kept = String.prototype.charCodeAt;
String.prototype.charCodeAt = function (i) { return kept.call(this, i) + 1; }; out += scan("ayz b") + ";"; String.prototype.charCodeAt = kept;`,
  ],
];

describe("#9558 small integers stay integers", () => {
  it.each(ROWS)(
    "%s",
    async (_, source) => agreesWithNode(PROGRAM + source, false, runnerOptions(), freshRealmOut),
    SLOW,
  );

  it(
    "a code unit is a value or an index without an f64",
    async () => {
      const source = `var out = ""; Object.values({ a: "ab" }).forEach(function (t, i) { out += t.codePointAt(i); });
var read = function (i) { return i < 0 ? "none" : "abc".charCodeAt(i + 1); }; out += read(out.length - 1);`;
      const result = await compileAfterRpc(source, { ...runnerOptions(), emitWat: true });
      expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
      expect(watFunctionNames(result.wat!)).toEqual(expect.arrayContaining(["__code_unit_box", "__code_unit_integer"]));
    },
    SLOW,
  );
});
