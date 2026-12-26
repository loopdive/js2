// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7580 — `Object` statics as values on the Prepared path: `defineProperty`, `getOwnPropertyDescriptor`, `create`,
// `defineProperties` and `getOwnPropertyNames` read as values (identity, `typeof`, `name`, `length`), stored and
// passed, and called through the value whatever the receiver. Fixed rows protect calls that bypass lookup.
// A program that exposes Object and loads its statics as properties can replace them and call the replacements.
//
// Each program computes `out` and is checked against node in a fresh realm, with a wrong answer that must throw
// (tests/helpers/prepared-node-agreement.ts). Every program calls a function expression, as the test262 harness does.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  abortsAtRunTime,
  agreesWithNode,
  freshRealmOut,
  runPrepared,
  runnerOptions,
} from "./helpers/prepared-node-agreement.js";

const SLOW = 300_000;
const CALLS = "\nvar k = function(){ return 1; }; k();";
const ID = "var id = function (v) { return v; };\n";

/** `body` as a function's statements whose result is `out`. */
const inFunction = (body: string) => `function run() {\n${body}\nreturn out;\n}\nvar out = run();`;
const agrees = (body: string) => agreesWithNode(body + CALLS, true, runnerOptions(), freshRealmOut);
const aborts = (body: string) =>
  abortsAtRunTime(body + CALLS, runnerOptions(), undefined, (source) => freshRealmOut(source));
const PRELUDE = ["assert.js", "sta.js"].map((name) => readFileSync(`test262/harness/${name}`, "utf8")).join("\n");

const VALUES: readonly (readonly [string, string])[] = [
  [
    "a static as a value: typeof, identity, name, length",
    `var d = Object.defineProperty;
var out = typeof d + String(d === Object.defineProperty) + String(d === Object.getOwnPropertyDescriptor) + d.name
  + d.length;`,
  ],
  [
    "propertyHelper.js's three statics are held",
    `var a = Object.defineProperty, b = Object.getOwnPropertyDescriptor, c = Object.getOwnPropertyNames;
var out = typeof a + typeof b + typeof c + c.name + c.length + b.length + String(a !== b);`,
  ],
  [
    "defineProperty and getOwnPropertyDescriptor called through the value",
    `var d = Object.defineProperty, g = Object.getOwnPropertyDescriptor, o = {};
d(o, "x", { value: 1 });
var e = g(o, "x");
var out = String(o.x) + String(e.writable) + String(e.enumerable) + String(e.value);`,
  ],
  [
    "create and defineProperties called through the value",
    `var c = Object.create, dp = Object.defineProperties, p = { q: 2 };
var o = c(p);
dp(o, { y: { value: 3, enumerable: true } });
var out = String(o.q) + String(o.y);`,
  ],
  [
    "a static stored in an object and called as its method of the same name ignores this",
    'var h = { defineProperty: Object.defineProperty }, o = {};\nh.defineProperty(o, "z", { value: 7 });\nvar out = String(o.z);',
  ],
  [
    "a static passed as an argument and called in a closure",
    `var mk = function (d) { return function (o) { d(o, "w", { value: 9 }); return o.w; }; };
var out = String(mk(Object.defineProperty)({}));`,
  ],
  [
    "a call through the value with an argument missing",
    "var g = Object.getOwnPropertyDescriptor, o = { undefined: 4 };\nvar out = String(g(o).value);",
  ],
  [
    "a call through the value throws the static's TypeError",
    `var d = Object.defineProperty, out = "";
try { d(1, "x", {}); out = "no"; } catch (e) { out = e instanceof TypeError ? "TE" : "other"; }`,
  ],
  [
    "the root as the argument of a held static, read off a primitive",
    ID +
      `var d = Object.defineProperty;
d(Object.prototype, "g", { value: "V", writable: true, configurable: true });
var out = String(id(1).g) + String(id("s").g);`,
  ],
  [
    "a static's own descriptor on Object",
    `var e = Object.getOwnPropertyDescriptor(Object, "defineProperty");
var out = String(e.writable) + String(e.enumerable) + String(e.configurable) + String(e.value === Object.defineProperty);`,
  ],
  [
    "a static's write in a never-called function leaves the folded call right",
    'var never = function (x) { x.defineProperty = 0; }, o = {};\nObject.defineProperty(o, "a", { value: 2 });\nvar out = String(o.a);',
  ],
  [
    "Object.create(p, map) through an alias writes no static",
    `var O = Object, q = O.create(O.prototype, { create: { value: function () { return "f"; } } });
var out = typeof Object.create(null) + typeof q.create + String(O.create === Object.create);`,
  ],
  [
    "a static's write through an alias in a never-called function leaves the folded call right",
    "var O = Object, never = function () { O.create = 0; };\nvar out = typeof Object.create(null) + typeof O;",
  ],
  [
    "Array.isArray replaced through a descriptor's value is the program's (its call reads the member)",
    `var g = function (k) { return Object.getOwnPropertyDescriptor(Array.prototype, k); };
var e = g("construc" + "tor");
Object.defineProperties(e.value, { isArray: { value: function () { return "f"; } } });
var out = String(Array.isArray(Array(1, 2)));`,
  ],
  [
    "getOwnPropertyNames called through the value answers",
    "var n = Object.getOwnPropertyNames;\nvar out = String(n({ a: 1 }).length);",
  ],
  [
    "a shadowing parameter named Object is the user's binding",
    "var run = function (Object) { return Object.defineProperty; };\nvar out = String(run({ defineProperty: 5 }));",
  ],
  [
    "getOwnPropertyNames called through the value",
    "var n = Object.getOwnPropertyNames;\nvar out = String(n({ a: 1 }).length);",
  ],
];

