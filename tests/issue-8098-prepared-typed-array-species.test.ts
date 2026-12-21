// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8098 — on the Prepared path %TypedArray%.from and %TypedArray%.of construct their result from their `this`
// (TypedArrayCreate: a realm TypedArray constructor, %TypedArray%'s TypeError, or any other constructor validated), and
// %TypedArray.prototype%'s map, filter, slice and subarray create theirs by TypedArraySpeciesCreate; some, find and
// findIndex run Array.prototype's own algorithms. Each compile takes seconds, so the sub-checks are batched.
import { afterEach, it, vi } from "vitest";
import { abortsAtRunTime, agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 300_000;
const agrees = (source: string) => agreesWithNode(source, true, runnerOptions());

it(
  "%TypedArray%.from and %TypedArray%.of over each kind of `this` and source",
  async () =>
    agrees(`var TA = Object.getPrototypeOf(Int8Array);
function t(f) { try { return f(); } catch (e) { return e.constructor === TypeError ? "T" : "?"; } }
var out = "" + Int16Array.from([1, "2", 3.5]).join() + "|" + Uint8Array.from({ length: 3, 0: 7, 2: 9 }).join() + "|" +
  Float64Array.from([1, 2], function (v, i) { return v * 10 + i + (this === undefined ? 0 : this.k); }, { k: 100 }).join() +
  "|" + Int8Array.of(1, 2, 300).join() + "|" + Uint8ClampedArray.of().length + "|" + Int8Array.from(new Int16Array([5, 6])).join() +
  "|" + t(function () { return TA.from([]); }) + t(function () { return TA.from.call({}, []); }) +
  t(function () { return Int8Array.from([], 3); }) + t(function () { return Int8Array.from(); }) +
  t(function () { return Int8Array.from(null); }) + (Int8Array.from([1]) instanceof Int8Array) + TA.from.length +
  TA.of.length + TA.from.name + (Int8Array.from === TA.from) + Int32Array.of.call(Float32Array, 1.5, 2.5).join();
var c = 0;
function Ctor(n) { c += n; return new Int8Array(n + 1); }
out += "|" + Int8Array.from.call(Ctor, [4, 5]).join() + c +
  t(function () { return TA.of.call(function () { return new Int8Array(0); }, 1); }) +
  t(function () { return TA.of.call(function () { return {}; }); });`),
  SLOW,
);

it(
  "map, filter, slice and subarray create their result from the receiver's species",
  async () =>
    agrees(`var a = new Int16Array([1, 2, 3, 4, 5]);
var s = a.slice(1, -1), u = a.subarray(1, 4), m = a.map(function (v, i) { return v * 2 + i; });
var f = a.filter(function (v) { return v % 2; });
u[0] = 20;
var b = new Uint8Array([1, 2, 3]); b.constructor = Float64Array;
var g = b.map(function (v) { return v + 0.5; });
var c = new Int8Array(4); c.constructor = undefined;
var out = s.join() + (s instanceof Int16Array) + "|" + u.join() + u.length + u.byteOffset + (u.buffer === a.buffer) +
  a.join() + "|" + m.join() + "|" + f.join() + "|" + (g instanceof Float64Array) + g.join() + "|" +
  (c.slice() instanceof Int8Array) + c.subarray(2).length + "|" + new Float32Array([1.5, 2.5]).slice(-1).join() +
  new Uint8Array(4).subarray(-1, 9).length;
function t(f) { try { f(); return "ok"; } catch (e) { return e.constructor.name; } }
var d = new Int8Array(2); d.constructor = 1;
var e = new Int8Array(2); e.constructor = Object.getPrototypeOf(Int8Array);
var w = new Int8Array(new ArrayBuffer(8), 1); w.constructor = Int16Array;
out += "|" + t(function () { d.slice(); }) + t(function () { e.map(function () {}); }) + t(function () { a.map(); }) +
  t(function () { w.subarray(0); }) + w.slice().length;`),
  SLOW,
);

it(
  "some, find and findIndex over a TypedArray's elements",
  async () =>
    agrees(`var a = new Int16Array([1, 2, 3, 4, 5]); var seen = "";
var out = "" + a.some(function (v) { return v > 4; }) + a.some(function (v) { return v > 40; }) +
  a.find(function (v) { return v > 2; }) + a.findIndex(function (v) { return v > 2; }) +
  a.find(function () { return false; }) + a.findIndex(function () { return false; }) +
  a.find(function (v, i, o) { seen += v + ":" + i + (o === a); a[i + 1] = 9; return i === 1; }) + "|" + seen;`),
  SLOW,
);

it(
  "an own species on a source function selects the result constructor",
  async () =>
    agrees(
      `var a = new Int8Array(2); var C = function () {}; C[Symbol.species] = Uint16Array; a.constructor = C; var out=String(a.slice().constructor === Uint16Array);`,
    ),
  SLOW,
);

it(
  "custom species receives one length for map and all view arguments for subarray",
  async () =>
    agrees(`var a=new Int8Array([3,5]),c=0,other;
a.constructor={};
a.constructor[Symbol.species]=function(n){c++;return other=new Uint16Array(n)};
var r=a.map(function(x){return x+260});
var out=[c,r===other,r[0],r[1]].join('|');
var args;
a.constructor[Symbol.species]=function(b,o,n){c++;args=[b===a.buffer,o,n];return new Uint8Array(b,o,n)};
var v=a.subarray(1);
out+="|"+[c,args,v[0],v.length].join('|');`),
  SLOW,
);

it(
  "rejects short and non-TypedArray results and defaults a null species",
  async () =>
    agrees(`var a=new Int8Array(2),k=Symbol.species; a.constructor={};var out='';
a.constructor[k]=function(){return new Int8Array(0)};try{a.slice()}catch(e){out+=e.name}
a.constructor[k]=function(){return {length:2}};try{a.slice()}catch(e){out+=e.name}
a.constructor[k]=null;out+=a.slice().length;`),
  SLOW,
);

it(
  "a built-in species constructor, whose construction Node answers with a TypeError, is refused by name",
  async () => {
    const calls = [
      ["Array", "map(function () { return 0; })"],
      ["Array", "slice()"],
      ["Array", "subarray(0)"],
      ["Array", "filter(function () { return true; })"],
      ["Map", "slice()"],
      ["Promise", "map(function () { return 0; })"],
      ["ArrayBuffer", "subarray(1)"],
      ["RegExp", "filter(function () { return true; })"],
    ];
    for (const [ctor, call] of calls)
      await abortsAtRunTime(
        `var a = new Int8Array(2); a.constructor = ${ctor};
try { a.${call}; } catch (e) { if (!(e instanceof TypeError)) throw e; }`,
        runnerOptions(),
        "TypedArraySpeciesCreate with a built-in constructor",
      );
  },
  SLOW,
);

it(
  "%TypedArray%.from and .of test IsConstructor of `this` before reading the source",
  async () =>
    agrees(`var log = "";
var src = { get length() { log += "L"; return 1; }, get 0() { log += "0"; return 1; } };
function t(f) { try { f(); return "ok"; } catch (e) { return e.constructor === TypeError ? "T" : "?"; } }
var out = t(function () { return Int8Array.from.call(Math.abs, src); }) + log +
  t(function () { return Uint8Array.from.call(() => 0, src); }) + log + t(function () { return Int8Array.of.call(Math.abs, 1); }) +
  t(function () { return Int8Array.from.call(Int16Array, src); }) + log;`),
  SLOW,
);

it(
  "IsConstructor of `this` in a program without a function of its own",
  async () =>
    agrees(`var out = Int8Array.from([1, 2]).join() + Int16Array.of(3, 4).join() + new Int8Array([1, 2, 3]).slice(1).join();
try { Int8Array.from.call(Math.abs, [1]); } catch (e) { out += e instanceof TypeError; }`),
  SLOW,
);

it(
  "%TypedArray%.from lists a program iterator's values (the protocol, #8097) before it creates the result",
  async () =>
    agrees(`var log = [];
function counting(n) {
  var it = { i: 0 };
  it.next = function () { log.push("next"); this.i++; return { done: this.i > n, value: this.i }; };
  var o = {}; o[Symbol.iterator] = function () { log.push("@@iterator"); return it; };
  return o;
}
function* g(a) { yield a; yield a + 2; }
function C(n) { log.push("C" + n); return new Int16Array(n); }
var out = Int8Array.from.call(C, counting(3), function (v, k) { log.push("map"); return v * 10 + k; }).join() + "|" +
  Uint8Array.from(g(5)).join() + Float64Array.of.call(C, 1.5).join() + "|" + log.join();`),
  SLOW,
);
