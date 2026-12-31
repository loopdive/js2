// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#9748) Reads of a primitive whose prototype has a proxy above it, and another prototype for an object that already has
// one, against Node.
import { it } from "vitest";
import { abortsAtRunTime, agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 180_000;

it.each([
  [
    "reads by each form of key, of a trap with the primitive as receiver",
    `"use strict"; var log = [], y = Symbol("y");
function spy(v) { return new Proxy({}, { get: function (t, k, r) { return String(k) + typeof r + (r === v); } }); }
function read(o, k) { return o[k]; }
[[Number.prototype, 5], [Boolean.prototype, true], [Symbol.prototype, y]].forEach(function (p) {
  Object.setPrototypeOf(p[0], spy(p[1])); log.push(p[1].zz, read(p[1], "zz"), read(p[1], y), read(p[1], Symbol.match), read(p[1], 3));
});
Object.setPrototypeOf(String.prototype, spy("abc"));
log.push("abc".zz, "abc".length, read("abc", 1), read("abc", 7), read("abc", "length"), read("abc", y));
var out = log.join();`,
  ],
  [
    "the prototype's own members first, a getter and a method behind the proxy",
    `var log = [], v = 5;
Object.defineProperty(Number.prototype, "own", { get: function () { "use strict"; return this === v; } });
Object.setPrototypeOf(Number.prototype, new Proxy({ own: 0, toFixed: 0, get g() { "use strict"; return typeof this; }, m: function () { "use strict"; return this + 1; } }, {}));
log.push(v.own, v["own"], v.toFixed(1), v["toFixed"](2), v.g, v["g"], v.m(), v["m"](), v.none === undefined, v.hasOwnProperty("x"));
var out = log.join();`,
  ],
  [
    "a trap that throws, a revoked proxy, an object between",
    `var log = [], P = Number.prototype;
function name(f) { try { return String(f()); } catch (e) { return e.name; } }
Object.setPrototypeOf(P, new Proxy({}, { get: function () { throw new RangeError("a"); } })); log.push(name(function () { return (5).x; }));
var r = Proxy.revocable({}, {}); Object.setPrototypeOf(P, r.proxy); r.revoke(); log.push(name(function () { return (5).x; }));
var o = Object.create(new Proxy({ a: 1, b: 1 }, {})); o.a = 2; Object.setPrototypeOf(P, o); log.push((5).a, (5).b);
var out = log.join();`,
  ],
  [
    "one site that reads objects and primitives",
    `function key(x) { return x.key; }
Object.setPrototypeOf(Number.prototype, new Proxy({ key: 7 }, {}));
var out = [key({ key: 1 }), key(4), key("s"), key(function () {}), key([])].join();`,
  ],
  [
    "a primitive's prototype changed from proxy to proxy, null and back",
    `var log = [], P = Number.prototype, v = 5;
function to(p) { Object.setPrototypeOf(P, p); log.push(v.x, v["x"]); }
to(new Proxy({ x: 1 }, {})); to(new Proxy({ x: 2 }, {})); to(null); to({ x: 3 }); to(new Proxy({ x: 4 }, {})); to(Object.prototype);
Object.setPrototypeOf(P, new Proxy({}, { set: function (t, k, w, r) { log.push(k, w, typeof r); return true; } })); v.a = 1;
var out = log.join() + typeof v.hasOwnProperty;`,
  ],
  [
    "an object's prototype changed likewise, in a function, with an heir",
    `function run() {
  var o = { a: 1 }, heir = Object.create(o), p = new Proxy({ x: 1 }, {}), log = [];
  var q = new Proxy({ x: 2 }, { get: function (t, k, r) { return r === o ? "o" : "heir"; } });
  function to(set, next) { log.push(set(o, next) === (set === Reflect.setPrototypeOf ? true : o), o.x, o.a, heir.x, Object.getPrototypeOf(o) === next, "x" in o); }
  to(Object.setPrototypeOf, p); to(Reflect.setPrototypeOf, q); to(Object.setPrototypeOf, q); to(Object.setPrototypeOf, { x: 9 });
  o.__proto__ = p; log.push(heir.x); to(Reflect.setPrototypeOf, null); to(Object.setPrototypeOf, p);
  Object.preventExtensions(o); log.push(Reflect.setPrototypeOf(o, q), Reflect.setPrototypeOf(o, null), Reflect.setPrototypeOf(o, p));
  try { Object.setPrototypeOf(o, q); } catch (e) { log.push(e.name); }
  return log.join();
}
var out = run();`,
  ],
  [
    "a change that would close a cycle",
    `var o = {}, heir = Object.create(o), log = [];
Object.setPrototypeOf(o, new Proxy({ x: 1 }, {})); var last = Object.create(heir);
[o, heir, last].forEach(function (p) {
  try { Object.setPrototypeOf(o, p); log.push("set"); } catch (e) { log.push(e.name); } log.push(Reflect.setPrototypeOf(o, p));
});
log.push(o.x, last.x, Reflect.setPrototypeOf(o, new Proxy(last, {})), Object.getPrototypeOf(last) === heir);
var out = log.join();`,
  ],
])("agrees with Node: %s", (_name, body) => agreesWithNode(body, true, runnerOptions(), freshRealmOut), SLOW);

// The prototype of a primitive has an internal slot, which the sites that read one cannot see behind a proxy.
const LINKED = "var out = 0, p = new Proxy({}, {}); Object.setPrototypeOf(Number.prototype, p);";
it.each([
  ["the prototype as the target of Reflect", `${LINKED} Reflect.setPrototypeOf(Number.prototype, null);`],
  ["the prototype's own prototype", `${LINKED} Object.getPrototypeOf(Number.prototype);`],
  ["a list from a primitive", `${LINKED} Array.from(5);`],
])(
  "stops, never with a wrong answer: %s",
  (_name, body) => abortsAtRunTime(body, runnerOptions(), undefined, freshRealmOut),
  SLOW,
);
