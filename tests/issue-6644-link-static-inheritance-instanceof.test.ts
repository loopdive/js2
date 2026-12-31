// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #6644: static inheritance and `instanceof` with a base class of another file.

import { describe, expect, it } from "vitest";
import { answersOfTwoFiles } from "./helpers/two-files.js";

/**
 * The `Temporal.PlainDate` shape reduced to its load-bearing parts: a static
 * factory that reads `this`, a static that does not, a constructor with state,
 * an instance method, and a static brand check. Exported through a frozen
 * namespace so the consumer's heritage clause is a PROPERTY ACCESS — the exact
 * node kind test262 writes as `Temporal.PlainDate`.
 */
const PROVIDER = `
  export class Base {
    constructor(a) { this.a = a; }
    get() { return this.a; }
    label() { return "base"; }
    static from(x) { return new this(x); }
    static tag() { return "base"; }
    static make() { return new Base(41); }
    static brandOf(v) { return (v instanceof Base) ? "base" : "foreign"; }
  }
  export const NS = Object.freeze({ __proto__: null, Base: Base });`;

const PRELUDE = `
  class Sub extends NS.Base { }
  class SubOwn extends NS.Base { own() { return 99; } static tag() { return "own"; } }
  class LocalBase { constructor(x) { this.x = x; } static ltag() { return "L"; } two() { return this.x * 2; } }
  class LocalDerived extends LocalBase { }
  function mk(construct) { class S2 extends construct {} return new S2(4); }
  function mkStatic(construct, method) { class S3 extends construct {} return S3[method](6); }
`;

/** TEETH — every one of these answered wrong on the base tree. */
const TEETH: ReadonlyArray<readonly [string, string]> = [
  ["typeof Sub.from", "function"],
  ["Sub.from(3).get()", "3"],
  ["Sub.tag()", "base"],
  ["Sub['tag']()", "base"],
  ["mk(NS.Base).get()", "4"],
  ["mk(NS.Base).a", "4"],
  ["mkStatic(NS.Base, 'from').get()", "6"],
  ["(new NS.Base(1)) instanceof NS.Base", "true"],
  ["NS.Base.make() instanceof NS.Base", "true"],
  ["(new Sub(2)) instanceof NS.Base", "true"],
];

/** CONTROLS — must not move. */
const CONTROLS: ReadonlyArray<readonly [string, string]> = [
  ["new NS.Base(3).get()", "3"],
  ["NS.Base.make().get()", "41"],
  ["NS.Base.tag()", "base"],
  ["NS.Base.brandOf(new Sub(5))", "base"],
  ["Object.getPrototypeOf(new NS.Base(3)) === NS.Base.prototype", "true"],
  // #6640's own teeth, still green.
  ["new Sub(5).get()", "5"],
  ["new Sub(5).a", "5"],
  ["new SubOwn(5).own()", "99"],
  ["SubOwn.tag()", "own"],
  ["typeof Sub.prototype", "object"],
  ["Sub.name", "Sub"],
  ["LocalDerived.ltag()", "L"],
  ["new LocalDerived(4).two()", "8"],
  ["(new LocalDerived(1)) instanceof LocalBase", "true"],
  ["(new LocalBase(1)) instanceof LocalBase", "true"],
  ["typeof Sub", "function"],
  ["Object.getPrototypeOf(Sub) === NS.Base", "true"],
  ["Object.getPrototypeOf(LocalDerived) === LocalBase", "true"],
];

describe("#6644 — standalone static inheritance and `instanceof` across a provider link", () => {
  it("inherits the provider's statics, accepts an identifier heritage, and answers instanceof", async () => {
    const cases = [...TEETH, ...CONTROLS];
    const answers = await answersOfTwoFiles(
      PROVIDER,
      "NS",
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
