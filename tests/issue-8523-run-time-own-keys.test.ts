// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8523 — an own-property query or definition whose key is known only at run time, on an object the realm may hold
// incompletely: Object.prototype, Function.prototype, a String object. The realm answers for the key at run time, so
// only a property it left out ends at the run-time abort. A call of `Object.getOwnPropertyDescriptor` through a value is
// such a query even with a constant key: the realm's built-in caller sees the argument, not the site.
// The same holds for a prototype the source reads off a value: `Object.getPrototypeOf({})` is Object.prototype.
import { describe, expect, it } from "vitest";
import { abortsAtRunTime, agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 300_000;
const ROOT_OWN = "an own-property operation on Object.prototype with a key the realm's root may lack";
const FUNCTION_PROTOTYPE_OWN = "an own-property operation on Function.prototype with a key the realm's may lack";
const STRING_OBJECT_OWN = "an own-property operation on a String object with a key that may be an index";
/** `get` and `define` called through a value, and `key`, which no constant names. */
const PRELUDE = `var get = [Object.getOwnPropertyDescriptor, Object.keys][0], define = [Object.defineProperty, Object.keys][0];
function key(a, b) { return a + b; }
`;

/** Ways to obtain Object.prototype without naming it. */
const ROOTS = [
  "Object.getPrototypeOf({ a: 1 })",
  "Reflect.getPrototypeOf({ a: 1 })",
  "Object.getPrototypeOf(Object.getPrototypeOf([]))",
  "Object.getPrototypeOf(function F() {}.prototype)",
  "Object.getPrototypeOf((function () { return arguments; })())",
  "Object.getPrototypeOf(class {}.prototype)",
  "Object.getPrototypeOf(new Proxy({ a: 1 }, {}))",
];

describe("#8523 a prototype read off a value", () => {
  it.each(ROOTS)(
    "%s has Object.prototype's own keys",
    (root) =>
      agreesWithNode(
        `var p = ${root};
var out = [p.hasOwnProperty("toString"), Object.hasOwn(p, "valueOf"), typeof Object.getOwnPropertyDescriptor(p, "toString"),
  Object.prototype.hasOwnProperty.call(p, "constructor"), p.propertyIsEnumerable("toString"), "toString" in p, typeof p.toString,
  p.hasOwnProperty("absent")].join();`,
        true,
        runnerOptions(),
        freshRealmOut,
      ),
    SLOW,
  );

  it.each([
    ["Object.prototype, read alone", 'var out = String(Object.getPrototypeOf({ a: 1 }).hasOwnProperty("toString"));'],
    [
      "Function.prototype",
      `var p = Object.getPrototypeOf(function () {});
var out = [p.hasOwnProperty("constructor"), p.hasOwnProperty("apply"), p.hasOwnProperty("length"), p.hasOwnProperty("absent")].join();`,
    ],
    [
      "Array.prototype and an error prototype",
      `var a = Object.getPrototypeOf([1]), e = Object.getPrototypeOf(new TypeError("x"));
var out = [a.hasOwnProperty("push"), "push" in a, a.hasOwnProperty("toString"), e.hasOwnProperty("name"), "message" in e].join();`,
    ],
    [
      "Object.prototype through an alias of Object",
      'var O = Object; var out = String(O.getPrototypeOf({ a: 1 }).hasOwnProperty("toString"));',
    ],
    [
      "a property written to Object.prototype, read off a string",
      'Object.getPrototypeOf({ a: 1 }).added = 7; var s = "q"; var out = String(s.added);',
    ],
  ])("%s", (_name, body) => agreesWithNode(body, true, runnerOptions(), freshRealmOut), SLOW);
});

describe("#8523 a key known only at run time", () => {
  it.each([
    [
      "a member of Object.prototype the source does not spell, and one no object has",
      `var out = [typeof get(Object.prototype, key("hasOwn", "Property")), typeof get(Object.prototype, key("con", "structor")),
  typeof get(Object.prototype, key("fo", "o")), String(Object.hasOwn(Object.prototype, key("is", "PrototypeOf")))].join();`,
    ],
    [
      "Object.prototype's `__proto__` and an Annex B method, which its realm stores (#8547)",
      `var d = get(Object.prototype, key("__pro", "to__"));
var out = [typeof d.get, d.get.name, typeof d.set, d.set.length, d.enumerable, d.configurable, "value" in d,
  String(Object.hasOwn(Object.prototype, key("__define", "Getter__")))].join();`,
    ],
    [
      "a key no function has, Function.prototype's constructor and its accessors",
      `var out = [typeof get(Function.prototype, key("fo", "o")), typeof get(Function.prototype, key("con", "structor")),
  typeof get(Function.prototype, key("cal", "ler")), String(Object.hasOwn(Function.prototype, key("fo", "o")))].join();`,
    ],
    [
      "a constant key through the value",
      `var o = { x: 1 }, s = new String("abc");
var out = [get(o, "x").value, typeof get(o, "y"), typeof get(s, "foo"), typeof get(Object.prototype, "toString"),
  typeof get(Function.prototype, "call")].join();`,
    ],
    [
      "a definition whose key is an object, converted once",
      `var calls = 0, name = { toString: function () { calls++; return "added"; } };
define(Object.prototype, name, { value: 5, configurable: true });
var out = String(({}).added) + calls;`,
    ],
    [
      "an accessor defined on Object.prototype under the key of a loop, read through an object and deleted",
      `const props = ["roundingIncrement", "roundingMode"];
var out = "";
for (const prop of props)
  Object.defineProperty(Object.prototype, prop, { get() { out += "read " + prop + ";"; return 1; }, configurable: true });
var read = { a: 1 }.roundingMode;
for (const prop of props) delete Object.prototype[prop];
out += read + typeof {}.roundingMode;`,
    ],
    [
      "a definition on a String object under a key that is no index of it",
      `var s = new String("abc");
define(s, "foo", { value: 5 }); define(s, Symbol.iterator, { value: 6 }); define(s, "9", { value: 7 });
Object.defineProperty(s, "8", { value: 8 });
var out = String(s.foo) + s[Symbol.iterator] + s["9"] + s["8"];`,
    ],
    [
      "V8's error keys, which no prototype owns",
      `var has = [Object.hasOwn, Object.keys][0], e = new Error("x");
var out = [has(Object.prototype, "stack"), has(Object.prototype, "captureStackTrace"), has(Object.prototype, "stackTraceLimit"),
  typeof get(Object.prototype, "stack"), typeof get(Function.prototype, "stack"),
  Object.prototype.hasOwnProperty(key("sta", "ck")), e.message].join();`,
    ],
    [
      "a definition of `stack` on Function.prototype, where `catch` binds the only error",
      `var out = ""; try { null.x; } catch (e) { out = e.name; }
define(Function.prototype, "stack", { value: 5, configurable: true });
out += String(Object.hasOwn(Function.prototype, "stack")) + get(Function.prototype, "stack").value;`,
    ],
  ])("%s", (_name, body) => agreesWithNode(PRELUDE + body, true, runnerOptions(), freshRealmOut), SLOW);

  it.each([
    [
      "a Function.prototype method the source does not spell",
      'var out = typeof get(Function.prototype, key("ca", "ll"));',
      FUNCTION_PROTOTYPE_OWN,
    ],
    [
      "the list of every key of a prototype read off a value",
      "var out = String(Object.getOwnPropertyNames(Object.getPrototypeOf({ a: 1 })).length);",
      ROOT_OWN,
    ],
    [
      "an index of a String object",
      'var out = ""; try { define(new String("abc"), "1", { value: "q" }); } catch (e) { out = e.name; }',
      STRING_OBJECT_OWN,
    ],
  ])(
    "ends at the run-time abort for %s",
    async (_name, body, reason) => {
      expect(await abortsAtRunTime(PRELUDE + body, runnerOptions(), reason, freshRealmOut)).toBeDefined();
    },
    SLOW,
  );
});
