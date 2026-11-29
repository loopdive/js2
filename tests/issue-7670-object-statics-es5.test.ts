// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7670 — the remaining ES5 `Object` statics on the Prepared path: `preventExtensions` / `isExtensible`, `seal` /
// `isSealed`, `freeze` / `isFrozen`, `keys`, `getOwnPropertyNames` and `getPrototypeOf`, called by name and through
// the value, and every write that must respect the state they make (sloppy: ignored; strict: a TypeError).
//
// Each program computes `out` and is checked against node in a fresh realm, with a wrong answer that must throw
// (tests/helpers/prepared-node-agreement.ts). A non-object argument follows node (ES2015+), not ES5's TypeError.
import { describe, expect, it } from "vitest";
import {
  abortsAtRunTime,
  agreesWithNode,
  freshRealmOut,
  refusal,
  runnerOptions,
} from "./helpers/prepared-node-agreement.js";

const SLOW = 300_000;
const CALLS = "\nvar k__ = function(){ return 1; }; k__();";
const agrees = (body: string) => agreesWithNode(body + CALLS, true, runnerOptions(), freshRealmOut);
const aborts = (body: string) =>
  abortsAtRunTime(body + CALLS, runnerOptions(), undefined, (source) => freshRealmOut(source));
/** `'T'` where `body` throws a TypeError, `'no'` where it completes. */
const TRY =
  "var t = function(g){ try { g(); return 'no'; } catch (e) { return e instanceof TypeError ? 'T' : 'o'; } };\n";

const STATE: readonly (readonly [string, string])[] = [
  [
    "extensibility of every kind of object",
    `var f = function(){}; var a = new Array(1,2); var e = new TypeError('m'); var n = Object.create(null);
var w = new Number(1);
var out = String(Object.isExtensible(f)) + String(Object.isExtensible(a)) + String(Object.isExtensible(e))
  + String(Object.isExtensible(n)) + String(Object.isExtensible(w)) + String(Object.isExtensible(Object.create({})))
  + String(Object.preventExtensions(f) === f) + String(Object.preventExtensions(a) === a)
  + String(Object.preventExtensions(e) === e) + String(Object.preventExtensions(n) === n)
  + String(Object.preventExtensions(w) === w) + String(Object.isExtensible(f)) + String(Object.isExtensible(a))
  + String(Object.isExtensible(e)) + String(Object.isExtensible(n)) + String(Object.isExtensible(w));`,
  ],
  [
    "an empty non-extensible object is sealed and frozen; the tests read each attribute",
    `var o = {}; var b1 = Object.isSealed(o), b2 = Object.isFrozen(o); Object.preventExtensions(o);
var p = {a:1}; Object.preventExtensions(p);
var q = {}; Object.defineProperty(q, 'a', {value: 1, writable: true, configurable: false}); Object.preventExtensions(q);
var s1 = Object.isSealed(q), f1 = Object.isFrozen(q); Object.defineProperty(q, 'a', {writable: false});
var out = String(b1) + String(b2) + String(Object.isSealed(o)) + String(Object.isFrozen(o)) + String(Object.isSealed(p))
  + String(Object.isFrozen(p)) + String(s1) + String(f1) + String(Object.isSealed(q)) + String(Object.isFrozen(q));`,
  ],
  [
    "seal and freeze change every own property's attributes and keep an accessor's functions",
    `var st = {v: 1};
var o = {get g(){ return st.v; }, set g(x){ st.v = x; }, d: 1}; Object.seal(o); o.g = 7;
var dg = Object.getOwnPropertyDescriptor(o, 'g'), dd = Object.getOwnPropertyDescriptor(o, 'd');
var p = {get g(){ return st.v; }, set g(x){ st.v = x; }, d: 1}; var r = Object.freeze(p); p.g = 8; p.d = 9;
var pg = Object.getOwnPropertyDescriptor(p, 'g'), pd = Object.getOwnPropertyDescriptor(p, 'd');
var out = String(o.g) + String(dg.configurable) + typeof dg.get + typeof dg.set + String(dd.configurable)
  + String(dd.writable) + String(dd.enumerable) + String(Object.isSealed(o)) + String(Object.isFrozen(o))
  + String(r === p) + String(p.g) + String(p.d) + String(pg.configurable) + typeof pg.set + String(pd.configurable)
  + String(pd.writable) + String(Object.isFrozen(p));`,
  ],
];

