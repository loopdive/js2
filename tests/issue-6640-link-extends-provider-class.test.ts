// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { textsOnPackage } from "./helpers/program-on-package.js";

const PROVIDER = `
  export class Base {
    constructor(a) { this.a = a; }
    get() { return this.a; }
    label() { return "base"; }
    static make() { return new Base(41); }
    static brandOf(v) { return (v instanceof Base) ? "base" : "foreign"; }
  }
  export const NS = Object.freeze({ __proto__: null, Base: Base });`;

const PRELUDE = `
  class SubNs extends NS.Base { }
  class SubCtor extends NS.Base { constructor() { super(7); } }
  class SubOwn extends NS.Base { own() { return 99; } }
  class LocalBase { constructor(x) { this.x = x; } two() { return this.x * 2; } }
  class LocalDerived extends LocalBase { two() { return super.two() + 1; } }
`;

const TEETH: ReadonlyArray<readonly [string, string]> = [
  ["new SubNs(5).a", "5"],
  // …and the provider's instance methods are reachable from the subclass.
  ["new SubNs(5).get()", "5"],
  ["new SubNs(5).label()", "base"],
  ["new SubCtor().get()", "7"],
  // The provider recognises the value as one of its own — the property this
  // whole slice exists for (`Temporal.PlainDate.compare` brand-checks exactly
  // like this before falling back to property-bag coercion).
  ["NS.Base.brandOf(new SubNs(5))", "base"],
  ["NS.Base.brandOf(new SubOwn(5))", "base"],
];

const CONTROLS: ReadonlyArray<readonly [string, string]> = [
  ["new NS.Base(3).a", "3"],
  ["new NS.Base(3).get()", "3"],
  ["new NS.Base(3).label()", "base"],
  ["NS.Base.make().get()", "41"],
  ["NS.Base.brandOf(new NS.Base(3))", "base"],
  ["Object.getPrototypeOf(new NS.Base(3)) === NS.Base.prototype", "true"],
  // A subclass's OWN declared method still dispatches locally.
  ["new SubOwn(5).own()", "99"],
  // Ordinary LOCAL `extends`, including `super.method()`, untouched.
  ["new LocalDerived(4).two()", "9"],
  // `typeof` of the subclass is still a function value.
  ["typeof SubNs", "function"],
  ["(new NS.Base(3)) instanceof NS.Base", "true"],
  ["(new SubNs(5)) instanceof NS.Base", "true"],
];

describe("#6640 — standalone `class S extends <linked-provider class>`", () => {
  it("threads super() through the provider's constructor and inherits its behaviour", async () => {
    const cases = [...TEETH, ...CONTROLS];
    const answers = await textsOnPackage(
      PROVIDER,
      PRELUDE,
      cases.map(([expr]) => expr),
    );
    const actual: Record<string, string> = {};
    const expected: Record<string, string> = {};
    cases.forEach(([expr, want], index) => {
      actual[expr] = answers[index]!;
      expected[expr] = want;
    });
    expect(actual).toEqual(expected);
  });
});