describe("#7580 — Object statics as values agree with node", () => {
  it.each(VALUES)("%s (at module level)", async (_label, body) => agrees(body), SLOW);
  it.each([VALUES[0]!, VALUES[2]!])("%s (inside a function)", async (_label, body) => agrees(inFunction(body)), SLOW);
  it(
    "behind the prelude",
    async () => {
      const body = `var __defineProperty = Object.defineProperty;
var __getOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
var __getOwnPropertyNames = Object.getOwnPropertyNames;
var o = {};
__defineProperty(o, "a", { value: 1, configurable: true });
assert.sameValue(__getOwnPropertyDescriptor(o, "a").configurable, true);
function readDescriptor(object) { return __getOwnPropertyDescriptor(object, "a"); }
assert.sameValue(readDescriptor(o).value, 1);
assert.sameValue(typeof __getOwnPropertyNames, "function");
var out = "ok";`;
      await agreesWithNode(`${PRELUDE}\n${body}`, true, runnerOptions(), freshRealmOut);
    },
    SLOW,
  );
});

describe("Prepared Object integrity", () => {
  it(
    "prevents new properties while retaining existing writes and inherited setters",
    () =>
      agrees(`var received = 0;
var proto = {};
Object.defineProperty(proto, "inherited", { set: function (v) { received = v; } });
var object = Object.create(proto), array = [1];
object.kept = 1;
var prevent = Object.preventExtensions, same = prevent(object) === object;
prevent(array);
object.kept = 3;
object.inherited = 4;
object.extra = 5;
array[0] = 6;
array[1] = 7;
array.length = 3;
function strictWrite(v) { "use strict"; v.extra = 8; }
var writeThrows = false, defineThrows = false;
try { strictWrite(object); } catch (e) { writeThrows = e instanceof TypeError; }
try { Object.defineProperty(array, "1", { value: 9 }); } catch (e) { defineThrows = e instanceof TypeError; }
var out = String(same) + String(Object.isExtensible(object)) + String(Object.isExtensible(array))
  + String(object.kept) + String(received) + String(object.extra) + String(array[0]) + String(array[1]) + String(array.length)
  + String(writeThrows) + String(defineThrows);`),
    SLOW,
  );
  it(
    "freezes own data and accessors without invoking getters or changing values",
    () =>
      agrees(`var visits = "", object = {};
Object.defineProperty(object, "hidden", { value: 3, writable: true, configurable: true });
Object.defineProperty(object, "accessor", {
  get: function () { visits += "g"; return 9; },
  set: function (value) { visits += value; },
  configurable: true
});
var freeze = Object.freeze, same = freeze(object) === object;
var visitsAfterFreeze = visits;
var data = Object.getOwnPropertyDescriptor(object, "hidden");
var accessor = Object.getOwnPropertyDescriptor(object, "accessor");
object.hidden = 4;
object.accessor = "s";
var out = String(same) + String(Object.isFrozen(object)) + String(data.writable) + String(data.configurable)
  + String(data.enumerable) + String(accessor.configurable) + String(typeof accessor.get)
  + visitsAfterFreeze + String(object.hidden) + String(object.accessor) + visits + String(delete object.hidden);`),
    SLOW,
  );
  it(
    "shares integrity behavior while preserving sealed writes, array holes and frozen length",
    () =>
      agrees(`var seal = Object.seal, sealed = Object.isSealed, array = [1, , 3];
var same = seal(array) === array, initiallyFrozen = Object.isFrozen(array);
array[0] = 2;
array[1] = 4;
Object.freeze(array);
array[0] = 5;
array.length = 1;
function strictLength(a) { "use strict"; a.length = 0; }
var strictThrew = false;
try { strictLength(array); } catch (e) { strictThrew = e instanceof TypeError; }
var length = Object.getOwnPropertyDescriptor(array, "length");
var out = String(same) + String(sealed(array)) + String(initiallyFrozen) + String(Object.isFrozen(array))
  + String(array[0]) + String(array[1]) + String(array[2]) + String(array.length)
  + String(length.writable) + String(length.configurable) + String(strictThrew);`),
    SLOW,
  );
  it(
    "applies the primitive rules to direct and extracted statics",
    () =>
      agrees(`var freeze = Object.freeze, extensible = Object.isExtensible;
var out = String(freeze(7)) + String(Object.seal(null)) + String(Object.preventExtensions(false))
  + String(extensible(3)) + String(extensible()) + String(Object.isFrozen(3)) + String(Object.isSealed());`),
    SLOW,
  );
  it(
    "counts the writable length of a non-extensible empty array",
    async () => {
      // TestIntegrityLevel checks the length descriptor. Node 22 reports true here despite writable length.
      const body = `var array = [];
Object.preventExtensions(array);
if (!Object.getOwnPropertyDescriptor(array, "length").writable || Object.isFrozen(array)) throw 1;
Object.freeze(array);
if (!Object.isFrozen(array)) throw 2;`;
      expect(await runPrepared(body + CALLS, runnerOptions())).toBe("returned");
    },
    SLOW,
  );
  it(
    "(#9249) freezes a partially materialized realm intrinsic",
    () => agrees("Object.freeze(Array.prototype); var out = String(Object.isExtensible(Array.prototype));"),
    SLOW,
  );
  it(
    "freezes the constructor Object",
    () =>
      agrees(`Object.freeze(Object);
var out = String(Object.isFrozen(Object)) + String(Object.isExtensible(Object)) + typeof Object.keys;`),
    SLOW,
  );
  it(
    "freezes function objects and primitive wrappers",
    () =>
      agrees(`function f() {}
f.own = 1;
var s = new String("ab"), n = new Number(2), b = new Boolean(false);
Object.freeze(f);
Object.freeze(s);
Object.seal(n);
Object.preventExtensions(b);
f.own = 2;
f.extra = 3;
n.extra = 4;
b.extra = 5;
var out = String(Object.isFrozen(f)) + String(f.own) + String(f.extra) + String(Object.isFrozen(s))
  + String(Object.isSealed(n)) + String(Object.isFrozen(n)) + String(n.extra) + String(Object.isExtensible(b))
  + String(b.extra) + String(s.length);`),
    SLOW,
  );
  it(
    "prevents extensions of Object.prototype, then writes to it",
    () =>
      agrees(`Object.preventExtensions(Object.prototype);
Object.prototype.added = 1;
var o = {};
o.own = 2;
var out = String(Object.isExtensible(Object.prototype)) + String(o.added) + String(o.own);`),
    SLOW,
  );
  it(
    "freezes an arguments object",
    () =>
      agrees(`var f = function () {
  Object.freeze(arguments);
  arguments[0] = 9;
  return String(arguments[0]) + String(Object.isFrozen(arguments)) + String(arguments.length);
};
var out = f(1, 2);`),
    SLOW,
  );
  it(
    "throws a TypeError for sort of a frozen array and leaves it as it was",
    () =>
      agrees(`var a = Object.freeze([2, 1]);
var out = "";
try { a.sort(); } catch (e) { out = String(e instanceof TypeError) + a[0] + a[1]; }`),
    SLOW,
  );
});