const WRITES: readonly (readonly [string, string])[] = [
  [
    "sloppy writes on a non-extensible and on a sealed object",
    `var o = {a:1, b:2}; Object.preventExtensions(o); o.c = 3; o.a = 10; var d = delete o.b; var t = 'no';
try { Object.defineProperty(o, 'n', {value: 1}); } catch (e) { t = e instanceof TypeError ? 'T' : 'o'; }
Object.defineProperty(o, 'a', {value: 11, enumerable: false});
var s = {a:1}; Object.seal(s); s.c = 3; s.a = 10; var ds = delete s.a; var ts = 'no';
try { Object.defineProperty(s, 'a', {enumerable: false}); } catch (e) { ts = e instanceof TypeError ? 'T' : 'o'; }
Object.defineProperty(s, 'a', {value: 12});
var out = String(o.c) + o.a + String(d) + String(o.b) + t + String(o.hasOwnProperty('n')) + Object.keys(o).length
  + String(s.c) + s.a + String(ds) + ts;`,
  ],
  [
    "sloppy writes on a frozen object: add, write, compound, increment and delete are ignored",
    `var run = function(){ var o = {a:1}; Object.freeze(o); o.c = 3; o.a = 10; o.a += 5; o.a++; ++o.a; o.a--;
  var d = delete o.a; var t = 'no';
  try { Object.defineProperty(o, 'a', {value: 2}); } catch (e) { t = e instanceof TypeError ? 'T' : 'o'; }
  var s = 'no'; try { Object.defineProperty(o, 'a', {value: 1}); s = 'same'; } catch (e) { s = 'threw'; }
  return String(o.c) + o.a + String(d) + t + s; };
var out = run();`,
  ],
  [
    "strict writes: a new key on a non-extensible object, a new key and a delete on a sealed one, all on a frozen one",
    `var f = function(){ 'use strict'; var t = '';
  var tr = function(g){ try { g(); t += 'no'; } catch (e) { t += e instanceof TypeError ? 'T' : 'o'; } };
  var o = {a:1, b:2}; Object.preventExtensions(o); tr(function(){ o.c = 3; }); o.a = 10; var d = delete o.b;
  var s = {a:1}; Object.seal(s); tr(function(){ s.c = 3; }); tr(function(){ delete s.a; }); s.a = 5;
  var z = {a:1}; Object.freeze(z);
  tr(function(){ z.c = 3; }); tr(function(){ z.a = 10; }); tr(function(){ z.a += 5; }); tr(function(){ z.a++; });
  tr(function(){ --z.a; }); tr(function(){ delete z.a; });
  return t + o.a + String(d) + String(o.c) + String(o.b) + s.a + z.a + String(z.c); };
var out = f();`,
  ],
  [
    "a frozen object's setter still runs; writes through a frozen or non-extensible chain",
    `var log = ''; var o = {set s(v){ log += 's' + v; }, get g(){ return 1; }}; Object.freeze(o); o.s = 4; o.g = 9;
var p = Object.freeze({x: 1}); var c = Object.create(p); c.x = 2; c.y = 3;
var f = function(){ 'use strict'; try { c.x = 2; return 'no'; } catch (e) { return e instanceof TypeError ? 'T' : 'o'; } };
var q = {x: 1}; var n = Object.create(q); Object.preventExtensions(n); n.x = 2; q.y = 5; n.y = 6;
var seen = {v: 0}; var sp = {set v(x){ seen.v = x; }}; var so = Object.create(sp); Object.preventExtensions(so); so.v = 8;
var out = log + o.g + String(c.x) + String(c.y) + String(c.hasOwnProperty('x')) + f() + String(Object.isFrozen(c))
  + String(n.x) + String(n.y) + String(n.hasOwnProperty('x')) + String(seen.v) + String(so.hasOwnProperty('v'));`,
  ],
  [
    "arrays: a frozen array's length and elements, a sealed array's length, a non-extensible array's new key",
    `var a = new Array(1, 2); Object.freeze(a); a.length = 0;
var d = Object.getOwnPropertyDescriptor(a, 'length'), d0 = Object.getOwnPropertyDescriptor(a, '0');
var s = new Array(1, 2, 3); Object.seal(s); s.length = 5; var sl = s.length; s.length = 1;
var n = new Array(1, 2, 3); Object.preventExtensions(n); n.tag = 1; n.length = 2;
var f = function(){ 'use strict'; try { a.length = 0; return 'no'; } catch (e) { return e instanceof TypeError ? 'T' : 'o'; } };
var out = String(a.length) + String(a[0]) + String(d.writable) + String(d0.writable) + String(d0.configurable)
  + String(Object.isFrozen(a)) + String(Object.isSealed(s)) + String(Object.isFrozen(s)) + sl + s.length + String(s[2])
  + String(n.tag) + n.length + f();`,
  ],
  [
    "functions and constructed objects",
    `var F = function(a, b){}; F.s = 1; Object.freeze(F); F.s = 2; F.t = 3; F.prototype = 5; var d = delete F.s;
var G = function(){}; G.old = 1; Object.preventExtensions(G); G.neu = 1; G.old = 2;
var C = function(){ this.a = 1; Object.freeze(this); this.a = 2; this.b = 3; }; var c = new C();
var out = String(F.s) + String(F.t) + typeof F.prototype + String(d) + String(Object.isFrozen(F)) + F.length
  + String(G.neu) + G.old + String(c.a) + String(c.b) + String(Object.isFrozen(c)) + String(Object.isFrozen(C.prototype));`,
  ],
];

