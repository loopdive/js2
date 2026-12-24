// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8817 — on the Prepared path a function-level local created with a number and later stored a value that only the
// program shows to be the dynamic value (a script `var`'s, a function's result, a built-in's, a member of `this`) aborted its function:
// `assignment to "x" (f64) got dynamic`, `compound assign RHS has no numeric carrier`. It now lives on the dynamic
// carrier; a local whose stores from-ast lowers to numbers stays a typed number.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Test262CompileOptions } from "../src/test262/test262-prepared-entry.js";
import {
  abortBodies,
  agreesWithNode,
  freshRealmOut,
  preparedOptions,
  slotTypes,
} from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const script = (): Test262CompileOptions => ({ ...preparedOptions(), skipSemanticDiagnostics: true });

const SHOW = `var out = ""; function show(v) { return typeof v + ":" + v + ","; }\n`;

const GLOBALS_AND_CALLS = `${SHOW}
var early = readsEarly(), late = 4, written = 7, table = { a: 3 };
written = "7"; table[["b", "c"][late - 3]] = "x";
function readsEarly() { var t = 1; t = late; return t; }
function readsLate() { var t = 1; t += late; return t; }
function readsWritten() { var t = 1; t += written; return t; }
let lexical = 1; lexical = "l";
function readsLexical() { var t = 1; t = lexical; return t; }
function throughLocal() { var u = written, t = 1; t = u; return t; }
function member() { var t = 1; t += table.a; return t; }
function rewritten(a) { return a; }
rewritten = function (a) { return a + "!"; };
function callsRewritten() { var t = 1; t = rewritten(2); return t; }
function numberOnly() { return 1; }
numberOnly = function () { return "written"; };
function callsNumberOnly() { var t = 1; t = numberOnly(); return t; }
function shadowed(Math, v) { var t = 0; t = Math.min(v); return t; }
function closures(v) {
  function nested(a) { var sum = 0; sum += a; return sum; }
  var expression = function (a) { return a; }, arrow = (a) => a;
  var s = 0; s += nested(v); s += expression(v); s += arrow(v); s += (function () { return v; })();
  return s;
}
out += show(early) + show(readsLate()) + show(readsWritten()) + show(throughLocal()) + show(readsLexical()) + show(member());
out += show(callsRewritten()) + show(callsNumberOnly()) + show(closures(2)) + show(closures("a"));
out += show(shadowed({ min: function (v) { return v + "s"; } }, 1));`;

// `Math` loses its folds where the program may write any of its members, so each call is the dispatcher's.
const BUILT_INS = `${SHOW}
Math.random = function () { return 0.5; };
var key = ["max", "min"]; Math[key[out.length]] = function () { return "written"; };
function logs(numbers) { var log = 0; for (var i = 0; i < numbers.length; i++) log += Math.log(numbers[i]); return log; }
function written(v) { var t = 0; t = Math.max(v, 1); t += Math.max(v, 1); return t; }
function others(o) {
  var n = 0, b = false; n = Object.keys(o).length; n += Date.UTC(1970, 0, 2); b = Array.isArray(o);
  return n + "/" + b + "/" + Object.length;
}
out += show(logs([1, 1])) + show(written(2));
out += show(others({ a: 1, b: 2 }));`;

const HELD_BUILT_INS = `${SHOW}
var globalFloor = Math.floor, globalMath = Math;
function local() { var floor = Math.floor, t = 0; t = floor(2.5); return t; }
function chosen(up) { var round = up ? Math.ceil : Math.floor, t = 0; t = round(2.5); return t; }
function restored() { var round = Math.floor, t = 0; round = Math.ceil; t = round(2.5); return t; }
function global() { var t = 0; t = globalFloor(2.5); t += globalMath.max(1, 2); return t; }
function constant() { var math = Math, t = 0; t = math.PI; return t; }
function ofRealmObject() { var t = 0; t = Object.length; return t; }
function converts() { var number = Number, math = Math, t = 0; t = number("7"); t += math.PI; return t; }
out += show(local()) + show(chosen(true)) + show(chosen(false)) + show(restored()) + show(global()) + show(converts());
out += show(constant()) + show(ofRealmObject());`;

