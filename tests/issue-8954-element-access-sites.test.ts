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
var o = [1, 2], s = "";
for (var i = 0; i < 6; i++) { s += attempt(function () { return o[i]; }); o = i == 1 ? "string" : i == 2 ? { 3: "three" } : i == 4 ? null : o; }
out += s + trace;`,
    ],
  ])("%s", (_, source) => agreesWithNode(ACCESSES + source));

  it("asks for an ordinary object and calls the shared access for the rest", async () => {
    const source = `function sum(a, n) { var s = 0; while (n > 0) s += a[n -= 1]; return s; }
var out = String(sum([1, 2], 2)) + sum({ 0: 1 }, 1);`;
    const { success, wat } = await compileAfterRpc(source, { ...runnerOptions(), emitWat: true });
    expect(success).toBe(true);
    const calls = watCallTargets(wat!, watFunction(wat!, "sum"));
    expect(calls.filter((name) => name.endsWith("js.object.get-index"))).toHaveLength(1);
    expect(calls.filter((name) => name === "__member_get")).toHaveLength(1);
    expect(calls).not.toContain("__typeof_string");
  });
});