const READS: readonly (readonly [string, string])[] = [
  [
    "keys: integer keys ascending, then creation order; a deleted key re-added goes last; a redefine keeps its place",
    `var o = {b:1, 10:1, a:2, 2:0, '-1': 3, '01': 4}; var k = Object.keys(o);
var p = {b:1, a:2, c:3}; delete p.b; p.b = 3; Object.defineProperty(p, 'a', {value: 9}); var kp = Object.keys(p);
var q = Object.create({inh: 1}); q.own = 1; Object.defineProperty(q, 'hid', {value: 1});
Object.defineProperty(q, 'acc', {get: function(){ return 1; }, enumerable: true}); var kq = Object.keys(q);
var out = k.length + ':' + k[0] + ',' + k[1] + ',' + k[2] + ',' + k[3] + ',' + k[4] + ',' + k[5] + '|' + kp.length
  + kp[0] + kp[1] + kp[2] + '|' + kq.length + kq[0] + kq[1];`,
  ],
  [
    "keys of every kind of object; the result is a real array; getOwnPropertyNames lists the hidden keys too",
    `var a = new Array('x', 'y'); a.extra = 1; var f = function(){}; f.p = 1; var e = new Error('m'); e.q = 1;
var n = Object.create(null); n.z = 1; var ka = Object.keys(a); var k = Object.keys({a:1, b:2});
var d = Object.getOwnPropertyDescriptor(k, '0');
var go = {b:1, 3:1}; Object.defineProperty(go, 'h', {value: 1}); go.z = 1; var gn = Object.getOwnPropertyNames(go);
var ga = Object.getOwnPropertyNames(new Array('x', 'y'));
var out = ka.length + ka[0] + ka[1] + ka[2] + '|' + Object.keys(f).length + Object.keys(f)[0] + '|'
  + Object.keys(e).length + Object.keys(e)[0] + '|' + Object.keys(n)[0]
  + String(Array.isArray(k)) + String(Object.getPrototypeOf(k) === Array.prototype) + String(d.writable)
  + String(d.enumerable) + String(d.configurable) + d.value + Object.prototype.toString.call(k)
  + gn.length + ':' + gn[0] + gn[1] + gn[2] + gn[3] + '|' + ga.length + ga[0] + ga[1] + ga[2];`,
  ],
  [
    "getPrototypeOf of every kind of object, and its result is the prototype itself",
    `var p = {}; var a = new Array(); var e = new TypeError('m'); var w = new Boolean(false);
var C = function(){ this.v = 1; }; C.prototype.m = function(){ return 4; }; var q = Object.getPrototypeOf(new C());
var r = Object.getPrototypeOf({});
var out = String(Object.getPrototypeOf(Object.create(p)) === p) + String(Object.getPrototypeOf(a) === Array.prototype)
  + String(Object.getPrototypeOf(e) === TypeError.prototype)
  + String(Object.getPrototypeOf(TypeError.prototype) === Error.prototype)
  + String(Object.getPrototypeOf(w) === Boolean.prototype)
  + String(Object.getPrototypeOf(Array.prototype) === Object.prototype) + String(Object.getPrototypeOf(Object.create(null)))
  + String(q === C.prototype) + String(q.m()) + String(q.hasOwnProperty('m')) + String(r === Object.prototype)
  + String(r.hasOwnProperty('toString')) + String(r.hasOwnProperty('nope')) + String(r.constructor === Object)
  + String(Object.getPrototypeOf(r));`,
  ],
  [
    "a non-object argument follows node: returned, not extensible, sealed and frozen, ToObject for the key lists",
    TRY +
      `var k = Object.keys(5);
var out = String(Object.freeze(1)) + String(Object.seal('s')) + String(Object.preventExtensions(true))
  + String(Object.freeze(undefined)) + String(Object.seal(null)) + String(Object.preventExtensions())
  + String(Object.isExtensible(1)) + String(Object.isExtensible('s')) + String(Object.isExtensible(null))
  + String(Object.isExtensible()) + String(Object.isSealed(1)) + String(Object.isSealed()) + String(Object.isFrozen('s'))
  + String(Object.isFrozen(undefined)) + String(Array.isArray(k)) + k.length
  + t(function(){ Object.keys(undefined); }) + t(function(){ Object.keys(null); })
  + t(function(){ Object.getPrototypeOf(undefined); })
  + t(function(){ Object.getPrototypeOf(); });`,
  ],
];

