// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9372) A member access of `__proto__` on the Prepared path runs the root's accessor (§20.1.3.8): the setter's
// [[SetPrototypeOf]] and the getter's [[GetPrototypeOf]] where the receiver's chain reaches Object.prototype's own
// property, and the ordinary access where an object before it owns the key. Each program's printed lines against node's.
import { afterEach, describe, it } from "vitest";
import { yieldToRpc } from "./helpers/prepared-node-agreement.js";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";

afterEach(yieldToRpc);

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
});
