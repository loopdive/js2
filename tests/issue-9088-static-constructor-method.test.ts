// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9088 — `static constructor() {}` is a static method whose key is "constructor" (§15.7), not the class's
// [[Construct]] code, though TypeScript parses it as a constructor declaration. On the Prepared path it is defined on
// the class like any static method: plain, async or as an accessor, beside the class's own constructor.
import { afterEach, expect, it, vi } from "vitest";
import { agreesWithNode, freshRealmOut, refusal, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 600_000;

it.each([
  [
    "a static method beside the class's constructor",
    `class C {
      static constructor(a, b) { return this === C ? a + b : -1; }
      constructor() { this.x = 1; }
    }
    var d = Object.getOwnPropertyDescriptor(C, "constructor");
    var made;
    try { new C.constructor(); made = "made"; } catch (e) { made = e.constructor === TypeError; }
    var out = [C.constructor(1, 2), C.constructor.name, C.constructor.length, new C().x, C.prototype.constructor === C,
      d.enumerable, d.writable, d.configurable, made].join();`,
  ],
  [
    "the class keeps its implicit constructor",
    `class D { static constructor() { return "s"; } }
    var out = [D.constructor(), new D() instanceof D, D.prototype.constructor === D, D.hasOwnProperty("constructor")].join();`,
  ],
  [
    "it is no derived constructor: super reads the heritage's static members",
    `class B { static k() { return 1; } }
    class E extends B { static constructor() { return super.k() + 1; } }
    class F extends B { static constructor() { return 3; } constructor() { super(); this.f = 4; } }
    var out = [E.constructor(), F.constructor(), new F().f, new E() instanceof B].join();`,
  ],
  [
    "its new.target is undefined, the class constructor's is the class",
    `class D { static constructor() { return new.target; } constructor() { this.t = new.target === D; } }
    var out = [D.constructor() === undefined, new D().t].join();`,
  ],
  [
    "a nested class's, and a static accessor named constructor",
    `function make(k) { class L { static constructor() { return typeof L + k; } } return L; }
    class A { static get constructor() { return "got"; } static set constructor(v) { this.v = v; } }
    A.constructor = 5;
    var out = [make(1).constructor(), make(2).constructor(), A.constructor, A.v, A.prototype.constructor === A].join();`,
  ],
])("%s", (_, program) => agreesWithNode(program, true, runnerOptions(), freshRealmOut), SLOW);

it(
  "a static async method named constructor answers a promise",
  async () =>
    printsAsNode(`class C {
  static async constructor(a) { var x = await a; return "async " + x + (this === C); }
  constructor() { this.x = 1; }
}
var p = C.constructor(2);
print(Object.getPrototypeOf(p) === Promise.prototype);
print(C.constructor.name + " " + new C().x);
p.then(print);`),
  SLOW,
);

it(
  "a static async method named constructor takes its arguments as any class async method",
  async () =>
    expect(
      await refusal(
        "class C { static async constructor(a) { return arguments.length; } }\nC.constructor(1, 2);",
        runnerOptions(),
      ),
    ).toContain("class C has an `arguments` use"),
  SLOW,
);
