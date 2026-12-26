// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#9401) `Object.setPrototypeOf(object, proxy)`: the object, and each one that inherits from it, asks the proxy for what
// it lacks, whatever was known of it before.
import { it } from "vitest";
import { abortsAtRunTime, agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

const TRACED = `var out = "", log = [];
function add(name, v) { out += name + "=" + String(v) + " " + log.join() + "\\n"; log = []; }
function name(run) { try { return run(); } catch (e) { return e.name; } }
var proxy = new Proxy({ base: "b", shared: "p" }, {
  get: function (t, k, r) { log.push("g:" + String(k) + (r === object || r === child || r === array)); return Reflect.get(t, k, r); },
  has: function (t, k) { log.push("h:" + String(k)); return Reflect.has(t, k); },
  set: function (t, k, v, r) { log.push("s:" + String(k)); return Reflect.set(t, k, v, r); },
  getOwnPropertyDescriptor: function (t, k) { log.push("d:" + String(k)); return Reflect.getOwnPropertyDescriptor(t, k); },
  ownKeys: function (t) { log.push("k"); return Reflect.ownKeys(t); },
  getPrototypeOf: function (t) { log.push("p"); return Reflect.getPrototypeOf(t); }
});
var object = { own: 1, shared: "o", get acc() { return this.own; }, set st(v) { this.own = v; } };
var child = Object.create(object), array = [1, 2, 3], alias = object;
`;

it.each([
  [
    "an object and one that inherits from it",
    `add("before", object.base);
add("answer", Object.setPrototypeOf(object, proxy) === object);
add("reads", [object.own, object.shared, object.base, object.acc, object.nothing]);
object.st = 5; add("setter", object.own);
object.fresh = 7; add("write", object.fresh);
add("in", ["own" in object, "base" in object, "none" in object]);
add("prototype", [Object.getPrototypeOf(object) === proxy, Object.setPrototypeOf(object, proxy) === alias]);
add("keys", [Object.keys(object), Object.getOwnPropertyNames(object), Object.entries(object)]);
add("delete", [delete object.fresh, object.fresh]);
add("own only", [Object.prototype.hasOwnProperty.call(object, "base"), JSON.stringify(Object.getOwnPropertyDescriptor(object, "own"))]);
var keys = []; for (var k in object) keys.push(k); add("for-in", keys);
add("child", [child.base, child.own, "base" in child, Object.getPrototypeOf(child) === object]);
child.z = 3; add("child write", child.z);
add("isPrototypeOf", [Object.prototype.isPrototypeOf.call(object, child), Object.prototype.isPrototypeOf.call(proxy, child), object instanceof Object]);
add("json", JSON.stringify(object));
add("copy", [JSON.stringify({ ...object }), JSON.stringify(Object.assign({}, child))]);
Object.defineProperty(object, "d", { value: 1 }); add("read-only", [Reflect.set(object, "d", 2), Reflect.set(child, "d", 2), object.d]);
Object.freeze(object); add("frozen", [Object.isFrozen(object), Reflect.set(object, "q", 1), object.q]);`,
  ],
  [
    "an array",
    `Object.setPrototypeOf(array, proxy);
add("reads", [array.length, array[1], array[7], array.base]);
array[5] = 9; add("write", array.length);
add("in", [1 in array, 4 in array]);
add("methods", [Array.prototype.indexOf.call(array, 9), Array.prototype.join.call(array, "-"), Array.isArray(array)]);
add("tag", Object.prototype.toString.call(array));
array.length = 0; add("emptied", [array.length, array[0]]);
var list = Object.setPrototypeOf([3, 1, , 2], new Proxy(Array.prototype, {}));
var text = ""; for (var v of list) text += v;
add("own methods", [text, list.map(String).length, list.sort().join(), list.concat([4]).length, list.push(7), list.pop(), list.shift(), JSON.stringify(list)]);`,
  ],
  [
    "the prototype of objects whose reads ran before",
    `function Entry(a) { this.a = a; } Entry.prototype.twice = function () { return this.a * 2; };
class Point { constructor(x) { this.x = x; } #hidden = 4; get hidden() { return this.#hidden; } }
var records = [1, 2, 3, 4].map(function (n) { return new Entry(n); }), points = [new Point(1), new Point(2)];
function read(o) { return o.far + "," + o.twice(); }
var far = new Proxy({ far: "F" }, {});
for (var turn = 0; turn < 3; turn++) {
  if (turn === 1) { Object.setPrototypeOf(Entry.prototype, far); Reflect.setPrototypeOf(Point.prototype, far); records.push(new Entry(9)); }
  add("records", records.map(read)); add("points", points.map(function (p) { return p.far + p.x + p.hidden; }));
}
records[0].b = 1; add("write", [records[0].b, records[0] instanceof Entry, points[0] instanceof Point, new Point(3).far]);`,
  ],
  [
    "links to it, and what stays as it was",
    `var map = new Map([[object, 1]]), weak = new WeakMap([[object, 2]]);
Reflect.setPrototypeOf(object, proxy);
var heir = Object.setPrototypeOf({ h: 1 }, object), made = Object.create(heir), around = new Proxy(object, {});
add("heirs", [heir.base, made.base, made.h, Object.getPrototypeOf(heir) === object]);
add("proxy of it", [around.own, around.base, "base" in around, typeof around, Object.getPrototypeOf(around) === proxy]);
add("collections", [map.get(object), weak.get(object), object === alias]);
add("refused", [name(function () { return Object.setPrototypeOf(Object.preventExtensions({}), proxy); }),
  Reflect.setPrototypeOf(Object.preventExtensions([]), proxy)]);
var target = {}, loop = new Proxy(target, {}); add("own proxy", Object.getPrototypeOf(Object.setPrototypeOf(target, loop)) === loop);
var pair = Proxy.revocable({ r: 1 }, {}), revoked = Object.setPrototypeOf([1], pair.proxy); pair.revoke();
add("revoked", [revoked[0], Array.isArray(revoked), name(function () { return revoked.r; })]);
var number = Object.setPrototypeOf({ valueOf: function () { return 4; } }, new Proxy({ toString: function () { return "S"; } }, {}));
add("converted", [number + 1, \`\${number}\`, number > 3]);
var plain = Object.setPrototypeOf({}, new Proxy(function () {}, {}));
add("no function", [typeof plain, name(function () { return plain(); }), name(function () { return new plain(); }), name(function () { return [1].map(plain); })]);`,
  ],
] as const)("agrees with node on %s", (_label, body) => agreesWithNode(TRACED + body, true, runnerOptions()), 240_000);

// Such a value is known to be made as an ordinary object, and becomes one of the proxy kind.
it(
  "agrees with node on objects that a function made and keeps in local variables",
  () =>
    agreesWithNode(
      `var out = "", far = new Proxy({ far: 5, value: 3, toString: function () { return "S"; }, m: function () { return 9; } }, {});
var list = function () { return new Proxy(Array.prototype, {}); };
class Point { constructor() { this.x = 1; } m() { return this.x; } }
[
  function () { var o = { enumerable: true }, q = {}; Object.setPrototypeOf(o, far); return Object.defineProperty(q, "x", o).x; },
  function () { var o = { a: 1 }; Object.setPrototypeOf(o, far); return [o instanceof Object, o.far, "far" in o, "a" in o, o + "", Object.keys(o), typeof o]; },
  function () { var a = {}, b = { b: 1 }, d = { d: 1 }; Object.setPrototypeOf(b, far); Object.setPrototypeOf(a, b); Object.setPrototypeOf(d, a); return [a.b, d.b + d.far]; },
  function () { var a = [1, 2]; Object.setPrototypeOf(a, list()); var [x, y] = a; a.push(4); a[4] = 5; return [x + y, a[1], a.length, a.indexOf(4), a.join("-")]; },
  function () { var p = new Point(); Object.setPrototypeOf(p, far); return [p.m(), p.x, p.far, p instanceof Point]; },
  function () { var o = { a: 1 }, n = 0; for (var i = 0; i < 3; i++) { n += o.a + ("far" in o ? 10 : 0); if (i === 0) Object.setPrototypeOf(o, far); } return n; }
].forEach(function (run) { out += run() + ";"; });
(function (...rest) { Object.setPrototypeOf(rest, list()); var [x, y] = rest; out += [x + y, rest.length, rest[0]]; })(1, 2);`,
      true,
      runnerOptions(),
    ),
  240_000,
);

it(
  "agrees with node on the writes of a constructor under a proxy",
  () =>
    agreesWithNode(
      `var out = "", log = [], traced = new Proxy({}, { set: function (t, k, v, r) { log.push(k); return Reflect.set(t, k, v, r); } });
function Made(x) { this.x = x; } Made.prototype = Object.create(traced); out += [new Made(1).x, log] + ";";
function Other(y) { this.y = y; } Object.setPrototypeOf(Other.prototype, traced); out += [new Other(2).y, log];`,
      true,
      runnerOptions(),
    ),
  120_000,
);

it(
  "agrees with node where `__proto__` takes the proxy",
  () =>
    agreesWithNode(
      `var o = {}, a = [1]; o.__proto__ = new Proxy({ b: 2 }, {}); a.__proto__ = o; var out = [o.b, a.b, a[0], "b" in a].join();`,
      true,
      runnerOptions(),
    ),
  120_000,
);

// A site that reads an internal slot takes a value of the proxy kind for one without it.
it.each(["new Map()", "new Date(0)", "Promise.resolve(1)", "new Uint8Array(1)", "/a/", "new Error('e')"])(
  "stops by name for %s, which has internal slots",
  (target) =>
    abortsAtRunTime(
      `Object.setPrototypeOf(${target}, new Proxy({}, {}));`,
      runnerOptions(),
      "a prototype change of or to an object that is no ordinary one",
    ),
  120_000,
);

it.each([
  ["Map", "new Heir([[1, 2]])", "Map.prototype.get.call(value, 1)"],
  ["Error", "new Heir('e')", "Object.prototype.toString.call(value)"],
  ["Uint8Array", "new Heir([4])", "value[0]"],
  // (#9723) A wrapper takes the proxy, since a primitive's prototype is one, and stops at its next use as an object.
  ["String", "new Heir('ab')", "Object.keys(value)"],
])(
  "stops for an heir of %s, whose class takes the proxy",
  (parent, value, use) =>
    abortsAtRunTime(
      `class Heir extends ${parent} {} var value = ${value};
Object.setPrototypeOf(Heir.prototype, new Proxy(${parent}.prototype, {})); ${use};`,
      runnerOptions(),
    ),
  120_000,
);