const VALUES: readonly (readonly [string, string])[] = [
  [
    "the statics as values: typeof, name, length, identity, and called through the value",
    `var k = Object.keys, f = Object.freeze, s = Object.isSealed, p = Object.getPrototypeOf,
  n = Object.getOwnPropertyNames, pe = Object.preventExtensions, x = Object.isExtensible;
var o = {q: 1}; var r = f(o); var e = {}; pe(e);
var out = typeof k + k.name + k.length + f.name + p.name + x.name + String(k === Object.keys) + String(k === f)
  + Object.seal.length + Object.isFrozen.name + k(o)[0] + String(r === o) + String(s(o))
  + String(p(o) === Object.prototype) + n(o).length + String(x(e)) + String(x({}));`,
  ],
];

describe("#7670 — the ES5 Object statics on the Prepared path", () => {
  it.each(STATE)("agrees with node: %s", async (_label, body) => agrees(body), SLOW);
  it.each(WRITES)("agrees with node: %s", async (_label, body) => agrees(body), SLOW);
  it.each(READS)("agrees with node: %s", async (_label, body) => agrees(body), SLOW);
  it.each(VALUES)("agrees with node: %s", async (_label, body) => agrees(body), SLOW);

  // The realm holds these objects only in part, or lacks what node adds: an answer over every own property aborts.
  it.each([
    [
      "a static replaced by a statement",
      "Object.freeze = function(o){ return 'mine'; }; var out = String(Object.freeze({}));",
    ],
    [
      "a static replaced through an alias",
      "var O = Object; O.keys = function(o){ return 'm'; }; var out = String(Object.keys({a: 1}));",
    ],
    ["keys of Object.prototype", "var out = String(Object.keys(Object.prototype).length);"],
    ["keys of a String object", "var s = new String('ab'); var out = String(Object.keys(s).length);"],
    [
      "getOwnPropertyNames of a function",
      "var f = function(a){}; var out = String(Object.getOwnPropertyNames(f).length);",
    ],
    ["getPrototypeOf of a function", "var f = function(){}; var out = typeof Object.getPrototypeOf(f);"],
    ["isFrozen of a constructor", "Object.freeze(Array); var out = String(Object.isFrozen(Array));"],
    [
      "isSealed of an error, which has V8's own stack",
      "var e = new Error(); Object.preventExtensions(e); var out = String(Object.isSealed(e));",
    ],
  ])("aborts %s", async (_label, body) => aborts(body), SLOW);

  it(
    "refuses a static replaced under a computed key",
    async () => {
      const body =
        "var key = 'isFro' + 'zen'; var O = Object; O[key] = function(){ return 'm'; };\nvar out = String(Object.isFrozen({}));";
      expect(await refusal(body + CALLS, runnerOptions())).not.toBe("");
    },
    SLOW,
  );
});
