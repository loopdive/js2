// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8397 — %Iterator%'s [[Call]] and [[Construct]] (§27.1.3.1) agree with node on the Prepared path.
import { describe, it } from "vitest";

import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

const setup = `var I = Object.getPrototypeOf(Object.getPrototypeOf([][Symbol.iterator]())).constructor;
var log = [];
function note(x) { log.push(String(x)); }
function thrown(f) {
  try { return String(f()); } catch (e) { return e instanceof TypeError ? "TypeError" : String(e); }
}
`;

describe("#8397 %Iterator% is an abstract constructor", () => {
  it.each([
    [
      "a call and `new` of it are the TypeError",
      `note(thrown(function () { return I(); })); note(thrown(function () { return new I(); })); note(thrown(function () { return I.call({}); }));`,
    ],
    [
      "Reflect.construct for itself is the TypeError",
      `note(thrown(function () { return Reflect.construct(I, []); }));`,
    ],
    [
      "Reflect.construct for another new.target makes an heir of its prototype, by default %IteratorPrototype%",
      `function T() {} var o = Reflect.construct(I, [], T); note(Object.getPrototypeOf(o) === T.prototype);
T.prototype = 1; note(Object.getPrototypeOf(Reflect.construct(I, [], T)) === I.prototype);`,
    ],
    [
      "super() of a class that extends it answers the new object",
      `class C extends I { constructor() { super(); this.a = 1; } next() { return { value: this.a, done: this.a++ > 2 }; } } var c = new C(); note(c instanceof I); note(c instanceof C); note(c.toArray().join());`,
    ],
    [
      "a class without a constructor extends it",
      `class D extends I {} note(new D() instanceof I); note(thrown(function () { return D(); })); note(new D().map(function () {}) instanceof I);`,
    ],
  ])("%s", (_, body) => agreesWithNode(`${setup}${body}\nvar out = log.join(" ");`, true, runnerOptions()), 180_000);
});
