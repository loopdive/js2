// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());
const agrees = (source: string) => agreesWithNode(source, true, runnerOptions(), freshRealmOut);

it("Object.getPrototypeOf answers an ordinary object's link, null at the root", () =>
  agrees(`
    function B() {} function D() {} D.prototype = new B();
    var d = new D(), o = {}, c = Object.create(null), p = Object.create(o);
    var out = [Object.getPrototypeOf(d) === D.prototype, Object.getPrototypeOf(o) === Object.prototype,
      Object.getPrototypeOf(c) === null, Object.getPrototypeOf(p) === o,
      Object.getPrototypeOf(Object.prototype) === null, Object.getPrototypeOf(d).isPrototypeOf(d)].join(",");
  `));

it("Object.getPrototypeOf of a function object is Function.prototype", () =>
  agrees(`
    var f = function (a, b) { return a + b; };
    var out = [Object.getPrototypeOf(f) === Function.prototype, Object.getPrototypeOf(Object) === Function.prototype,
      typeof Object.getPrototypeOf, Object.getPrototypeOf.length].join(",");
  `));

it("Object.getPrototypeOf of undefined or null is ToObject's TypeError", () =>
  agrees(`
    var out = "";
    try { Object.getPrototypeOf(); } catch (e) { out += e instanceof TypeError; }
    try { Object.getPrototypeOf(null); } catch (e) { out += e instanceof TypeError; }
  `));

it("Object.getPrototypeOf of an array, a wrapper and a primitive", () =>
  agrees(`
    var out = [Object.getPrototypeOf([1, 2]) === Array.prototype,
      Object.getPrototypeOf(new String("a")) === String.prototype,
      Object.getPrototypeOf("abc") === String.prototype, Object.getPrototypeOf(0) === Number.prototype,
      Object.getPrototypeOf(true) === Boolean.prototype].join(",");
  `));
