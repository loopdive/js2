// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8689 — built-in functions reached as values on the Prepared path: the Error constructors, RegExp and Date called and
// constructed through a value (§20.5.1.1, §22.2.4.1, §21.4.2.1), `new` of a bound built-in (§10.4.1.2), a held
// constructor as the `this` of Array.from and Array.of (§23.1.2), and String.prototype.localeCompare (§22.1.3.12).
import { afterEach, it, vi } from "vitest";
import { abortsAtRunTime, agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 240_000;

const agrees = (name: string, source: string) =>
  it(name, async () => agreesWithNode(source, true, runnerOptions(), freshRealmOut), SLOW);

agrees(
  "a constructor found under X.prototype.constructor or x.constructor",
  `var out = [];
var E = Error.prototype.constructor, R = RegExp.prototype.constructor, S = String.prototype.constructor;
var e = new E, r = new R, s = new S("one");
out.push(e.constructor === Error, Error.prototype.isPrototypeOf(e), String(e), E("m").message);
out.push(r instanceof RegExp, r.source, new R("a+", "g").test("caab"), R("b", "i").ignoreCase);
out.push(s == "one", s.constructor === String, s.length);
var t = new TypeError("q");
out.push(new t.constructor("z").message, new t.constructor() instanceof TypeError, t.constructor("c").name);
out.push(new /a/g.constructor("b").source, new Date(3).constructor.prototype === Date.prototype);
out = out.join();`,
);

agrees(
  "constructors held in variables, arrays and properties",
  `var out = "", F = [Error, RangeError, SyntaxError];
for (var i = 0; i < F.length; i++) { var v = new F[i]("m" + i, { cause: i }); out += v + v.cause + F[i]("c").message; }
var D = Date, o = { C: RegExp };
out += new D(2000, 1, 2, 3).getHours() + "," + new D(7).getTime() + "," + new D(new D(9)).getTime() + "," + new D(undefined).getTime();
var r = o.C("a"), same = o.C(r), copy = new o.C(r);
out += (r === same) + "" + (r === copy) + copy.source;`,
);

agrees(
  "arguments convert in order, and a getter of the options runs after the message",
  `"use strict";
var log = "";
var message = { toString: function () { log += "m"; return "M"; } };
var options = { get cause() { log += "c"; return 1; } };
var flags = { toString: function () { log += "f"; return "g"; } };
var E = TypeError, R = RegExp, D = Date;
var e = new E(message, options), r = new R(message, flags);
var d = new D({ valueOf: function () { log += "y"; return 2001; } }.valueOf(), { valueOf: function () { log += "n"; return 5; } });
var out = [log, e.message, e.cause, r.source, r.flags, d.getFullYear(), d.getMonth()].join();`,
);

agrees(
  "new of a bound built-in takes the bound arguments, then its own, and counts them",
  `function construct(f, args) { var bound = Function.prototype.bind.apply(f, [null].concat(args)); return new bound(); }
var d = construct(Date, [1957, 4, 27]);
var out = [Object.prototype.toString.call(d), d.getFullYear(), d.getMonth(), d.getDate()];
var B = Date.bind(null, 2000).bind(null, 3), b = new B(4, 5);
out.push(b.getMonth(), b.getDate(), b.getHours());
var S = String.bind(null, "ab"), None = String.bind(), N = Number.bind(null, "12");
out.push(new S + "", new S().length, S(), new None().length, new (String.bind(null, undefined)) + "", new N() + 1, typeof new N());
var R = RegExp.bind({}, "x+"), r = new R("g");
out.push(r.source, r.global, r instanceof RegExp, R("i").ignoreCase);
var E = RangeError.bind(null, "boom"), e = new E({ cause: 4 });
out.push(String(e), e.cause, e instanceof RangeError, E().message);
out.push(new (Object.bind(null, "s"))().length, typeof new (Object.bind())());
out = out.join();`,
);

agrees(
  "a program that replaces a constructor property, or bind itself, gets its own function",
  `var E = Error, out = "";
Error.prototype.constructor = function (q) { this.q = q; };
out += new new E("a").constructor(5).q + new E("b").message;
var o = { constructor: function (q) { this.q = q; } };
out += new o.constructor(4).q;
Object.defineProperty(RegExp.prototype, "constructor", { get: function () { out += "g"; return E; } });
out += new (/a/.constructor)("r").message;
Function.prototype.bind = function () { return function () { this.own = 1; }; };
out += new (Date.bind(null))().own;`,
);

agrees(
  "a bound constructor's target decides whether new is allowed",
  `var out = "";
var T = TypeError.bind(null, "x");
try { throw T(); } catch (e) { out += e.message + e.name; }
var parse = Date.prototype.getTime.bind(new Date(5));
out += parse();
try { new parse(); out += "no"; } catch (e) { out += e instanceof TypeError; }`,
);

agrees(
  "a program that names Symbol reads the constructors as values, and constructs of primitives",
  `var key = Symbol("k"), o = {}, C = [Error, RegExp, Date], out = [];
o[key] = 1;
for (var i = 0; i < C.length; i++) out.push(typeof C[i], C[i].length, C[i].prototype.constructor === C[i]);
out.push(new C[0]("m").message, new C[1]("a+", "g").source, new C[2](5).getTime(), o[key]);
out = out.join();`,
);

agrees(
  "a program with a Symbol of its own still reads the constructors as values",
  `var Symbol = 1, E = TypeError, R = RegExp, D = Date;
function read() {
  try { null.x; } catch (e) { return "" + (e.constructor === E) + typeof e.constructor.prototype; }
}
var out = read() + typeof R + typeof D;`,
);

agrees(
  "Array.from and Array.of construct a held constructor",
  `var B = Boolean, N = Number, S = String, D = Date, out = [];
var tag = Object.prototype.toString;
var b = Array.from.call(Boolean, []), n = Array.of.call(Number, 5), d = Array.of.call(Date, 5);
out.push(tag.call(b), b.valueOf(), b.length, tag.call(n), n.valueOf(), n[0], n.length, tag.call(d), d.getTime(), d[0]);
try { Array.of.call(String, "q"); out.push("no"); } catch (e) { out.push(e instanceof TypeError); }
out = out.join();`,
);

agrees(
  "localeCompare orders by letter, then by case, as the root collation does",
  `var out = "", P = ["", "a", "A", "b", "B", "ab", "aB", "Ab", " a", "a b", "a-b", "_", "10", "9", "z", "~", "\\t",
  "\\u672a\\u5b9a\\u4e49", "a\\u672a", "undefined", "UNDEFINED"];
for (var i = 0; i < P.length; i++) for (var j = 0; j < P.length; j++) out += P[i].localeCompare(P[j]);
var s = ["b", "a", "C", "B", "c", "_x"];
s.sort(function (a, b) { return a.localeCompare(b); });
out += s.join();`,
);

agrees(
  "localeCompare of every pair of ASCII characters it knows",
  `var out = "", C = "\\t\\n\\v\\f\\r";
for (var u = 32; u < 127; u++) C += String.fromCharCode(u);
for (var i = 0; i < C.length; i++) { for (var j = 0; j < C.length; j++) out += C.charAt(i).localeCompare(C.charAt(j)); }`,
);

agrees(
  "localeCompare converts its receiver, then its argument, and takes a missing one as undefined",
  `var log = "", out = [];
var a = { toString: function () { log += "a"; return "x"; } }, z = { toString: function () { log += "z"; return "Y"; } };
var f = String.prototype.localeCompare;
out.push(f.call(a, z), log, f.call(false, "g"), f.call(12, "2"), new String("h").localeCompare(new String("h")));
[null, undefined].forEach(function (v) { try { f.call(v, "a"); } catch (e) { out.push(e instanceof TypeError); } });
out.push("undefined".localeCompare(), "UNDEFINED".localeCompare(undefined), "\\u00e9".localeCompare("\\u00e9"));
out.push("a".localeCompare("b", undefined, undefined), f.length, f.name);
var o = { localeCompare: f, toString: function () { return "m"; } };
out.push(o.localeCompare("n"));
String.prototype.localeCompare = function (x) { return "own" + x; };
out.push("a".localeCompare("b"));
out = out.join();`,
);

it(
  "what the realm's collation does not cover aborts by name",
  async () => {
    const outside = "localeCompare of characters outside the realm's collation";
    for (const [call, reason] of [
      [`"\\u00e9".localeCompare("f")`, outside],
      [`"a".localeCompare("b\\u0301")`, outside],
      [`"\\u4e00".localeCompare("\\u4e01")`, outside],
      [`"a".localeCompare("b", "de")`, "localeCompare with locales or options"],
      [`"a".localeCompare("b", undefined, {})`, "localeCompare with locales or options"],
    ] as const)
      await abortsAtRunTime(`var out = ${call};`, runnerOptions(), reason);
  },
  SLOW,
);
