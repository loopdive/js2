// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8902 — a TypedArray's elements as own properties on the Prepared path: descriptors, own keys, definitions, integrity
// levels, and a [[Set]] whose Receiver is another object. Each program computes `out` from many sub-checks and is
// checked against node, with a wrong answer that must throw (tests/helpers/prepared-node-agreement.ts).
import { describe, expect, it } from "vitest";
import { abortsAtRunTime, agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 300_000;

/** `log` collects answers, `t` turns a throw into its name, `d` renders an own data descriptor. */
const PRELUDE = `var out = "", log = function () { out += Array.prototype.map.call(arguments, String).join(" ") + "\\n"; };
function t(f) { try { return String(f()); } catch (e) { return "!" + e.name; } }
function d(o, k) {
  var x = Object.getOwnPropertyDescriptor(o, k);
  return x && [typeof x.value, String(x.value), x.writable, x.enumerable, x.configurable].join();
}
`;

const agrees = (body: string, node = freshRealmOut) => agreesWithNode(PRELUDE + body, true, runnerOptions(), node);

describe("#8902 — own descriptors and keys", () => {
  it("describe an element, and keys that only look like one", { timeout: SLOW }, () =>
    agrees(`var u = new Uint8Array([1, 2]), s = Symbol("s");
log(d(u, "0"), d(u, 2), d(u, "-0"), d(u, "1.5"), d(u, "length"));
u.foo = 5; u[s] = 1; u["01"] = 6;
log(d(u, "foo"), d(u, "01"), Reflect.ownKeys(u).map(String), Object.keys(u), Object.getOwnPropertyNames(u));
log(Object.entries(u).join("|"), JSON.stringify(Object.assign({}, u)), JSON.stringify({ ...new Float64Array([1.5, NaN]) }));
var walked = ""; for (var k in u) walked += k + ";"; log(walked);
var g = new BigInt64Array([1n, -2n]); log(d(g, "0"), d(g, 2), Object.keys(g));
log(Reflect.ownKeys(new Int16Array(new ArrayBuffer(8), 2, 2)), Reflect.ownKeys(new Uint8Array(1101)).slice(-2));`),
  );

  it("see a detached buffer, also in the middle of a for-in", { timeout: SLOW }, () =>
    agrees(`var ab = new ArrayBuffer(3), u = new Uint8Array(ab), walked = ""; u.x = "y";
for (var k in u) { walked += k; if (k === "0") ab.transfer(); }
log(walked, Reflect.ownKeys(u), d(u, "0"), Reflect.defineProperty(u, "0", { value: 1 }));
log(t(function () { return Object.defineProperty(u, "0", { value: 1 }); }), t(function () { return Object.freeze(u).x; }));
var ab2 = new ArrayBuffer(2), w = new Uint8Array(ab2);
log(Reflect.defineProperty(w, "0", { value: { valueOf: function () { ab2.transfer(); return 3; } } }), w[0], w.length);`),
  );
});

describe("#8902 — definitions", () => {
  it("convert the value once, after the descriptor's checks", { timeout: SLOW }, () =>
    agrees(`var u = new Uint8Array([1, 2]), order = [];
log(Object.defineProperty(u, "0", { value: "7" })[0], t(function () { return Object.defineProperty(u, "2", { value: 7 }); }));
log(Reflect.defineProperty(u, "1", { value: 300 }), u[1], Reflect.defineProperty(u, "1", {}), Reflect.defineProperty(u, "5", { value: 1 }));
log(["configurable", "enumerable", "writable"].map(function (name) { return Reflect.defineProperty(u, "1", { value: 3, [name]: false }); }), u[1]);
log(Reflect.defineProperty(u, "1", { get: function () { return 1; } }), Reflect.defineProperty(u, "-0", { value: 1 }), Reflect.defineProperty(u, "1.5", { value: 1 }));
log(Reflect.defineProperty(u, "1", { get value() { order.push("get"); return { valueOf: function () { order.push("convert"); return 9; } }; } }), order, u[1]);
log(t(function () { return Reflect.defineProperty(u, "1", 1); }), t(function () { return Reflect.defineProperty(u, "1", { value: Symbol() }); }), t(function () { return Reflect.defineProperty(u, "1", { value: 1n }); }));
log(Object.defineProperty(new Float32Array(1), "0", { value: undefined })[0]);
class T extends Uint8Array {} log(Object.defineProperty(new T(2), 1, { value: 8, enumerable: true })[1]);`),
  );

  it("of BigInt arrays and of ordinary keys", { timeout: SLOW }, () =>
    agrees(`var g = new BigInt64Array(2);
log(Reflect.defineProperty(g, "1", { value: 5n }), t(function () { return Reflect.defineProperty(g, "1", { value: 6 }); }));
log(Object.defineProperty(g, "0", { value: "7", writable: true, enumerable: true, configurable: true })[0]);
log(t(function () { return Object.defineProperty(g, "1.5", { value: 8n }); }), Object.defineProperty(g, "01", { value: 8 })["01"], Reflect.ownKeys(g));
Object.defineProperty(g, "acc", { get: function () { return this[1]; }, set: function (v) { this[1] = v; }, configurable: true, enumerable: true });
g.acc = 41n; log(g.acc, Object.keys(g), delete g.acc, Object.keys(g), t(function () { "use strict"; return delete g[0]; }));`),
  );

  it("through a proxy", { timeout: SLOW }, () =>
    agrees(`var u = new Uint8Array([1, 2]), p = new Proxy(u, {});
log(Reflect.defineProperty(p, "0", { value: 5 }), u[0], Reflect.defineProperty(p, "4", { value: 5 }), t(function () { Object.defineProperty(p, "4", { value: 5 }); }));
log(Reflect.ownKeys(p), Object.keys(p), d(p, "1"), t(function () { "use strict"; p[1] = 9; return u[1]; }));
log(Reflect.defineProperty(new Proxy([1, 2], {}), "length", { value: 1 }), Reflect.defineProperty(new Proxy(Object.preventExtensions({}), {}), "x", { value: 1 }));`),
  );
});

describe("#8902 — integrity levels", () => {
  it("of a TypedArray, with and without elements", { timeout: SLOW }, () =>
    agrees(`log(t(function () { return Object.freeze(new Uint8Array(1)); }), Object.isFrozen(Object.freeze(new Uint8Array(0))), Object.isSealed(Object.seal(new Float32Array(0))));
var n = Object.preventExtensions(new Uint8Array(1));
log(Object.isFrozen(n), Reflect.defineProperty(n, "x", { value: 1 }), Reflect.defineProperty(n, "0", { value: 4 }), n[0]);
log(t(function () { return Reflect.defineProperty(n, "x", { get: 1 }); }), t(function () { return Object.defineProperty(n, "x", { value: 1 }); }));`),
  );

  it("of ordinary objects and arrays: a new property is refused, a kept one is not", { timeout: SLOW }, () =>
    agrees(`var f = Object.freeze({}), c = Object.preventExtensions(Object.defineProperty({}, "a", { value: 1, configurable: true })), a = Object.preventExtensions([1, 2]);
log(Reflect.defineProperty(f, "a", { value: 1 }), t(function () { return Reflect.defineProperty(f, "a", { get: 1 }); }));
log(Reflect.defineProperty(c, "a", { value: 2, configurable: false }), c.a, Reflect.defineProperty(a, "5", { value: 1 }), Reflect.defineProperty(a, "length", { value: 1 }), a.length);`),
  );
});

describe("#8902 — integrity levels of a proxy", () => {
  it("run its traps in order, and hold where they answer so", { timeout: SLOW }, () =>
    agrees(`function traced(target, list) { return new Proxy(target, {
  preventExtensions: function(o){ list.push("prevent"); return Reflect.preventExtensions(o); },
  ownKeys: function(o){ list.push("keys"); return Reflect.ownKeys(o); },
  getOwnPropertyDescriptor: function(o,k){ list.push("describe "+String(k)); return Reflect.getOwnPropertyDescriptor(o,k); },
  defineProperty: function(o,k,d){ list.push("define "+String(k)+" "+Object.keys(d).map(function(n){return n+"="+d[n];})); return Reflect.defineProperty(o,k,d); } }); }
var s=Symbol("s"), make=function(){ var o={ b:1, get a(){return 2;} }; o[s]=3; o[0]=4; return o; };
var o1=make(), l1=[], o2=make(), l2=[];
var p1=traced(o1,l1); log(Object.seal(p1)===p1, l1, Object.isSealed(o1), Object.isFrozen(o1));
var p2=traced(o2,l2); log(Object.freeze(p2)===p2, l2, Object.isFrozen(o2), t(function(){"use strict"; p2.b=5;}), o2.b);
log(t(function(){ return Object.seal(new Proxy({}, { preventExtensions: function(){ return false; } })); }));
log(t(function(){ return Object.freeze(new Proxy({}, { preventExtensions: function(){ throw new RangeError(); } })); }));
log(t(function(){ return Object.seal(new Proxy({x:1}, { defineProperty: function(){ return false; } })); }));
var r=Proxy.revocable({},{}); r.revoke(); log(t(function(){ return Object.freeze(r.proxy); }));
var gone=[]; Object.freeze(new Proxy({x:1,y:2}, { getOwnPropertyDescriptor: function(o,k){ gone.push(k); return Reflect.getOwnPropertyDescriptor(o,k); } })); log(gone);
var inner={x:1}; Object.freeze(new Proxy(new Proxy(inner,{}),{})); log(Object.isFrozen(inner), t(function(){ return Object.freeze(new Proxy(new Uint8Array(1),{})); }), t(function(){ return Object.freeze(new Proxy(new Uint8Array(0),{})).length===undefined; }));`),
  );
});

describe("#8902 — [[Set]] with another Receiver", () => {
  it("answers what the TypedArrays on either side do", { timeout: SLOW }, () =>
    agrees(`var a = new Uint8Array([1, 2]), b = new Uint8Array([3, 4, 5]), o = {};
log(Reflect.set(a, 0, 9, b), a[0], b[0], Reflect.set(a, 2, 9, b), b[2], Reflect.set(b, 2, 9, a), a[2]);
log(Reflect.set(a, 1, "x", o), o[1], Reflect.set(a, 7, 1, o), "7" in o, Reflect.set(a, "zz", 1, o), o.zz, Reflect.set(a, 0, 1, "prim"), Reflect.set(a, 9, 1, "prim"));
log(Reflect.set({}, "1", 77, a), a[1], Reflect.set({}, "5", 77, a), Reflect.set({}, "q", 77, a), a.q, Reflect.set(a, 1, 2, Object.freeze({})));`),
  );
});

describe("#8902 — where node differs from the specification", () => {
  // The specification's answer: node 22 seals a TypedArray with elements, and calls a detached one it froze not frozen.
  it("a TypedArray with elements is not sealed, a detached one can be frozen", { timeout: SLOW }, () =>
    agrees(
      `var u = new Uint8Array(1), x = new Uint8Array(1);
x.y = 1; x.buffer.transfer();
log(t(function () { return Object.seal(u); }), Object.isExtensible(u), Object.isSealed(u), Object.isFrozen(Object.freeze(x)));`,
      () => "!TypeError false false true\n",
    ),
  );
});

describe("#8902 — a data define of an element that the realm runs itself", () => {
  it("a JSON.parse reviver walks a typed array that a callback stored", { timeout: SLOW }, () =>
    agrees(`log(JSON.stringify(JSON.parse('{"a":1,"b":2}', function (k, v) { if (k === "a") this.b = new Uint8Array([1, 2]); return k === "0" ? 55 : v; })));
var seen=[]; var r=JSON.parse('{"a":1,"b":2}', function (k, v) { if (k === "a") { this.b = new Uint8Array([1, 2, 3]); this.b.x="n"; } seen.push(k+"="+(typeof v)+(k===""||k==="b"?"":v)); if (k==="1") return undefined; if (k==="0") return 300; return v; });
log(seen, Reflect.ownKeys(r.b), JSON.stringify(r));
var ab=new ArrayBuffer(3), s2=[]; r=JSON.parse('{"a":1,"b":2}', function (k, v) { if (k === "a") this.b = new Uint8Array(ab); s2.push(k+typeof v); if (k==="0") ab.transfer(); return k==="1"?7:v; });
log(s2, Reflect.ownKeys(r.b));`),
  );

  it("an array method fills the typed array its species answers", { timeout: SLOW }, () =>
    agrees(`function species(make){ var a=[1,2,3]; a.constructor={}; a.constructor[Symbol.species]=make; return a; }
var m=species(function(){ return new Uint8Array(3); }).map(function(q){ return q*2; });
log(m, Reflect.ownKeys(m), m instanceof Uint8Array);
log(t(function(){ return species(function(){ return new Uint8Array(1); }).map(function(q){ return q*2; }); }));
var f=species(function(){ return new Float64Array(2); }).filter(function(q){ return q!==2; }); log(f, Reflect.ownKeys(f));
log(t(function(){ return species(function(){ return new Uint8Array(3); }).concat([4]); }), t(function(){ return species(function(){ return new Uint8Array(3); }).slice(1); }), t(function(){ return species(function(){ return new Uint8Array(3); }).splice(1); }));
log(species(function(){ return new Uint8Array(6); }).flatMap(function(q){ return [q,q]; }));`),
  );
});

describe("#8902 — a getter of the attributes that changes the object", () => {
  it("runs before the object is asked whether it takes the definition", { timeout: SLOW }, () =>
    agrees(`var o = Object.preventExtensions({b:1}); log(Reflect.defineProperty(o, "b", { get value() { delete o.b; return 1; } }), "b" in o);
var p={}; log(Reflect.defineProperty(p, "n", { get value() { Object.preventExtensions(p); return 1; } }), "n" in p);
var q=[1,2]; log(Reflect.defineProperty(q,"length",{ get value(){ q.push(5); return 1; } }), q.length);
var f=Object.freeze({}); log(t(function(){ return Reflect.defineProperty(f,"a",{get:1}); }), Reflect.defineProperty(f,"a",{value:1}));
var u=new Uint8Array(2), n=[]; log(Reflect.defineProperty(u,"0",{ get value(){ n.push("v"); return {valueOf:function(){ n.push("c"); return 4; }}; }, get writable(){ n.push("w"); return true; } }), n, u[0]);
log(t(function(){ return Object.defineProperty(u,"7",{value:1}); }), Object.defineProperty(u,"1",{value:"3"})[1]);
log(Reflect.defineProperty({}, "a", { value: 1, get writable(){ return 1; } }), Object.isSealed(Object.seal({a:1})));`),
  );
});

describe("#8902 — what the realm does not model stops by name", () => {
  it.each([
    ["a map of definitions", "Object.defineProperties(new Uint8Array(1), { 0: { value: 3 } });"],
    ["a TypedArray as another object's prototype", "Object.create(new Uint8Array(1))[0];"],
  ])("%s", { timeout: SLOW }, async (_label, source) =>
    expect(await abortsAtRunTime(source, runnerOptions())).toBe(
      "__realm_buffer_typed-array-internal-method-the-realm-does-not-model",
    ),
  );
});
