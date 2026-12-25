// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9372) A member access of `__proto__` on the Prepared path runs the root's accessor (§20.1.3.8): the setter's
// [[SetPrototypeOf]] and the getter's [[GetPrototypeOf]] where the receiver's chain reaches Object.prototype's own
// property, and the ordinary access where an object before it owns the key. Each program's printed lines against node's.
import { afterEach, describe, it } from "vitest";
import { runInNewContext } from "node:vm";
import { abortsAtRunTime, runnerOptions, yieldToRpc } from "./helpers/prepared-node-agreement.js";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";

afterEach(yieldToRpc);

/** The abort of a program that gives Object.prototype another `__proto__`: node runs it in a realm of its own. */
const abortsOnRedefinedRoot = (body: string) =>
  abortsAtRunTime(body, runnerOptions(), REDEFINED, (source) => runInNewContext(source, {}));
const REDEFINED = "Object.prototype's `__proto__`, which the program may redefine";

describe("#9372 the root's __proto__ accessor", { timeout: 300_000 }, () => {
  it("changes an extensible object's prototype, which later reads follow", () =>
    printsAsNode(`
var p = { a: 1 };
var o = {};
o.__proto__ = p;
print(Object.getPrototypeOf(o) === p);
print(o.a);
print(o.__proto__ === p);
print(Object.prototype.hasOwnProperty.call(o, "__proto__"));
function F() {}
o.__proto__ = F.prototype;
print(o instanceof F);
function f() {}
f.__proto__ = p;
print(f.a + " " + (f instanceof Function));
`));

  it("throws a TypeError for a non-extensible object, a cycle and Object.prototype", () =>
    printsAsNode(`
var x = Object.preventExtensions({});
try { x.__proto__ = {}; print("no throw"); } catch (e) { print(e instanceof TypeError); }
print(Object.getPrototypeOf(x) === Object.prototype);
x.__proto__ = Object.prototype;
print("same prototype");
var root = {};
var leaf = Object.create(Object.create(root));
try { root.__proto__ = leaf; print("no throw"); } catch (e) { print(e instanceof TypeError); }
try { root.__proto__ = root; print("no throw"); } catch (e) { print(e instanceof TypeError); }
try { Object.prototype.__proto__ = {}; print("no throw"); } catch (e) { print(e instanceof TypeError); }
Object.prototype.__proto__ = null;
print(Object.getPrototypeOf(root) === Object.prototype);
`));

  it("ignores a value that is neither an object nor null, and a primitive receiver", () =>
    printsAsNode(`
"use strict";
var o = { b: 2 };
o.__proto__ = 5;
o.__proto__ = "s";
o.__proto__ = undefined;
print(Object.getPrototypeOf(o) === Object.prototype);
o.__proto__ = null;
print(Object.getPrototypeOf(o) === null);
print(o.b);
var n = 1;
n.__proto__ = {};
var s = "abc";
s.__proto__ = null;
print(typeof n + " " + typeof s);
`));

  it("sets and reads an own or inherited __proto__ property, or one of a chain without the root, ordinarily", () =>
    printsAsNode(`
var p = {};
var o = {};
Object.defineProperty(o, "__proto__", { value: 1, writable: true, enumerable: true, configurable: true });
o.__proto__ = p;
print(o.__proto__ === p);
print(Object.getPrototypeOf(o) === Object.prototype);
var q = JSON.parse('{"__proto__": 4}');
var r = Object.create(q);
print(r.__proto__);
r.__proto__ = p;
print(Object.getPrototypeOf(r) === q);
print(Object.prototype.hasOwnProperty.call(r, "__proto__"));
var c = Object.create(null);
print(c.__proto__);
c.__proto__ = p;
print(Object.getPrototypeOf(c) === null);
print(Object.prototype.hasOwnProperty.call(c, "__proto__"));
`));

  it("answers the assigned value, which the setter does not change", () =>
    printsAsNode(`
var p = { a: 1 };
var o = {};
print((o.__proto__ = p) === p);
print(o.__proto__ = 5);
print((o.__proto__ = null) === null);
print(Object.getPrototypeOf(o) === null);
var n = 1;
print(n.__proto__ = 3);
var x = Object.preventExtensions({});
print((x.__proto__ = Object.prototype) === Object.prototype);
`));

  it("reads and writes ordinarily once the root's __proto__ is deleted", () =>
    printsAsNode(`
var p = { a: 1 };
delete Object.prototype.__proto__;
var o = {};
print(o.__proto__);
o.__proto__ = p;
print(Object.getPrototypeOf(o) === Object.prototype);
print(o.__proto__ === p);
print(Object.prototype.hasOwnProperty.call(o, "__proto__"));
`));

  // (#8903) A program that spells the key as a value holds the accessor's functions, so the root's property is read.
  it("runs what the program puts in the place of the root's __proto__", () =>
    printsAsNode(`
var log = [];
Object.defineProperty(Object.prototype, "__proto__", { value: 7, writable: true, configurable: true });
var o = {};
print(o.__proto__);
o.__proto__ = 8;
print(Object.keys(o) + " " + (Object.getPrototypeOf(o) === Object.prototype));
Object.defineProperty(Object.prototype, "__proto__", { get: function () { return "G"; }, set: function () { log.push("S"); }, configurable: true });
var q = {};
print(q.__proto__);
q.__proto__ = {};
print(log.length + " " + Object.keys(q).length);
`));

  // No value of the key is held here: reaching the root's property is the abort, never the realm's steps.
  it("aborts where a write may have made the deleted root's __proto__ a data property", () =>
    abortsOnRedefinedRoot(`
delete Object.prototype.__proto__;
Object.prototype.__proto__ = 7;
var o = {};
o.__proto__ = {};
`));
});
