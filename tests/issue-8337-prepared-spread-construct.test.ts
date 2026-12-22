// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8337 — spread arguments in `super(...args)` and `new F(...xs)` on the standalone Prepared path: the argument list is
// collected as a call's is (#8316), then the parent or the callee is constructed over it, `new` as `Reflect.construct`
// does (#7979). Each compile takes seconds, so the sub-checks are batched.
import { it } from "vitest";
import { abortsAtRunTime, agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 240_000;

const ITERATOR = `var r = [];
function it(name, values, throwAt) {
  var o = {};
  o[Symbol.iterator] = function () {
    r.push(name + ".it");
    var i = 0;
    return {
      next: function () { if (i === throwAt) throw "stop"; r.push(name + i); return { done: i >= values.length, value: values[i++] }; },
      return: function () { r.push(name + ".return"); return {}; }
    };
  };
  return o;
}
function p(v) { r.push("p" + v); return v; }
`;

it.each([
  [
    "new: plain and spread arguments from left to right, a throwing step, and the TypeError after the arguments",
    `${ITERATOR}
function F(a, b, c, d, e) { this.n = arguments.length; this.all = "" + a + b + c + d + e; }
var o = new F(p(1), ...it("x", [2, 3]), p(4), ...[], ...it("y", [5]));
r.push(o.n, o.all, o instanceof F, new F(...[]).n);
try { new F(...it("z", [1, 2], 1), p(9)); } catch (e) { r.push("caught " + e); }
var no = [7], arrow = () => 1;
try { new no[0](...it("w", [1])); } catch (e) { r.push(e instanceof TypeError); }
try { new arrow(...[1]); } catch (e) { r.push(e instanceof TypeError); }
try { new F(...5, p(6)); } catch (e) { r.push(e instanceof TypeError); }
var out = r.join();`,
  ],
  [
    "new: an object result, a bound function, a class, a member callee and a callee in a parameter",
    `var r = [];
function G(a) { return { boxed: a }; }
r.push(new G(...[8]).boxed);
function F(a, b, c) { this.all = "" + a + b + c; }
var B = F.bind(null, "b");
var b = new B(...["c"], "d");
r.push(b.all, b instanceof F);
class A { constructor(x, y) { this.x = x; this.y = y; } }
var ns = { A: A };
function make(construct, ...args) { return new construct(...args); }
var a = make(A, 1, 2), m = new ns.A(...[3], ...[4]);
r.push(a.x, a.y, a instanceof A, m.x, m.y);
var out = r.join();`,
  ],
  [
    "super: a rest parameter handed on over three levels, and the implicit constructor above it",
    `var r = [];
class A { constructor(a, b) { this.a = a; this.b = b; } }
class C extends A { constructor(...args) { super(...args); this.n = args.length; } }
class D extends C { constructor(...args) { super("d", ...args); } }
class E extends D {}
var d = new D(1, 2), e = new E(...["q"]), none = new C();
r.push(d.a, d.b, d.n, d instanceof A, d.constructor === D);
r.push(e.a, e.b, e.n, Object.getPrototypeOf(e) === E.prototype, none.a, none.n);
var out = r.join();`,
  ],
  [
    "super: a throwing iterator leaves `this` unbound, and a second call's arguments run before its ReferenceError",
    `${ITERATOR}
class A { constructor(a, b) { this.a = a; this.b = b; } }
class T extends A {
  constructor() {
    try { super(...it("t", [1], 0)); } catch (e) { r.push("super threw " + e); }
    try { this.a; } catch (e) { r.push(e instanceof ReferenceError); }
    super(...[3], p(4));
    r.push(this.a, this.b);
    try { super(...it("s", [5])); } catch (e) { r.push(e instanceof ReferenceError); }
  }
}
new T();
var out = r.join();`,
  ],
  [
    "the test262 harness shape: a subclass made in a method over the arguments of an outer rest parameter",
    `var r = [];
var TemporalHelpers = {
  checkSubclassingIgnored(...args) { this.checkSubclassConstructorNotCalled(...args); this.checkSpecies(...args); },
  checkSubclassConstructorNotCalled(construct, constructArgs, method, methodArgs, resultAssertions) {
    let called = 0;
    class MySubclass extends construct {
      constructor() { ++called; super(...constructArgs); }
    }
    const instance = new MySubclass();
    r.push(called);
    MySubclass.prototype.constructor = MySubclass;
    const result = instance[method](...methodArgs);
    r.push(called, Object.getPrototypeOf(result) === construct.prototype);
    resultAssertions(result);
  },
  checkSpecies(construct, constructArgs, method, methodArgs, resultAssertions) {
    const instance = new construct(...constructArgs);
    resultAssertions(instance[method](...methodArgs));
  }
};
class Point { constructor(x, y) { this.x = x; this.y = y; } add(n, m) { return new Point(this.x + n, this.y + m); } }
TemporalHelpers.checkSubclassingIgnored(Point, [1, 2], "add", [5, 6], (result) => { r.push(result.x, result.y); });
var out = r.join();`,
  ],
])("%s", (_name, source) => agreesWithNode(source, true, runnerOptions()), SLOW);

it(
  "new: a proxy's construct trap and a TypedArray constructor through a value get the list",
  () =>
    agreesWithNode(
      `var r = [];
class A { constructor(x, y) { this.x = x; this.y = y; } }
var P = new Proxy(A, { construct: function (target, args, newTarget) {
  r.push(args.length, newTarget === P);
  return new target(...args);
} });
r.push(new P(...[1, 2]).y);
var constructors = [Uint8Array];
r.push(new constructors[0](...[3]).length);
var out = r.join();`,
      true,
      runnerOptions(),
    ),
  SLOW,
);

it(
  "new: a built-in constructor other than a TypedArray's ends at the run-time abort",
  () => abortsAtRunTime("var a = new Array(...[1, 2]);"),
  SLOW,
);
