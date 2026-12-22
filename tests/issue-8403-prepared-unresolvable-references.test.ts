// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8403 — on the Prepared path a reference no scope binds resolves through the global environment (§9.1.1.4): a read
// throws the ReferenceError, a sloppy write (an assignment, a `for (p in o)` head) creates the property of the global
// object, `delete` is the global object's [[Delete]] (`true` while the property is absent), `typeof` is "undefined", and
// `new` of the global `undefined` throws the TypeError, as a call of it does in a program that creates a function value
// (elsewhere the call is refused by name). A host's global the realm does not hold (`document`, `name`) is such a name,
// read or written. Node's answers come from a fresh realm, which has no host's globals either.
import { it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 300_000;
const agrees = (source: string) => agreesWithNode(source, true, runnerOptions(), freshRealmOut);
const CAUGHT = `function caught(f) {
  try { f(); return "ok"; } catch (e) { return e instanceof ReferenceError ? "R" : e instanceof TypeError ? "T" : "?"; }
}`;

it(
  "calls and constructs the global undefined as the TypeError",
  () =>
    agrees(`${CAUGHT}
var threw = "";
try { undefined(); } catch (e) { threw = e instanceof TypeError ? "T" : "?"; }
var x = undefined;
var out = threw + caught(function () { new undefined; }) + caught(function () { new undefined(); }) +
  caught(function () { x(); }) + caught(function () { new x; });`),
  SLOW,
);

it(
  "constructs a name nothing binds as the ReferenceError, before its arguments",
  () =>
    agrees(`${CAUGHT}
var n = 0;
var out = caught(function () { new missingCtor; }) + caught(function () { new missingCtor(n = 1); }) + n;`),
  SLOW,
);

it(
  "deletes a name nothing binds as true",
  () =>
    agrees(`${CAUGHT}
var out = "" + (delete (missingName)) + (delete missingName) + caught(function () { return missingName; });`),
  SLOW,
);

it(
  "a sloppy for-in head creates the global property its keys are written to",
  () =>
    agrees(`${CAUGHT}
var count = 0;
for (createdByForIn in { a: 1, b: 2 }) count++;
var seen = createdByForIn + count + typeof neverWritten;
for (neverWritten in {}) count++;
var out = seen + caught(function () { return neverWritten; }) + (delete createdByForIn) + typeof createdByForIn;`),
  SLOW,
);

it(
  "a strict for-in head of a name nothing binds throws the ReferenceError at its first key",
  () =>
    agrees(`${CAUGHT}
function strictLoop() { "use strict"; for (strictHead in { a: 1 }) {} }
var out = caught(strictLoop) + typeof strictHead;`),
  SLOW,
);

it(
  "a host's global the realm does not hold is absent",
  () =>
    agrees(`${CAUGHT}
var visited = false;
if (typeof document !== "undefined" && typeof document.createElement === "function") visited = document.createElement("form");
var out = typeof document + visited + caught(function () { return document; });`),
  SLOW,
);

// Annex B §B.3.2.2: evaluating a block function writes a script `var` the checker has no symbol for outside the block.
// A write of that name creates no property, whatever its form.
it.each([
  ["a for-in head", "for (blockFn in { a: 1 }) {}"],
  ["an assignment", 'blockFn = "a";'],
  ["a for-of head", 'for (blockFn of ["a"]) {}'],
  ["an assignment in a with body", 'with ({}) { blockFn = "a"; }'],
])(
  "%s writes the var binding a block function already has",
  (_label, write) =>
    agrees(`var global = this;
var out = typeof blockFn;
{ function blockFn() {} }
out += typeof blockFn;
${write}
out += blockFn + global.blockFn + (delete blockFn) + typeof blockFn;`),
  SLOW,
);

it(
  "deletes a name code may create as the global object's [[Delete]] answers",
  () =>
    agrees(`var global = this;
global["dyn" + "amic"] = 1;
Object.defineProperty(global, "loc" + "ked", { value: 1 });
var out = "" + (delete dynamic) + typeof dynamic + (delete dynamic) + (delete locked) + typeof locked;`),
  SLOW,
);

// The lib types `name` and `length` as a browser's: the created property holds what the program writes.
it(
  "a sloppy write creates a name only the lib declares",
  () =>
    agrees(`var global = this;
var out = typeof name;
for (name in { a: 1 }) {}
out += name + global.name;
name = 5;
out += (name + 1) + typeof name;
length = "7";
out += (length + 1) + (delete length) + typeof length;`),
  SLOW,
);
