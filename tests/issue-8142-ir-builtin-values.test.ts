// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8142 — realm built-ins as values on the Prepared path: Array.prototype.toString (§23.1.3.36) as a conversion
// method, called at a method site, through a value and by OrdinaryToPrimitive of an array: Get(ToObject(this), "join")
// called where callable (the realm's join in place), else Object.prototype.toString's tag; the wrapper constructors
// called and constructed through a value; Object.prototype.toLocaleString (§20.1.3.5), Invoke(this, "toString").
import { describe, it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 300_000;
const agrees = (body: string) => agreesWithNode(body, true, runnerOptions(), freshRealmOut);

describe("#8142 Array.prototype.toString", () => {
  it(
    "answers a method call, String(), `+` and `==` of arrays: nested, holes, null and undefined elements",
    () =>
      agrees(`var a = [1, [2, 3], undefined, null, "x", , 4];
var o = { toString: function () { return "O"; } };
var out = [a.toString(), String(a), a + "", +[], +[7], [1] == 1, [o, o] + "", String([[]])].join("|");`),
    SLOW,
  );

  it(
    "calls an own or replaced join, and tags an object whose join is not callable",
    () =>
      agrees(`var b = [1, 2];
b.join = function () { return "J" + this.length; };
var c = [3];
c.join = 5;
var out = String(b) + "|" + b.toString() + "|" + String(c) + "|" + c.toString();
Array.prototype.join = function () { return "patched"; };
out += "|" + [9] + "|" + [8].toString();`),
    SLOW,
  );

  it(
    "converts an array by its own valueOf (default and number hint) or toString; a non-callable toString is the TypeError",
    () =>
      agrees(`var a = [1, 2];
a.valueOf = function () { return 42; };
var out = String(a + "") + "|" + String(a * 1) + "|" + (a == 42) + "|" + String(a);
var t = [1, 2];
t.toString = function () { return "own"; };
var c = [4];
c.valueOf = function () { return {}; };
out += "|" + t + "|" + String(t) + "|" + c + "|" + c * 2;
var b = [3];
b.toString = 5;
try { out += "|" + (b + ""); } catch (e) { out += "|" + (e instanceof TypeError); }`),
    SLOW,
  );

  it(
    "is generic through a value: any object and a function; ToObject's TypeError",
    () =>
      agrees(`var f = Array.prototype.toString;
var out = [f.call([4, 5]), f.call({ join: function () { return "obj"; } }), f.call({}), f.call(function () {}),
  Array.prototype.toString.call({ length: 1, 0: "z", join: Array.prototype.join })].join("|");
try { f.call(undefined); out += "|no"; } catch (e) { out += "|" + (e instanceof TypeError); }`),
    SLOW,
  );
});

describe("#8142 the wrapper constructors through a value", () => {
  it(
    "converts as a callback and through a variable, with and without an argument, and constructs wrappers",
    () =>
      agrees(`var out = [1, "a", true, null, undefined].map(String).join("|") + ";" + ["1", "x", ""].map(Number).join("|")
  + ";" + [0, 1, ""].map(Boolean).join("|");
var S = String, N = Number, B = Boolean;
out += ";" + S() + "/" + S(undefined) + "/" + N() + "/" + N(undefined) + "/" + B();
var s = new S("ab"), n = new N(3), b = new B(0);
out += ";" + typeof s + s.length + (s instanceof String) + typeof n + (n + 1) + typeof b + b.valueOf();
function f(g) { return g(); }
function h(g) { return g(undefined); }
out += ";" + f(String) + "/" + h(String) + "/" + f(Number) + "/" + h(Number);`),
    SLOW,
  );
});

describe("#8142 Object.prototype.toLocaleString", () => {
  it(
    "invokes the receiver's toString with the receiver as this; ToObject's TypeError for undefined and null",
    () =>
      agrees(`var root = Object.prototype;
var o = { toString: function () { return "T" + (this === o); } };
var out = [o.toLocaleString(), Object(undefined).toLocaleString(), new Object(null).toLocaleString()].join("|");
var f = Object.prototype.toLocaleString;
out += "|" + f.call([1, 2]) + "|" + f.call(o);
try { f.call(undefined); out += "|no"; } catch (e) { out += "|" + (e instanceof TypeError); }
try { f.call(null); out += "|no"; } catch (e) { out += "|" + (e instanceof TypeError); }`),
    SLOW,
  );
});

describe("Array.prototype.toLocaleString", () => {
  it(
    "converts nested arrays and primitives without explicit wrapper references or source callbacks",
    () => agrees(`var out = [true, ["x", 2], null, , false].toLocaleString();`),
    SLOW,
  );

  it(
    "snapshots length, reads inherited elements, converts each result before the next Get and propagates errors",
    () =>
      agrees(`var log = "";
var item = { get toLocaleString() {
  log += "g";
  return function() {
    log += this === item ? "m" : "?";
    return { toString: function() { log += "s"; a[1] = item2; a[2] = item2; return "X"; } };
  };
} };
var item2 = { toLocaleString: function() { log += "n"; return "Y"; } };
var a = [item, null];
var out = a.toLocaleString() + "|" + log;
var inherited = Object.create({ 1: item2 });
inherited.length = 3;
out += "|" + Array.prototype.toLocaleString.call(inherited);
try { [{ toLocaleString: 3 }].toLocaleString(); out += "bad"; } catch(e) { out += "|" + (e instanceof TypeError); }
var boom = { toLocaleString: function() { throw "stop"; } };
try { [boom, item2].toLocaleString(); } catch(e) { out += "|" + e + "|" + log; }`),
    SLOW,
  );

  it(
    "preserves the primitive receiver of a getter and its returned method",
    () =>
      agrees(`"use strict";
var log = "";
Object.defineProperty(Boolean.prototype, "toString", {
  get: function() {
    log += typeof this;
    return function() { return typeof this; };
  }
});
var out = [true, null, false].toLocaleString() + "|" + log;`),
    SLOW,
  );
});
