// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#8559) §10.1.9.2 OrdinarySet with a Receiver that is not the object: Reflect.set's fourth argument, and a proxy
// without a `set` trap, which passes itself.
import { it } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SHOW = `var out = "";
function add(x) { out += x + "\\n"; }
function show(o) {
  return Object.getOwnPropertyNames(o).map(function (k) {
    var d = Object.getOwnPropertyDescriptor(o, k);
    return k + "=" + d.value + (d.writable ? "w" : "") + (d.enumerable ? "e" : "") + (d.configurable ? "c" : "");
  }).join();
}
function fixed(o, k, v) { return Object.defineProperty(o, k, { value: v, writable: false, configurable: true }); }
`;

it.each([
  [
    "an ordinary Receiver",
    `var r = { old: 1 };
add([Reflect.set({ x: 1 }, "x", 2, r), Reflect.set({}, "y", 3, r), Reflect.set({}, "old", 4, r), show(r)]);
Object.defineProperty(r, "hidden", { value: 1, writable: true, enumerable: false, configurable: false });
add([Reflect.set({}, "hidden", 5, r), show(r)]);
add([Reflect.set(fixed({}, "x", 1), "x", 2, r), Reflect.set({ q: 1 }, "q", 2, fixed({}, "q", 1)), show(r)]);
add([Reflect.set(Object.create(fixed({}, "far", 1)), "far", 2, r), Reflect.set(Object.create(null), "bare", 6, r)]);
add([Reflect.set({}, "z", 1, Object.preventExtensions({})), Reflect.set({ z: 1 }, "z", 2, Object.freeze({ z: 1 }))]);
var a = [1, 2];
add([Reflect.set({}, "3", 9, a), a.length, Reflect.set({}, "length", 1, a), a.length, a[0]]);
add([Reflect.set({ x: 1 }, "x", 1, 7), Reflect.set({}, "x", 1, "s"), Reflect.set({}, "x", 1, null)]);
var self = { v: 1 };
add([Reflect.set(self, "v", 2, self), self.v]);`,
  ],
  [
    "accessors on either side",
    `var seen = [], r = {};
var o = { set x(v) { seen.push(this === r, v); }, get y() { return 1; } };
add([Reflect.set(o, "x", 1, r), Reflect.set(Object.create(o), "x", 2, r), Reflect.set(o, "y", 3, r), seen, show(r)]);
add([Reflect.set({ x: 1 }, "x", 5, o), seen]);
add(Reflect.set({ set p(v) { seen.push(typeof this); } }, "p", 1, r) + " " + seen);
try { Reflect.set({ set t(v) { throw new RangeError("t"); } }, "t", 1, r); } catch (e) { add(e.name); }`,
  ],
  [
    "a proxy that forwards to its target",
    `var t = { a: 1 }, p = new Proxy(t, {});
p.a = 2; p.b = 3; p["c" + 1] = 4;
add(show(t));
add([Reflect.set(p, "a", 5), Reflect.set(p, "a", 6, t), t.a, Reflect.set(new Proxy(p, { set: null }), "d", 7), show(t)]);
var other = {};
add([Reflect.set(p, "a", 8, other), t.a, show(other)]);
fixed(t, "a", 1); p.a = 9;
add([t.a, Reflect.set(p, "a", 9)]);
add((function () { "use strict"; try { p.a = 9; return "none"; } catch (e) { return e.constructor === TypeError; } })());
var plain = { set z(v) { this.zz = v; } }, acc = new Proxy(plain, {}); acc.z = 1; add([acc.zz, Object.keys(plain)]);
var arr = new Proxy([1, 2, 3], {}); arr[1] = "b"; arr[4] = 5; arr.extra = 6; add([arr.length, arr[1], arr[4], arr.extra]);
add([Reflect.defineProperty([1], "0", { value: 2 }), Reflect.defineProperty([1], "7", { value: 2 })]);`,
  ],
  [
    "a Receiver proxy with traps",
    `var log = [];
function traced(target) {
  return new Proxy(target, {
    getOwnPropertyDescriptor: function (t, k) { log.push("own " + String(k)); return Reflect.getOwnPropertyDescriptor(t, k); },
    defineProperty: function (t, k, d) {
      log.push("define " + String(k) + " " + Object.keys(d).map(function (f) { return f + ":" + d[f]; }));
      Object.defineProperty(t, k, d); return true;
    }
  });
}
var t = { a: 1 }, p = traced(t);
p.a = 2; p.b = 3;
add([log.join(";"), show(t)]); log = [];
add([Reflect.set({}, "a", 4, p), Reflect.set(fixed({}, "a", 1), "a", 5, p), log.join(";"), show(t)]); log = [];
fixed(t, "a", 0);
add([Reflect.set({}, "a", 6, p), log.join(";")]);
add(Reflect.set({}, "n", 1, new Proxy({}, { defineProperty: function () { return false; } })));
var s = Symbol("s"); log = []; p[s] = 1; add([log.join(";"), t[s]]);
var down = Object.create(null); add([Reflect.set(down, "k", 1, p), t.k]);`,
  ],
  [
    "descriptor fields a program puts on Object.prototype",
    `Object.prototype.writable = true;
var o = { get x() { return 1; } }, p = new Proxy(o, {}), r = {};
p.x = 5;
add([typeof Object.getOwnPropertyDescriptor(o, "x").get, o.x, Reflect.set(o, "x", 1, r), Object.keys(r).length]);
delete Object.prototype.writable;
var hit = 0, frozen = Object.freeze({ x: 1 });
Object.prototype.set = function (v) { hit = v; };
add([Reflect.set(frozen, "x", 2, {}), hit]);
delete Object.prototype.set;`,
  ],
  [
    "a TypedArray as object and Receiver",
    `var a = new Uint8Array(4), p = new Proxy(a, {});
add([Reflect.set(p, "0", "7", a), Reflect.set(a, 1, true, a), Reflect.set(a, 2, { valueOf: function () { return 300; } }, a)]);
add([Reflect.set(a, "9", 1, a), a[0], a[1], a[2], a.length]);`,
  ],
  [
    "Object.assign to and from a proxy",
    `var log = [], p;
function traced(target) {
  return new Proxy(target, {
    ownKeys: function (t) { log.push("keys"); return Reflect.ownKeys(t); },
    getOwnPropertyDescriptor: function (t, k) { log.push("own " + String(k)); return Reflect.getOwnPropertyDescriptor(t, k); },
    get: function (t, k, r) { log.push("get " + String(k) + (r === p)); return Reflect.get(t, k, r); },
    set: function (t, k, v, r) { log.push("set " + String(k) + v + (r === p)); return k !== "refused" && Reflect.set(t, k, v, r); }
  });
}
var s = Symbol("s"), t = { a: 1, set acc(v) { this.stored = v; } }, from = { b: 2, a: 3, acc: 4 };
from[s] = 5; p = traced(t);
add([Object.assign(p, from) === p, log.join(";"), show(t), t[s]]); log = [];
try { Object.assign(p, { c: 1, refused: 2, d: 3 }); } catch (e) { add([e.constructor === TypeError, log.join(";"), Object.keys(t)]); }
log = []; p = traced(Object.defineProperty({ z: 1, get y() { return this === p; } }, "hidden", { value: 2 }));
var to = {};
add([Object.assign(to, null, p) === to, log.join(";"), show(to)]);
var bare = new Proxy({}, {}); Object.assign(bare, new Proxy({ q: 1 }, {})); add(show(bare));`,
  ],
])(
  "OrdinarySet with %s",
  async (_name, source) => {
    await agreesWithNode(SHOW + source, true, runnerOptions());
  },
  600_000,
);
