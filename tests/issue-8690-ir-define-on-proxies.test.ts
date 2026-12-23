// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8690) Array.from and Array.of define their elements on a proxy by its trap on the Prepared path, each program's
// printed lines against node's.
import { afterEach, describe, it } from "vitest";
import { yieldToRpc } from "./helpers/prepared-node-agreement.js";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";

afterEach(yieldToRpc);

const CONSTRUCTOR = `
function C() {
  print("construct " + arguments.length);
  return new Proxy({}, {
    defineProperty: function (t, key, d) { print("define " + key + " " + JSON.stringify(d)); return Reflect.defineProperty(t, key, d); },
    set: function (t, key, value) { print("set " + key + " " + value); t[key] = value; return true; }
  });
}
`;

describe("#8690 elements defined on a proxy", { timeout: 300_000 }, () => {
  it("defines each element and sets length by the traps", () =>
    printsAsNode(`${CONSTRUCTOR}
print(Array.from.call(C, [1, 2])[1]);
print(Array.from.call(C, { length: 1, 0: 4 }, function (v) { return v + 1; })[0]);
print(Array.of.call(C, 7, 8).length);
`));

  it("sets length on the target of a proxy without a set trap", () =>
    printsAsNode(`
var target;
function T() { target = {}; return new Proxy(target, {}); }
var made = Array.of.call(T, 7, 8);
print(Object.keys(target).join() + " " + target.length + " " + target[0] + " " + target[1] + " " + (made === target));
made = Array.from.call(T, [3]);
print(target.length + " " + target[0] + " " + made.length + " " + made[0]);
`));

  it("throws where the trap throws or answers false, and closes the iterator", () =>
    printsAsNode(`
function Refusing() { return new Proxy({}, { defineProperty: function () { return false; } }); }
function Throwing() { return new Proxy({}, { defineProperty: function () { throw 5; } }); }
var iterator = {
  next: function () { return { value: 1, done: false }; },
  "return": function () { print("closed"); return {}; }
};
var iterable = {};
iterable[Symbol.iterator] = function () { return iterator; };
try { Array.of.call(Refusing, 7); } catch (e) { print(e instanceof TypeError); }
try { Array.from.call(Refusing, iterable); } catch (e) { print(e instanceof TypeError); }
try { Array.from.call(Throwing, iterable); } catch (e) { print(e); }
`));

  it("constructs through a constructor that is a proxy, and makes an Array of a proxy of no constructor", () =>
    printsAsNode(`
function C(length) { this.made = arguments.length; }
var made = Array.from.call(new Proxy(C, {}), [1, 2]);
print(made.made + " " + made[1] + " " + made.length + " " + Array.isArray(made));
var trapped = new Proxy(C, { construct: function (target, args) { print("construct " + args.join()); return new target(); } });
print(Array.of.call(trapped, 7, 8)[1]);
print(Array.isArray(Array.of.call(new Proxy({}, {}), 3)));
`));

  it("builds the descriptor as a record, which inherits nothing from Object.prototype", () =>
    printsAsNode(`
var handler = {
  __proto__: null,
  defineProperty: function (t, key, d) { print("define " + Object.keys(d).join()); return Reflect.defineProperty(t, key, { __proto__: null, value: d.value }); },
  set: function (t, key, value) { return true; }
};
function C() { return new Proxy({}, handler); }
Object.prototype.get = function () { return 1; };
var out;
try { out = Array.of.call(C, 7)[0]; } catch (e) { out = "threw " + (e instanceof TypeError); }
delete Object.prototype.get;
print(out);
`));
});
