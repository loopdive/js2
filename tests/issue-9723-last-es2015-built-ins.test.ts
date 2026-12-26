// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#9723) What the last ES2015 rows of test262 asked of the realm, against Node: normalize of any text, `eval` as a
// proxy's target, Symbol.prototype[@@toPrimitive] as a value, and a proxy among the prototypes of a primitive.
import { describe, it } from "vitest";
import { abortsAtRunTime, agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 180_000;
const agrees = (body: string, withWrong = true) => agreesWithNode(body, withWrong, runnerOptions(), freshRealmOut);

/** A hash of the code units of what the four forms make of a text. */
const HASHED = `var forms = ["NFC", "NFD", "NFKC", "NFKD"], out = "";
function mix(h, s) { for (var i = 0; i < s.length; i++) h = (Math.imul(h, 31) + s.charCodeAt(i)) | 0; return (h + s.length) | 0; }
function hash(h, s) { for (var j = 0; j < 4; j++) h = mix(h, s.normalize(forms[j])); return h; }
`;

describe("#9723 normalize agrees with Node", { timeout: SLOW }, () => {
  it("on each code point of the planes that hold characters", () =>
    agrees(
      `${HASHED}for (var p = 0; p < 0x32000; p += 0x1000) {
  var h = 7; for (var cp = p; cp < p + 0x1000; cp++) h = hash(h, String.fromCodePoint(cp)); out += h + ",";
}`,
      false,
    ));

  it("on texts of marks, Hangul, surrogates and compositions of several steps", () =>
    agrees(
      `${HASHED}var seed = 12345;
function rnd(n) { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return (seed >> 8) % n; }
var ranges = [[0x41, 58], [0xc0, 0x190], [0x300, 0x70], [0x300, 0x70], [0x591, 0x40], [0x900, 0x500], [0x1100, 0xff],
  [0x1e00, 0x200], [0xac00, 300], [0x3099, 2], [0x3040, 0xc0], [0x1d150, 0x80], [0x11099, 0x20], [0x105c0, 0x30],
  [0xd800, 0x20], [0xdc00, 0x20], [0x2f800, 0x20], [0xfb00, 0x100], [0x16120, 16], [0x11900, 0x50]];
for (var k = 0; k < 20; k++) {
  var h = 3;
  for (var t = 0; t < 150; t++) {
    var s = "";
    for (var c = rnd(9) + 1; c > 0; c--) { var r = ranges[rnd(ranges.length)]; s += String.fromCodePoint(r[0] + rnd(r[1])); }
    h = hash(h, s);
  }
  out += h + ",";
}`,
      false,
    ));

  it("on long texts, one that grows eighteenfold, ropes, slices and a built-in's own call", () =>
    agrees(
      `${HASHED}function n(s, f) { return s.normalize(f); }
var rope = "e"; for (var i = 0; i < 300; i++) rope += i % 3 ? "\\u0301" : "\\u0323a";
var wide = "\\ufdfa".repeat(200), marks = "a" + "\\u0315\\u0300\\u05ae".repeat(100);
out = [hash(1, rope), hash(1, wide), n(wide, "NFKD").length, hash(1, marks), hash(1, ("x\\u212by" + rope).slice(1, 9)),
  "".normalize.call({ toString: function () { return "\\u1e9b\\u0323"; } }, "NFKC") === "\\u1e69", n("\\u00e9") === "\\u00e9",
  n("\\u0344", undefined) === "\\u0308\\u0301", ["\\u212b", "\\u2126"].map(function (s) { return s.normalize(); }).join()].join("|");`,
    ));
});

it.each([
  [
    "eval as the target of a proxy, and through values",
    `function name(f) { try { return String(f()); } catch (e) { return e.name; } }
var p = new Proxy(eval, {}), o = {}, call = function (f, x) { return f(x); };
var out = [p(), p(5), p(o) === o, p(null), call(eval, o) === o, eval.call(null, 3), eval.apply(null, [true]), eval.name, eval.length,
  name(function () { return new p(); }), name(function () { return Reflect.construct(function () {}, [], p); })].join();`,
  ],
  [
    "Symbol.prototype[Symbol.toPrimitive] as a value",
    `function name(f) { try { return String(f()); } catch (e) { return e.name; } }
var d = Object.getOwnPropertyDescriptor(Symbol.prototype, Symbol.toPrimitive), s = Symbol("a");
var f = Symbol.prototype[Symbol.toPrimitive];
var out = [typeof d.value, d.writable, d.enumerable, d.configurable, d.value.name, d.value.length, f === d.value,
  f.call(s) === s, f.call(Object(s), "number") === s, name(function () { return f.call(1); }),
  name(function () { "use strict"; Symbol.prototype[Symbol.toPrimitive] = 1; }), s[Symbol.toPrimitive]("x") === s,
  delete Symbol.prototype[Symbol.toPrimitive], Symbol.toPrimitive in Symbol.prototype,
  name(function () { return +Object(s); }), \`\${Object(s)}\`].join();`,
  ],
  [
    "a Symbol object's conversion by what its prototype's method was redefined to",
    `function name(f) { try { return String(f()); } catch (e) { return e.name; } }
function all() { var o = Object(Symbol("q")); return [name(function () { return o == "Symbol(q)"; }), name(function () { return +o; }), name(function () { return \`\${o}\`; }), name(function () { return ({ "Symbol(q)": 1 })[o]; })].join(); }
var out = [null, undefined, function (h) { return "h:" + h; }, 5].map(function (value) {
  Object.defineProperty(Symbol.prototype, Symbol.toPrimitive, { value: value }); return all();
}).join("|");`,
  ],
  [
    "writes to primitives whose prototype has a proxy above it",
    `"use strict"; var log = "";
function spy(n) { return new Proxy({}, { set: function (t, k, v, r) { log += n + ":" + String(k) + ":" + String(v) + ":" + typeof r + " "; return n !== "no"; } }); }
function put(o, k, v) { try { o[k] = v; } catch (e) { log += e.name + " "; } }
Object.setPrototypeOf(Number.prototype, spy("n")); put(5, "a", 1); put(5, "toFixed", 1); (6).b = 2;
Object.setPrototypeOf(String.prototype, Object.create(spy("s"))); put("abc", "a", 1); put("abc", "length", 1); put("abc", "0", 1); put("abc", 7, 1); "x".q = 3; put("a", Symbol.iterator, 1);
Object.setPrototypeOf(Boolean.prototype, spy("no")); put(true, "a", 1);
Object.setPrototypeOf(Symbol.prototype, new Proxy({}, {})); put(Symbol(), "a", 1);
var out = [log, (5).toFixed(1), "abc".toUpperCase(), String(true)].join("|");`,
  ],
  [
    "writes by Symbol keys, constant and not, to such primitives",
    `var log = "", y = Symbol("q");
function w(o, k) { o[k] = 1; }
function spy() { return new Proxy({}, { set: function (t, k, v, r) { log += String(k) + typeof r + " "; return true; } }); }
Object.setPrototypeOf(String.prototype, spy()); Object.setPrototypeOf(Symbol.prototype, spy());
Object.setPrototypeOf(Number.prototype, Object.create(spy()));
"a"[Symbol.match] = 4; y[y] = 4; (5)[Symbol.iterator] = 1; w(5, y); w("a", Symbol.iterator); w("a", y); w(5, Symbol.toPrimitive); w(y, Symbol.toPrimitive);
var out = log + [..."ab"].length;`,
  ],
  [
    "a setter behind such a proxy, in a function",
    `function run() {
  var log = "", target = {}, text = "t";
  Object.defineProperty(target, "x", { set: function (v) { "use strict"; log += typeof this + v + " "; } });
  Object.setPrototypeOf(String.prototype, new Proxy(target, {}));
  text.x = 9; text.y = 1; text["x"] = 2;
  return log;
}
var out = run();`,
  ],
  [
    "a prototype whose prototypes lead back through a proxy",
    `function name(f) { try { return String(f()); } catch (e) { return e.name; } }
function run(link) {
  var root = { r: 1 }, leaf = Object.create(new Proxy(Object.create(root), {}));
  link(root, leaf); Object.defineProperty(leaf, "own", { value: 2, enumerable: true });
  return [Object.getPrototypeOf(root) === leaf, root.r, root.own, leaf.r, Object.keys(leaf)].join();
}
var a = {}, b = Object.create(new Proxy({ z: 1 }, {})), c = Object.create(b);
var out = [run(function (o, p) { o.__proto__ = p; }), run(Object.setPrototypeOf), run(Reflect.setPrototypeOf),
  name(function () { Object.setPrototypeOf(a, c); return a.z; })].join("|");`,
  ],
  [
    "a function among the prototypes that a proxy or an object links",
    `function name(f) { try { return String(f() !== undefined); } catch (e) { return e.name; } }
function F() {} function G() {} G.x = 5; var o = {}, q = {}, p = new Proxy({}, {}), literal = { __proto__: Object.create(G) };
Object.setPrototypeOf(F, o); Object.setPrototypeOf(q, Object.create(G));
var out = [name(function () { return Object.setPrototypeOf(o, Object.create(F)); }), name(function () { return Object.setPrototypeOf(o, { __proto__: F }); }),
  q.x, literal.x, typeof q.call].join();`,
  ],
  [
    "a method named eval beside parseInt, in strict code",
    `"use strict";
    var own = { parseInt: function () {}, eval: function () { return "own eval"; } };
    try { throw own; } catch (e) { var out = e.eval(); }`,
  ],
])("agrees with Node: %s", (_name, body) => agrees(body), SLOW);

// The primitive's own prototype is an object with an internal slot, which the sites that read one cannot see behind a proxy.
const LINKED = "var out = 0; Object.setPrototypeOf(Number.prototype, new Proxy({ z: 4 }, {}));";
it.each([
  ["a read through the proxy", `${LINKED} (5).z;`],
  ["a read of a well-known Symbol key", `${LINKED} try { (5)[Symbol.iterator]; } catch (e) {}`],
  ["a read of a Symbol key", `var y = Symbol("q"); ${LINKED} try { (5)[y]; } catch (e) {}`],
  ["the prototype's own value", `${LINKED} Number.prototype.valueOf();`],
  ["a wrapper object", `var held = new Number(5); ${LINKED} held + 1;`],
])(
  "stops, never with a wrong answer: %s",
  (_name, body) => abortsAtRunTime(body, runnerOptions(), undefined, freshRealmOut),
  SLOW,
);

it(
  "stops by name: a text that only the run knows, through eval as a value",
  () =>
    abortsAtRunTime(
      `var f = eval; [f][0](String(Date.now()));`,
      runnerOptions(),
      "eval of a text through a value",
      () => undefined,
    ),
  SLOW,
);
