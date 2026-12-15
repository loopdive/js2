// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7354 P1 — `isPrototypeOf`, and the three Object.prototype methods as values, through the strict Prepared entry with
// the test262 runner's options. A method read is a built-in function object of the realm (its `typeof`, `length`,
// `name`, identity); (#7557) a call that does not read it as `o.m(…)` reaches the dispatcher, whose built-in arm calls
// the realm's built-in caller (the same algorithm, by identity). A value that is not callable keeps the dispatcher's
// catchable TypeError.
import { afterEach, describe, it, vi } from "vitest";
import { abortsAtRunTime, agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { CATCHES } from "./helpers/object-static-probes.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 240_000;
const PRELUDE = `var fv = function(){ return 1; }; fv(); ${CATCHES} `;
const agrees = (body: string) => agreesWithNode(PRELUDE + body, true, runnerOptions());

describe("#7354 P1 — isPrototypeOf", () => {
  it.each([
    [
      "a two-level Object.create chain; a value that is no object is never an instance",
      "var a = {}; var b = Object.create(a); var c = Object.create(b);" +
        " var out = String(a.isPrototypeOf(c)) + String(b.isPrototypeOf(c)) + String(c.isPrototypeOf(a))" +
        " + String(c.isPrototypeOf(c)) + String(a.isPrototypeOf(1)) + String(a.isPrototypeOf()) + String(a.isPrototypeOf(fv));",
    ],
    [
      "a constructor's prototype and its instances",
      "function C(){} var other = {}; function check(p, c){ return String(p.isPrototypeOf(c)) + String(other.isPrototypeOf(c)); }" +
        " var out = check(C.prototype, new C());",
    ],
    [
      "(#7354 G1) a caught error is an ordinary object: its own message, and Error.prototype on its chain",
      "function nul(){ return null; } var out; try { nul().x; } catch (e) {" +
        " out = String(e.hasOwnProperty('message')) + String(e.propertyIsEnumerable('message'))" +
        " + String(TypeError.prototype.isPrototypeOf(e)) + String(e.isPrototypeOf(e)); }",
    ],
    [
      "a primitive or function receiver is no object's prototype",
      "function id(v){ return v; } var o = {}; var out = String(id(1).isPrototypeOf(o)) + String(id('s').isPrototypeOf(o))" +
        " + String(fv.isPrototypeOf(o));",
    ],
  ])("%s", (_label, body) => agrees(body), SLOW);
});

describe("#7354 P1 — the methods as values", () => {
  it.each([
    [
      "typeof, length, name and identity",
      "var a = {}; var b = {x: 1}; var h = a.hasOwnProperty;" +
        " var out = typeof h + String(h.length) + h.name + String(a.hasOwnProperty === b.hasOwnProperty)" +
        " + String(a.hasOwnProperty === a.propertyIsEnumerable) + String(h.prototype) + String(a.isPrototypeOf.length)" +
        " + a.propertyIsEnumerable.name;",
    ],
    [
      "a method's own properties: length and name, read only, no prototype; a written one",
      "var h = ({}).hasOwnProperty; h.x = 3; h.length = 9;" +
        " var out = String(h.hasOwnProperty('length')) + String(h.hasOwnProperty('prototype'))" +
        " + String(h.propertyIsEnumerable('name')) + String(h.x) + String(h.length);",
    ],
    [
      "read off a primitive: Object.prototype's own",
      "function id(v){ return v; } var one = id(1), s = id('abc');" +
        " var out = typeof one.hasOwnProperty + typeof s.isPrototypeOf + String(one.hasOwnProperty === ({}).hasOwnProperty);",
    ],
    [
      "calling a value that is not callable stays the catchable TypeError",
      "var o = {n: 1}; var x = 2; function call(f){ return f(); }" +
        " var out = t(function(){ o.n(); }) + t(function(){ o.missing(); }) + t(function(){ call(x); }) + String(o.hasOwnProperty('n'));",
    ],
  ])("%s", (_label, body) => agrees(body), SLOW);
});

// (#7557) A call through any other value is the realm's built-in caller's: a detached call's receiver is not the
// [[Get]]'s, and JS throws (ToObject of `undefined`), where the algorithm on the [[Get]]'s receiver would have answered
// `false`; IsConstructor throws for `new` of a method.
describe("#7354 P1 — a call through another value agrees with node", () => {
  it.each([
    [
      "a method called through another value (its this is undefined)",
      "var h = ({}).hasOwnProperty; var out = t(function(){ h('x'); });",
    ],
    ["a method as a constructor", "var h = ({}).propertyIsEnumerable; var out = t(function(){ new h(); });"],
    ...[
      ["isPrototypeOf", "c"],
      ["hasOwnProperty", "'a'"],
      ["propertyIsEnumerable", "'a'"],
    ].flatMap(([method, argument]): [string, string][] => [
      [
        `a detached ${method} read into a local`,
        `function f(p, c){ var m = p.${method}; try { return String(m(${argument})); } catch (e) { return 'T'; } }` +
          ` var p = {a: 1}; var out = f(p, Object.create(p));`,
      ],
      [
        `a detached ${method} through a comma`,
        `function f(p, c){ try { return String((0, p.${method})(${argument})); } catch (e) { return 'T'; } }` +
          ` var p = {a: 1}; var out = f(p, Object.create(p));`,
      ],
    ]),
  ])("%s", (_label, body) => agrees(body), SLOW);
});

it(
  "distinguishes a primitive string's own length and enumerable indices",
  () =>
    agrees(`function id(v) { return v; }
var s = id("abc");
var out = String(s.hasOwnProperty("length")) + "|" + s.propertyIsEnumerable("length") + "|" +
  s.hasOwnProperty("0") + "|" + s.propertyIsEnumerable("0") + "|" + s.hasOwnProperty("3");`),
  SLOW,
);

it(
  "Object.prototype's other keys stay C2-D1's own-or-abort",
  () => abortsAtRunTime(PRELUDE + "var o = {}; String(o.toString);", runnerOptions()),
  SLOW,
);

describe("#7354 P1 — a program that creates no function value", () => {
  it(
    "(#7557) reads a method as a value: the realm's built-in caller admits the function kind",
    () =>
      agreesWithNode(
        "var o = {a: 1}; var h = o.hasOwnProperty; var out = typeof h + String(h === Object.prototype.hasOwnProperty);",
        true,
        runnerOptions(),
      ),
    SLOW,
  );
});
