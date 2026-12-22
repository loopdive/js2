// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8403 — on the Prepared path a reference no scope binds resolves through the global environment (§9.1.1.4): a read
// throws the ReferenceError, a sloppy write (an assignment, a `for (p in o)` head) creates the property of the global
// object, `delete` is the global object's [[Delete]] (`true` while the property is absent), `typeof` is "undefined", and
// `new` of the global `undefined` throws the TypeError, as a call of it does in a program that creates a function value
// (elsewhere the call is refused by name). A read of a host's global the realm does not hold (`document`) is such a
// reference; a sloppy write creates only a name the checker resolves to nothing. Node's answers come from a fresh realm,
// which has no host's globals either.
import { expect, it } from "vitest";
import {
  abortsAtRunTime,
  agreesWithNode,
  freshRealmOut,
  refusal,
  runnerOptions,
} from "./helpers/prepared-node-agreement.js";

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

// The checker answers a source's `let closed` with the lib's declaration alone, so a name that looks lib-only may be the
// source's own binding: a write of it reaches that binding and creates no property of the global object.
it.each([
  ["a var from a function", 'var name = "x"; function f() { name = "z"; } f(); var out = name;'],
  ["a let from a function", 'let name = "x"; function f() { name = "z"; } f(); var out = name;'],
  ["a var in a for-in head", 'var name = "x"; function f() { for (name in { k: 1 }) {} } f(); var out = name;'],
  ["a boolean let", 'let closed = false; function f() { closed = true; } f(); var out = "" + closed;'],
  ["a string let", 'let origin = "a"; function f() { origin = "b"; } f(); var out = origin;'],
  ["a number let", 'let screenX = 1; function f() { screenX = 2; } f(); var out = "" + screenX;'],
  [
    "a let read beside its write",
    'let length = 3; function f() { length = 4; return length + 1; } var out = "" + f() + length;',
  ],
  ["a var under typeof", 'var name = "x"; function f() { return typeof name; } name = 1; var out = f() + typeof name;'],
])("a write reaches the source's own binding of a name the lib declares: %s", (_label, source) => agrees(source), SLOW);

// Forms the path does not lower for such a name end by name or at the run-time abort, never with a wrong value.
it.each([
  [
    "a var beside the global object",
    'var g = this; var name = "x"; name = "y"; var out = g.name + name;',
    'undeclared identifier "name"',
  ],
  [
    "a var, the global object passed on",
    'var name = "x"; function id(o) { return o; } id(this); name = "y"; var out = name;',
    'undeclared identifier "name"',
  ],
  [
    "a class",
    'class Event { m() { return 4; } } var out = "" + new Event().m(); Event = 3; out += Event;',
    'unknown class "Event"',
  ],
  [
    "a let in a for-of head",
    'let closed = "a"; function f() { for (closed of ["k"]) {} } f(); var out = closed;',
    "initializer is dynamic",
  ],
  [
    "a let in a for-in head",
    'let closed = "a"; function f() { for (closed in { k: 1 }) {} } f(); var out = closed;',
    "initializer is dynamic",
  ],
  ["a name nothing in the source declares", 'name = 5; var out = "" + name;', 'undeclared identifier "name"'],
])(
  "refuses a write of a name the lib declares: %s",
  async (_label, source, reason) => expect(await refusal(source, runnerOptions())).toContain(reason),
  SLOW,
);

it.each([
  ["event", 'let event = { a: 1 }; function f() { event = { a: 2 }; } f(); var out = "" + event.a;'],
  ["parent", 'let parent = null; function set(p) { parent = p; } set({ v: 1 }); var out = "" + parent.v;'],
])(
  "aborts at a write of an object to a let the lib types: %s",
  async (_name, source) => void (await abortsAtRunTime(source, runnerOptions(), undefined, freshRealmOut)),
  SLOW,
);
