// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7671 — OrdinaryToPrimitive on the Prepared path where an object's chain holds no `toString` and the program does
// not hold the Object family. The realm's root holds no `toString` there, so the miss used to answer the constant
// "[object Object]": wrong for an object whose chain does not end at the root (node throws a TypeError) and for one
// that carries another tag (an error or a wrapper whose prototype lost its `toString`).
//
// A program that deletes a property answers the object's tag; one that calls `Object.create` cannot tell whether a
// chain ends at the root, so its miss is the run-time abort. Each agreement is checked against node in a fresh realm
// with a wrong answer that must throw (tests/helpers/prepared-node-agreement.ts).
import { describe, expect, it } from "vitest";
import { abortsAtRunTime, agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 300_000;
/** A called function expression, as the test262 harness has: the program then holds callable values. */
const CALLS = "\nvar k = function(){ return 1; }; k();";
const NULL_CHAIN = "var a = Object.create(null);\nvar o = Object.create(a);\n";

const agrees = (body: string) => agreesWithNode(body, true, runnerOptions(), freshRealmOut);
/** The Prepared program aborts where node answers, or (`throws`) where node throws a TypeError. */
const aborts = (body: string, throws = false) =>
  abortsAtRunTime(body, runnerOptions(), undefined, (source) => {
    if (!throws) return freshRealmOut(source);
    let name: unknown;
    try {
      freshRealmOut(source);
    } catch (error) {
      name = (error as Error).name;
    }
    expect(name).toBe("TypeError");
  });

/** Programs that delete a property: a miss answers Object.prototype.toString's tag of the object. */
const DELETES: readonly (readonly [string, string])[] = [
  [
    "the issue's program, without a function value",
    'delete Error.prototype.toString;\nvar out = String(new Error("x"));',
  ],
  [
    "an error whose prototype lost its toString, by every hint",
    `delete Error.prototype.toString;
var caught;
try { null.x; } catch (e) { caught = String(e); }
var out = String(new Error("x")) + "|" + ("" + new TypeError("y")) + "|" + String(+new RangeError("z")) + "|"
  + String(new Error("x") == "[object Error]") + "|" + caught;${CALLS}`,
  ],
  [
    "a wrapper whose prototype lost a conversion method",
    `delete Number.prototype.toString;
delete String.prototype.toString;
delete Boolean.prototype.valueOf;
var out = String(new Number(5)) + "|" + String(new String("s")) + "|" + String(new Boolean(true) + 1);${CALLS}`,
  ],
  [
    "an unrelated delete leaves a plain object's and an error's answers",
    `var p = { a: 1, toString: function () { return "own"; } };
delete p.a;
var first = String(p);
delete p.toString;
var caught;
try { null.x; } catch (e) { caught = String(e); }
var out = first + "|" + String(p) + "|" + String({}) + "|" + ({} + 1) + "|" + caught;`,
  ],
];

/** Programs that call `Object.create` and convert only objects whose chain answers. */
const CHAINS: readonly (readonly [string, string])[] = [
  [
    "a method found on a null-prototype chain of depth 2 and 3",
    `var a = Object.create(null);
a.toString = function () { return "A"; };
var b = Object.create(a);
var c = Object.create(b);
var v = Object.create(null);
v.toString = function () { return {}; };
v.valueOf = function () { return 7; };
var w = Object.create(v);
var out = String(b) + String(c) + ("" + c) + String(w) + String(w + 1) + String(w == 7);`,
  ],
  [
    "a method that is not callable is skipped, and the chain holding none throws",
    `var a = Object.create(null);
a.toString = 1;
a.valueOf = "v";
var o = Object.create(a);
var out = "none";
try { out = String(o); } catch (e) { out = String(e instanceof TypeError); }${CALLS}`,
  ],
  [
    "with the Object family held the chain is read to its end",
    `var O = Object;
${NULL_CHAIN}var p = Object.create({});
delete Error.prototype.toString;
var out = "none";
try { out = String(o); } catch (e) { out = String(e instanceof TypeError); }
out += "|" + String(p) + "|" + String(new Error("x"));${CALLS}`,
  ],
];

/** Programs whose miss may be on a chain without the root: `true` where node throws a TypeError. */
const ABORTS: readonly (readonly [string, string, boolean])[] = [
  ["the issue's program, without a function value", `${NULL_CHAIN}var out = String(o);`, true],
  ["depth 3, by concatenation", `${NULL_CHAIN}var q = Object.create(o);\nvar out = "" + q;${CALLS}`, true],
  ["ToNumber", `${NULL_CHAIN}var out = String(+o);${CALLS}`, true],
  ["loose equality", `${NULL_CHAIN}var out = String(o == "x");${CALLS}`, true],
  [
    "a caught conversion",
    `${NULL_CHAIN}var out = "none";\ntry { out = String(o); } catch (e) { out = "TypeError"; }${CALLS}`,
    false,
  ],
  ["a chain that ends at the root", `var o = Object.create({});\nvar out = String(o);${CALLS}`, false],
  [
    "valueOf alone on the chain, hint string",
    `var a = Object.create(null);\na.valueOf = function () { return 7; };\nvar o = Object.create(a);\nvar out = String(o);`,
    false,
  ],
];

describe("#7671 OrdinaryToPrimitive where the chain holds no toString", () => {
  for (const [name, body] of [...DELETES, ...CHAINS]) it(`agrees with node: ${name}`, () => agrees(body), SLOW);
  for (const [name, body, throws] of ABORTS) it(`aborts at run time: ${name}`, () => aborts(body, throws), SLOW);
});