const INSTANCES = `${SHOW}
function Point(x) { this.x = x; }
function member(v) { var p = new Point(v), t = 0; t = p.x; return t; }
function added(v) { var p = new Point(v), t = 1; t += p.x; return t; }
function direct(v) { var t = 0; t = new Point(v).x; return t; }
function ofClass(v) {
  class Pair { constructor(a) { this.a = a; } get twice() { return this.a + this.a; } }
  var p = new Pair(v), t = 0; t = p.a; t += p.twice; return t;
}
function ofRealm() {
  var list = new Array(4, 5), bytes = new Uint8Array(3), text = new String("abc"), map = new Map(), re = /b/g, t = 0;
  t = list[1]; t += list.length; t += bytes.length; t += text.length; t += map.size; re.test("abc"); t += re.lastIndex;
  return t;
}
out += show(member(3)) + show(member("s")) + show(added(3)) + show(added("s")) + show(direct(3)) + show(direct("s"));
out += show(ofClass(3)) + show(ofClass("s")) + show(ofRealm());`;

// The checker types each of these members a number; from-ast reads them off the dynamic `this`, whoever binds it.
const MEMBERS_OF_THIS = `${SHOW}
class A {
  text = "abc"; list = [1, 2]; #own = 5;
  constructor() { this.w = 4; var n = 0; n = this.w; this.fromConstructor = n; }
  added() { var t = 0; for (var i = 0; i < 3; i++) t += this.w; return t; }
  stored() { var n = 0; n = this.w; return n; }
  aliased() { var self = this, n = 0; n = self.w; return n; }
  length() { var n = 0; n = this.text.length; n += this.list[1]; return n; }
  own() { var n = 0; n = this.#own; n += this.#own; return n; }
  itself() { var n = 0; n = this; return n.w; }
  arrow() { return (() => { var n = 0; n = this.w; return n; })(); }
  get read() { var n = 1; n += this.w; return n; }
  *each() { var n = 0; n = this.w; yield n; }
  static size = 6;
  static { var m = 0; m = this.size; out += show(m); }
  static sized() { var n = 0; n = this.size; return n; }
}
class List extends Array { count() { var n = 0; n = this.length; return n; } }
var a = new A();
out += show(a.fromConstructor) + show(a.added()) + show(a.stored()) + show(a.aliased()) + show(a.length()) + show(a.own());
out += show(a.itself()) + show(a.arrow()) + show(a.read) + show(A.sized()) + show(new List(1, 2).count());
for (var v of a.each()) out += show(v);
a.w = "s"; out += show(a.added()) + show(a.stored()) + show(a.aliased()) + show(a.read);
var object = { w: 4, method() { var n = 0; n = this.w; return n; }, get read() { var n = 1; n += this.w; return n; } };
out += show(object.method()) + show(object.read);
var top = 7, script = () => { var n = 0; n = this.top; return n; };
{ let n = 0; n = this.top; out += show(n) + show(script()); }`;