// The root's `constructor` read under a key the source does not spell: `Object`, by no alias and no reflective name.
const UNSPELLED = `function g(k) { return Object.getOwnPropertyDescriptor(Object.prototype, k); }
var e = g("construc" + "tor");
`;
const F = 'function () { return "f"; }';

describe("#7580 — a replaced static is never answered by the fold", () => {
  it.each([
    [
      "defined through a held static on an alias, then called",
      `var d = Object.defineProperty, O = Object;\nd(O, "create", { value: ${F} });\nvar out = typeof Object.create(null);`,
    ],
    [
      "written through an alias, then called",
      'var O = Object; O.defineProperty = function () { return "f"; };\nvar out = String(Object.defineProperty({}, "a", {}));',
    ],
    [
      "written through a parameter of a called function, then called",
      `var w = function (x) { x.getOwnPropertyDescriptor = function () { return 5; }; };
w(Object);
var out = String(Object.getOwnPropertyDescriptor({ a: 1 }, "a"));`,
    ],
    [
      "written through an alias, then read and called",
      "var O = Object, f = function () { return 1; }; O.create = f;\nvar out = String(Object.create === f) + String(Object.create());",
    ],
    [
      "a static defined on Object by defineProperty",
      `Object.defineProperty(Object, "getOwnPropertyDescriptor", { value: function () { return "g"; } });
var out = String(Object.getOwnPropertyDescriptor({ a: 1 }, "a"));`,
    ],
  ])("uses the current value when %s", async (_label, body) => agrees(body), SLOW);

  it.each([
    [
      "defined by a defineProperties map on a descriptor's value, then called",
      `${UNSPELLED}Object.defineProperties(e.value, { create: { value: ${F} } });\nvar out = typeof Object.create(null);`,
    ],
    [
      "defined the same way after the calling function is made",
      `${UNSPELLED}var run = function () { return String(Object.getOwnPropertyDescriptor({ a: 1 }, "a")); };
Object.defineProperties(e.value, { getOwnPropertyDescriptor: { value: ${F} } });
var out = run();`,
    ],
    [
      "assigned on a descriptor's value, then called",
      `${UNSPELLED}var C = e.value; C.defineProperty = ${F};\nvar out = String(Object.defineProperty({}, "a", {}));`,
    ],
    [
      "defined on the root's constructor, then called",
      `var C = ({}).constructor;\nObject.defineProperty(C, "create", { get: function () { return ${F}; } });\nvar out = typeof Object.create(null);`,
    ],
    [
      "written through the root's constructor, then called",
      'var C = ({}).constructor; C.defineProperty = function () { return "c"; };\nvar out = String(Object.defineProperty({}, "a", {}));',
    ],
  ])("aborts %s", async (_label, body) => aborts(body), SLOW);

  it(
    "calls the replacement of a static written with a literal key on the global",
    () =>
      agrees(
        'Object["defineProperty"] = function () { return "f"; };\nvar out = String(Object.defineProperty({}, "a", {}));',
      ),
    SLOW,
  );

  // (#7574 r2) A static's ToString is Function.prototype's, its source text, never the root's tag. (#8631) The text has
  // the NativeFunction form, in which node writes the name.
  it(
    "answers the source text of a static held as a value, also concatenated",
    () =>
      agrees(`var c = Object.create, native = /^function \\w*\\(\\) \\{ \\[native code\\] \\}$/;
var out = String(native.test(String(c))) + String("" + c === String(c));`),
    SLOW,
  );

  it(
    "answers a computed key off Object",
    async () => agrees('var k = "define" + "Property";\nvar out = typeof Object[k];'),
    SLOW,
  );

  // (#8812) The catalog lists every own key of the constructor, and a written member of `Object` is an ordinary one.
  it(
    "answers a constant Object.hasOwn key a constructor lacks, and a static written with a literal key",
    async () => {
      await agrees('var out = String(Object.hasOwn(Boolean, "foo"));');
      await agrees(
        'Object["defineProperty"] = function () { return "f"; };\nvar out = String(Object.defineProperty({}, "a", {}));',
      );
    },
    SLOW,
  );
  it(
    "reads an unavailable algorithm as a function value",
    async () => {
      await agrees("var f = Object.values; var out = typeof f + f.name + f.length + String(f === Object.values);");
    },
    SLOW,
  );
});
