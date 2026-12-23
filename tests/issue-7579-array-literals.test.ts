// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7579 (array PR B) — array literals and computed member keys on the Prepared path. A literal is the realm's array
// (ArrayCreate, then CreateDataProperty per present element, left to right); a computed key is converted at run time
// (ToPropertyKey, an object key's ToPrimitive included) and (#7692) a string key the receiver's chain lacks aborts where a
// member the realm left out of a built-in object would answer the access. What stays out (unavailable
// method bodies) refuses or aborts; (#8142) ToPrimitive of an array is Array.prototype.toString's join.
//
// Each program computes the string `out` and is checked against node in a fresh realm, with a wrong answer that must
// throw (tests/helpers/prepared-node-agreement.ts). Every program calls a function expression, as the harness does.
import { describe, it } from "vitest";
import { abortsAtRunTime, agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { prints } from "./helpers/prepared-print-agreement.js";

const SLOW = 300_000;
const CALLS = "\nvar k = function(){ return 1; }; k();";

/** `body` as a function's statements whose result is `out`. */
const inFunction = (body: string) => `function run() {\n${body}\nreturn out;\n}\nvar out = run();`;
const agrees = (body: string) => agreesWithNode(body + CALLS, true, runnerOptions(), freshRealmOut);
const aborts = (body: string) => abortsAtRunTime(body + CALLS, runnerOptions(), undefined, freshRealmOut);

/** Programs checked at module level and inside a function (several checks per program: each compile costs seconds). */
const BOTH: readonly (readonly [string, string])[] = [
  [
    "empty, mixed and nested literals; holes, a trailing comma, a trailing elision",
    `var a = [], b = [1, "a", true, null], c = [[1, 2], []];
var p = [1, , 3], q = [1, ], r = [, ], s = [, , ];
var out = a.length + "|" + b.length + b[1] + b[2] + String(b[3]) + "|" + c.length + c[0][1] + c[1].length
  + "|" + p.length + String(p[1]) + "|" + q.length + r.length + s.length + String(r[0]);`,
  ],
  [
    "computed keys: read, write, grow, compound, update, odd numbers, === undefined",
    `var a = [10, 20, 30], i = 1; a[i] = a[i] + 1; a[i + 2] = 7;
var b = [1, 2], j = 0; b[j] += 5; b[j]++; ++b[1]; b.length += 1;
var c = [1, 2]; c[-1] = "m"; c[1.5] = "f"; c[NaN] = "n"; c[4294967295] = "h"; c[4294967294] = "g";
var d = [null, undefined, , 4], h = 2, o = 9;
var out = a[i] + "|" + a.length + "|" + a[3] + String(a[5]) + "|" + b[0] + b[1] + b.length
  + "|" + c.length + c["-1"] + c["1.5"] + c["NaN"] + c["4294967295"] + c[-1] + c[1.5] + c[0 / 0]
  + "|" + (d[j] === undefined ? "T" : "F") + (d[i] === undefined ? "T" : "F") + (d[h] !== undefined ? "T" : "F")
  + (d[o] === undefined ? "T" : "F") + (d[3] === undefined ? "T" : "F") + (d[j] === null ? "T" : "F");`,
  ],
];

const MODULE: readonly (readonly [string, string])[] = [
  // (#7717) A closure's arguments object.
  ["reads a closure's arguments object", "var f = function () { return arguments[0]; }; var out = String(f(3)) + f();"],
  [
    "enumerates a literal in function-local for-in order",
    'var f = function () { var s = ""; for (var p in [1, 2]) s += p; return s; }; var out = f();',
  ],
  [
    "joins a literal and a fresh list of array names",
    'var out = [1, 2].join("-") + ":" + Object.getOwnPropertyNames([1]).join();',
  ],
  [
    "computed misses on ordinary and null-prototype objects, with live inherited accessors",
    `var trace = "";
function read(object, key) { return object[key]; }
function write(object, key, value) { object[key] = value; }
function drop(object, key) { return delete object[key]; }
var ordinary = {}; var bare = Object.create(null);
var out = String(read(ordinary, "nocheck")) + ":" + String(read(bare, "__proto__"));
write(ordinary, "added", 4); write(bare, "__proto__", 5);
out += ":" + String(read(ordinary, "added")) + String(read(bare, "__proto__"));
out += ":" + String(drop(ordinary, "added")) + String(drop(bare, "__proto__"))
  + String(drop(ordinary, "added")) + String(read(ordinary, "added"));
Object.defineProperty(Object.prototype, "watch", {
  get: function () { trace += "g"; return this.own; },
  set: function (value) { trace += "s"; this.own = value; }, configurable: true
});
write(ordinary, "watch", 7);
out += ":" + String(read(ordinary, "watch")) + trace;
delete Object.prototype.watch;`,
  ],
  [
    "computed object keys coerce once each for reads, writes and deletes",
    `var calls = 0;
var objectKey = { toString: function () { calls++; return "answer"; } };
function edit(object, key) {
  var before = object[key];
  object[key] = 80;
  var after = object[key];
  if (!delete object[key] || after !== 80) throw 1;
  return before;
}
var out = edit({ answer: 4 }, objectKey) + ":" + calls + ":" +
  edit({ answer: 5 }, "answer") + ":" + edit({ "2": 6 }, 2);`,
  ],
  [
    "element order, a throwing element, a new array per evaluation, an array by isArray, tag, instanceof",
    `var log = { s: "" }; var f = function (x) { log.s = log.s + x; return x; };
var a = [f("a"), f("b"), , f("c")], b = 1;
try { b = [1, (function () { throw new TypeError("t"); })(), 3]; } catch (e) { log.s = log.s + e.name; }
var xs = []; for (var i = 0; i < 3; i++) xs[i] = [i];
var z = [1];
var out = log.s + a.length + a[3] + String(b) + "|" + String(xs[0] === xs[1]) + xs[2][0] + xs.length + "|"
  + String(Array.isArray(z)) + Object.prototype.toString.call([]) + String([] instanceof Array)
  + String(z.constructor === Array) + String([] === []);`,
  ],
  [
    "a literal never calls a user-written Array",
    'var calls = 0; var Array = function () { calls++; return {}; };\nvar a = [1, 2]; var out = calls + "|" + a.length + typeof a;',
  ],
  [
    "a literal defines its elements: no setter of Array.prototype runs",
    `Object.defineProperty(Array.prototype, "0", { set: function (v) { throw 1; }, configurable: true });
var a = [5]; var out = String(a[0]) + String(Object.getOwnPropertyDescriptor(a, "0").value);`,
  ],
  [
    "a hole reads through Array.prototype, constant and computed, and is not undefined",
    `Array.prototype[2] = "p"; var a = [null, undefined, , 4], h = 2;
var out = String([ , , ][2]) + a[h] + (a[h] === undefined ? "T" : "F") + (a[2] !== undefined ? "T" : "F");`,
  ],
  [
    "a method read through an array is Array.prototype's (identity), and holes compare as undefined",
    `var a = [1, 2], d = [ , 1], i = 0;
var out = String([1].toString === Array.prototype.toString) + String(a.join === Array.prototype.join)
  + String(a.toString !== Array.prototype.toString) + typeof a.join + String(a.push === Array.prototype.push)
  + (d[i] === undefined ? "T" : "F") + (d[0] !== undefined ? "T" : "F");`,
  ],
  [
    "string, boolean, null and undefined keys; objects, functions; missing and canonical numeric keys",
    `var a = [1, 2], k1 = "1", k3 = "length", c = "constructor"; a.foo = "f"; var fo = "foo";
var o = {}, t = true, n = null, u; o[t] = 1; o[n] = 2; o[u] = 3;
var p = { a: 1, b: 0 }, k = "a", j = "b", m = 1; p[j] = 2; p[m] = "one"; p[k] += 2;
var f = function () {}; f.x = 0; var x = "x"; f[x] = 3;
var q = [1], i = 7, s = "7";
var r = [], v = 0.1 + 0.2, w = 1e21, nz = -0; r[v] = "p"; r[w] = "q"; r[nz] = "z";
var names = ["a", "b"], sum = 0; for (var l = 0; l < names.length; l++) sum += p[names[l]];
var failures = []; failures[failures.length] = "x";
var out = a[k1] + a[k3] + a[fo] + a.length + String(a["0"]) + String(a[c] === Array) + "|"
  + o["true"] + o["null"] + o["undefined"] + o[t] + o[n] + o[u] + "|"
  + p[k] + p[j] + p["1"] + p[m] + String(p[2]) + f[x] + typeof f["na" + "me"] + "|"
  + String(q[i]) + String(q[s]) + String(q[i + 1]) + "|"
  + r["0.30000000000000004"] + r["1e+21"] + r[0] + r.length + r[0.30000000000000004] + "|" + sum + failures.length;`,
  ],
  [
    "object keys: ToPrimitive at the access, after a write's value",
    `var log = { s: "" }, o = { a: 0 }, x = [];
var key = { toString: function () { log.s = log.s + "k"; return "a"; } };
o[key] = (log.s = log.s + "v", 1); x[new Number(1)] = 2;
var out = log.s + o.a + x[1] + x.length;`,
  ],
  [
    "keys through parameters; a nullish receiver's TypeError",
    `function f(o, k) { return o[k]; } function g(o, k) { o[k] = 1; return o; }
var out = String(f({ a: 1 }, "a")) + String(f([5, 6], 1)) + String(g({ a: 0 }, "a").a) + String(g([0, 0], 1)[1]);
var n = null, k = "x", u;
try { n[k]; } catch (e) { out += e.name; } try { u[k] = 1; } catch (e) { out += e.name; }`,
  ],
  [
    "a nullish receiver's TypeError names a primitive key by its string (as V8), read and strict write",
    `function f(o, k) { try { return o[k]; } catch (e) { return e.message; } }
function g(o, k) { "use strict"; try { o[k] = 1; return "no"; } catch (e) { return e.name + e.message; } }
var u;
var out = f(null, "a") + "|" + f(u, 1.5) + "|" + f(u, u) + "|" + f(null, null) + "|" + f(null, false) + "|" + f(null, "")
  + "|" + f(u, 0 / 0) + "|" + g(null, "a") + "|" + g(u, -0) + "|" + g(null, 1e21) + "|" + g(null, u);`,
  ],
  [
    "an accessor on the prototype chain gets the original receiver: getter and setter, name and number keys",
    `var p = {};
Object.defineProperty(p, "x", { get: function () { return this; } });
Object.defineProperty(p, "7", { get: function () { return this.tag; } });
Object.defineProperty(p, "3", { set: function (v) { this.got = v; } });
Object.defineProperty(Array.prototype, "5", { get: function () { return this; }, configurable: true });
var o = Object.create(p), kx = "x", k7 = 7, k3 = 3, a = [1], k5 = 5; o.tag = "me"; p.tag = "proto"; o[k3] = "v";
var out = String(o[kx] === o) + String(o[kx] === p) + o[k7] + String(o.got) + String(p.got)
  + String(a[k5] === a) + String(a[k5] === Array.prototype);`,
  ],
  [
    "negative, fractional, signed-zero, NaN, infinite and 2**32-1 keys",
    `var a = ["z", "o"], n = -1, h = 0.5, z = -0, q = 0 / 0, i = 1 / 0, m = -1 / 0, t = Math.pow(2, 32) - 1;
var out = String(a[n]) + String(a[h]) + a[z] + a[0 * -1];
a[n] = "n"; a[h] = "h"; a[z] = "w"; a[q] = "q"; a[i] = "i"; a[m] = "m"; a[t] = "t";
out += a.length + a["-1"] + a["0.5"] + a[0] + String(a["-0"]) + a["NaN"] + a["Infinity"] + a["-Infinity"]
  + a["4294967295"] + a[n] + a[h] + a[q] + a[i] + a[m] + a[t];
var o = {}, d = -2, e = 2.25; o[d] = "d"; o[e] = "e"; o[z] = "c";
out += o["-2"] + o["2.25"] + o["0"] + String(o["-0"]) + o[0];`,
  ],
  // (#7628) Apart from the row above: a read by an unknown key beside a key writer makes `Object` the program's own.
  [
    "strict and sloppy writes to read-only indices",
    `var a = [1]; Object.defineProperty(a, "0", { writable: false }); var i = 0;
var s = function () { "use strict"; try { a[i] = 2; } catch (e) { return e.name; } };
var b = [1]; Object.defineProperty(b, "length", { writable: false }); var j = 3; b[j] = 2;
var out = s() + a[0] + b.length + String(b[3]);`,
  ],
  // (#7692) A name no built-in object on the chain has is absent: a read answers undefined, a write creates it.
  [
    "a computed read of an absent name and a computed write of a new name",
    'var o = { a: 1 }, k = "b", p = {}, x = "x"; p[x] = 1; var out = String(o[k]) + String(p.x);',
  ],
  // Pinned as aborts or refusals before main materialised these members and compiled for-of, Array.of, JSON.stringify (#8363) and bind.
  [
    "a computed read of an Array.prototype member: by an object key, a string, through Object.create",
    `var key = { toString: function () { return "reverse"; } }, k = "reverse", s = "sort";
var o = Object.create(Array.prototype);
var out = typeof [][key] + typeof [][k] + typeof o[s];`,
  ],
  [
    "for-of over a literal in a function",
    "var f = function () { var s = 0; for (var v of [1, 2]) s += v; return s; }; var out = String(f());",
  ],
  ["Array.of", "var out = String(Array.of(1).length);"],
  ["JSON.stringify of a literal", "var out = JSON.stringify([1]);"],
  ["a bound function", "var f = function () { return 1; }.bind(null); var out = String(f());"],
  // (#8577) V8's message renders the key its own way (`#<Object>`, a function's source, or nothing), so only the name.
  [
    "a nullish receiver's TypeError with an object key",
    'var n = null, k = {}, out = "no"; try { n[k]; } catch (e) { out = e.name; }',
  ],
];

describe("#7579 — array literals and computed keys agree with node", () => {
  it.each(BOTH)("%s (at module level)", async (_label, body) => agrees(body), SLOW);
  it.each(BOTH)("%s (inside a function)", async (_label, body) => agrees(inFunction(body)), SLOW);
  it.each(MODULE)("%s", async (_label, body) => agrees(body), SLOW);
});

// §6.2.5.5 GetValue, step 3.c converts the key and stores it in the reference, whose PutValue reads it (#8577). node
// converts it a second time for the write and counts 4.
it(
  "#7579 — an object key of a compound assignment or an update converts once",
  () =>
    prints(
      `var n = 0, o = { b: 1 }, key = { toString: function () { n++; return "b"; } };
o[key] += 1; o[key]++; print(n); print(o.b);`,
      ["2", "3"],
    ),
  SLOW,
);

describe("#7579 — what this slice leaves out aborts or refuses", () => {
  it.each([["a computed __proto__ write", 'var o = {}, k = "__proto__"; o[k] = { z: 1 }; var out = String(o.z);']])(
    "aborts %s",
    async (_label, body) => aborts(body),
    SLOW,
  );

  // (#7693, #7350 B3c) A string's and a String object's index keys, the run-time abort here before.
  it.each([
    ["a computed key on a primitive", 'var s = "ab", i = 1; var out = s[i];'],
    ["a computed key past a string's length", 'var s = "ab", i = 2; var out = String(s[i]);'],
    ["a computed key past a String object's length", 'var s = new String("ab"), i = 2; var out = String(s[i]);'],
    [
      "a computed key where a String object may be",
      'var s = new String("ab"), o = {}, i = 1; o[i] = 2; var out = String(s[i]);',
    ],
    // Destructuring of a literal compiles since the Prepared path binds patterns (#7953).
    ["a destructured literal", "var [p, q] = [1, 2]; var out = String(p + q);"],
    // (#8142) ToPrimitive of an array calls Array.prototype.toString, the realm's join.
    ["an array as a computed key", "var o = { 1: 2 }; var out = String(o[[1]]);"],
    ["concatenation of a literal", 'var out = [1] + "";'],
    ["loose equality with a literal", "var out = String([] == 0);"],
  ])("reads %s", async (_label, body) => agrees(body), SLOW);

  it.each([
    ["a spread element", "var a = [1, 2]; var b = [0, ...a]; var out = String(b.length);"],
    [
      "holes before and after multiple iterables",
      `var a = [1,,3], b = [, ...a, , ...[], 5, ,];
var out = [b.length, 0 in b, 2 in b, 4 in b, 6 in b, b.join("-")].join("|");`,
    ],
    [
      "an iterator and surrounding expressions in source order",
      `var log = "", it = {};
it[Symbol.iterator] = function() { log += "I"; var i = 0; return {
  next: function() { log += "N"; return { value: ++i, done: i > 2 }; }
}; };
var a = [(log += "A", 0), ...it, (log += "B", 3), ..."𝄞x"];
var out = log + "|" + a.length + "|" + a.join(",");`,
    ],
    [
      "an abrupt iterator step before later elements",
      `var out = "", it = {};
it[Symbol.iterator] = function() { return {
  next: function() { out += "N"; throw 42; }, return: function() { out += "R"; return {}; }
}; };
try { [1, ...it, (out += "bad")]; } catch(e) { out += e; }`,
    ],
    [
      "an inherited index setter bypassed by element definition",
      `var out = "";
Object.defineProperty(Array.prototype, "0", {set: function() {out += "bad";}, configurable: true});
var a = [...[7]];
delete Array.prototype[0];
out += a[0];`,
    ],
  ])("accumulates %s", async (_label, body) => agrees(body), SLOW);
});
