// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8954 — A site whose key is a Number has the element of an ordinary object itself, and the program's shared access
// answers everything else. The answers are node's.
import { describe, expect, it } from "vitest";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { watCallTargets, watFunction } from "./helpers/wat-functions.js";

const NUMBERS = "[0, -0, 1, 2, 7, -1, 1.5, NaN, Infinity, 2147483648, 4294967294, 4294967295, 9007199254740992]";
/** `n + 0` and `+n` are Numbers whatever `n` is, and the receiver can be anything. */
const ACCESSES = `function attempt(f) { try { return String(f()); } catch (e) { return e instanceof TypeError ? "TypeError" : String(e); } }
function read(o, n) { return o[+n]; }
function message(o, n) { try { return String(o[+n]); } catch (e) { return e.message; } }
function write(o, n, v) { o[+n] = v; return o[+n]; }
function strictly(o, n, v) { "use strict"; o[+n] = v; return o[+n]; }
function next(o, n) { var i = +n; o[i++] = i; o[--i] += 1; return o[i]++ + "," + o[i]; }
function count(o) { var s = ""; for (var i = 0; i < 4; i++) s += o[i] + ","; return s; }
var numbers = ${NUMBERS}, out = "";
`;

describe("#8954 an element at a Number", { timeout: 600_000 }, () => {
  it.each([
    [
      "reads of every kind of receiver",
      `var inherits = Object.create([5, 6]); inherits[2] = "own";
var receivers = [[1, , 3], ["a", null, undefined, {}], { 0: "zero", 1: "one", "-1": "minus", NaN: "nan", "1.5": "half", Infinity: "inf", 9007199254740992: "big" },
  function () {}, new Error("e"), inherits, Object.freeze([9]), (function () { return arguments; })(4, 5), undefined, null];
for (var i = 0; i < receivers.length; i++) { for (var j = 0; j < numbers.length; j++) out += message(receivers[i], numbers[j]) + ";"; }
for (i = 0; i < 8; i++) out += count(receivers[i]);
for (j = 0; j < numbers.length; j++) out += attempt(function () { return read("text", numbers[j]); });`,
    ],
    [
      "writes that succeed, fail and call a setter",
      `function receivers() {
  var withSetter = Object.create(Object.defineProperty({}, 1, { get: function () { return "got"; }, set: function (v) { this.seen = v; } }));
  return [[1, , 3], [], { 1: "one" }, function () {}, Object.freeze([9, 8]), Object.freeze({}), Object.preventExtensions([1]),
    Object.defineProperty([1, 2, 3], 1, { writable: false }), withSetter, undefined, null];
}
[write, strictly, next].forEach(function (f, n) {
  for (var j = 0; j < numbers.length; j++) receivers().forEach(function (o, i) {
    if (numbers[j] > 4294967290 && i < 2) return;
    out += attempt(function () { return f(o, numbers[j], "v"); });
    if (o) out += attempt(function () { return Object.keys(o).join() + (o.length || "") + (o.seen || ""); }) + ";";
  });
});`,
    ],
    [
      "the operands once each and in order, an index of every kind, and a receiver that changes its kind",
      `var trace = "";
function of(name, v) { return { valueOf: function () { trace += name; return v; } }; }
function list() { trace += "l"; return [10, 11, 12]; }
out += list()[+of("k", 1)] + list()[of("a", 3) - of("b", 1)] + trace;
[true, "2", null, undefined, [1], of("v", 1)].forEach(function (k) { out += read([1, 2, 3], k) + write([], k, 5) + ";"; });
function walk(o) {
  var s = "";
  for (var i = 0; i < 6; i++) { s += attempt(function () { return o[i]; }) + message(o, i); o = i == 1 ? "string" : i == 2 ? { 3: "three" } : i == 4 ? null : o; }
  return s;
}
out += walk([1, 2]) + trace;`,
    ],
    [
      "TypedArrays beside arrays: reads out of bounds, and the value of a write is converted",
      `function receivers() { return [new Uint8Array([1, 2, 3]), new Float64Array(3), [1, 2], { 0: "zero" }, "text"]; }
for (var j = 0; j < numbers.length - 1; j++) receivers().forEach(function (o) {
  out += message(o, numbers[j]) + ";";
  if (typeof o != "string" && !(numbers[j] > 4294967290)) out += attempt(function () { return write(o, numbers[j], { valueOf: function () { return 300.7; }, toString: function () { return "text"; } }); });
  if (typeof o != "string") out += attempt(function () { return next(o, 1); }) + count(o);
});`,
    ],
    [
      "proxies beside arrays: the traps get the key as text",
      `var trace = "";
function watched(o) {
  return new Proxy(o, {
    get: function (o, k) { trace += "get " + typeof k + String(k) + ";"; return o[k]; },
    set: function (o, k, v) { trace += "set " + typeof k + String(k) + ";"; o[k] = v; return true; },
  });
}
[watched([1, 2, 3]), [1, 2, 3]].forEach(function (o) {
  [0, -0, 2, 3, 1.5, -1].forEach(function (n) { out += message(o, n) + write(o, n, "w") + ";"; });
});
out += trace;`,
    ],
    [
      "indices on the prototypes, a String object, a class and its instance",
      `class Holder { constructor() { this[0] = "own"; } get 1() { return "got" + (this.seen || ""); } set 1(v) { this.seen = v; } static get 2() { return "static"; } }
Object.defineProperty(Array.prototype, 4, { get: function () { return "length" + this.length; }, set: function (v) { this.seen = v; }, configurable: true });
Object.defineProperty(Object.prototype, 7, { value: "fixed", writable: false, configurable: true });
[[1, 2, 3], new Holder(), Holder, new String("text"), Object.create(null)].forEach(function (o) {
  [0, 1, 2, 3, 4, 7].forEach(function (n) {
    out += message(o, n) + ",";
    out += attempt(function () { return typeof strictly(o, n, "w"); }) + (o.seen || "") + ";";
  });
});
delete Array.prototype[4]; delete Object.prototype[7];`,
    ],
  ])("%s", (_, source) => agreesWithNode(ACCESSES + source));

  it("asks for an ordinary object and calls the shared access for the rest", async () => {
    const source = `function sum(a, n) { var s = 0; while (n > 0) s += a[n -= 1]; return s; }
var out = String(sum([1, 2], 2)) + sum({ 0: 1 }, "1");`;
    const { success, wat } = await compileAfterRpc(source, { ...runnerOptions(), emitWat: true });
    expect(success).toBe(true);
    const calls = watCallTargets(wat!, watFunction(wat!, "sum"));
    // (#9050) The loop has a second copy, in which `s` and `n` are numbers.
    expect(calls.filter((name) => name.endsWith("js.object.get-index"))).toHaveLength(2);
    expect(calls.filter((name) => name === "__member_get")).toHaveLength(2);
  });
});