const NARROWED = `${SHOW}
function string(c) { let u = c ? "a" : 1; let n = 2; if (typeof u === "number") n = u; return n; }
function orNull(c) { let u = c ? null : 1; let n = 2; if (u !== null) n = u; return n; }
function orBoolean(c) { let u = c ? true : 1; let n = 2; if (typeof u === "number") n = u; return n; }
function or(s) { var t = s ? "a" : "", u = t || 1, n = 2; if (typeof u === "number") n = u; return n; }
function and(s) { var t = s ? "a" : "", u = t && 1, n = 2; if (typeof u === "number") n = u; return n; }
function nullish(s) { var t = s ? "a" : null, u = t ?? 1, n = 2; if (typeof u === "number") n = u; return n; }
function assigned(s) { var t = s ? "a" : "", u = (t ||= 1), n = 2; if (typeof u === "number") n = u; return n; }
function chained(s) { var t = s ? "a" : "", u = t || (s === 0 && 1) || 3, n = 2; if (typeof u === "number") n = u; return n; }
function ofBoolean(s) { var t = s > 1, u = t || 1, n = 2; if (typeof u === "number") n = u; return n; }
out += show(or(true)) + show(or(false)) + show(and(true)) + show(and(false)) + show(nullish(true)) + show(nullish(false));
out += show(assigned(true)) + show(assigned(false)) + show(chained(true)) + show(chained(false)) + show(chained(0));
out += show(ofBoolean(2)) + show(ofBoolean(0));
out += show(string(true)) + show(string(false)) + show(orNull(true)) + show(orNull(false));
out += show(orBoolean(true)) + show(orBoolean(false));`;

// The checker does not find `space.Point` in a TypeScript file, and answers its error type.
const UNFOUND_MEMBER = `var out = ""; var space = {};
(function () {
  function Point(x) { this.x = x; }
  space.Point = Point; var P = space.Point;
  space.make = function (k) { var n = parseInt("-1"); if (k > 5) n = k - 1; if (k > 7) n = new P(3); return n; };
})();
out += space.make(1) + "," + space.make(6) + "," + space.make(8).x;`;

describe("#8817 a local stored a value the program shows to be dynamic lives on the dynamic carrier", () => {
  it.each([
    ["a script var's, a function's and a closure's value", GLOBALS_AND_CALLS],
    ["the result of a built-in the program may have replaced", BUILT_INS],
    ["the result of a built-in held by a variable", HELD_BUILT_INS],
    ["a member of an instance", INSTANCES],
    ["`this` and its members in a class, an object literal and a Script", MEMBERS_OF_THIS],
    ["a local of several types the checker narrows", NARROWED],
  ])(
    "%s: no abort, agrees with node",
    async (_, source) => {
      expect(await abortBodies(source, script())).toEqual([]);
      await agreesWithNode(source, true, script(), freshRealmOut);
    },
    240_000,
  );

  it("an instance of a constructor the checker does not find: no abort, agrees with node", async () => {
    const options = { ...script(), fileName: "test.ts" } as Test262CompileOptions;
    expect(await abortBodies(UNFOUND_MEMBER, options)).toEqual([]);
    await agreesWithNode(UNFOUND_MEMBER, true, options);
  }, 240_000);

  it("keeps a typed number whose stores are numbers, whatever they read", async () => {
    // One local per function: of locals that share a slot (#8757) only one keeps its name.
    const source = `var count = 3, text = "5"; text = 5;
      function k() { return 4; }
      function home() { var n = 0; n = count; n += k(); return n; }
      function math(v) { var n = 0; n = Math.max(v, text); n += Math.log(v); return n; }
      function compound(v) { var n = 1; n *= text; n -= v; return n; }
      function converted(v) { var n = 0; n = +text; n = parseInt(v); n = Number(v); n = v | 0; return n; }
      function constant(v) { var n = 0; n = Number.MAX_VALUE; n = NaN; n = Infinity; n = v ? 1 : 2; return n; }
      function joined(v) { var n = 0, a = v ? 1 : 2, b = 3; n = a || b; n = a && b; n = v ? a : b; return n; }
      var r = home() + math(1) + compound(1) + converted(1) + constant(1) + joined(1);`;
    const slots = ["home.n:i32", "math.n:f64", "compound.n:f64", "converted.n:i32", "constant.n:f64", "joined.n:f64"];
    const locals = slots.map((slot) => slot.split(":")[0]!);
    expect(await slotTypes(source, locals, script())).toEqual(slots);
  }, 120_000);
});
