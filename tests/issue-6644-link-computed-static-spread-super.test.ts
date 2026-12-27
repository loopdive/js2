// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #6644: static methods, spread arguments and `super(...args)` of classes that extend a class of another file.

import { describe, expect, it } from "vitest";
import { answersOfTwoFiles } from "./helpers/two-files.js";

/**
 * Two provider classes with DIFFERENT statics of the same name, so a subclass
 * that resolves to the wrong parent is caught by the value it answers rather
 * than by a crash. `one`/`two` echo their own `arguments.length`, which is the
 * only way to see a spread that was passed as one array.
 */
const PROVIDER = `
  export class Base {
    constructor(a) { this.a = a; }
    get() { return this.a; }
    static tag() { return "base"; }
    static one(x) { return "one:" + x + ":" + arguments.length; }
    static two(x, y) { return "two:" + x + "," + y + ":" + arguments.length; }
  }
  export class Other {
    constructor(a) { this.a = a; }
    static tag() { return "other"; }
  }
  export const NS = Object.freeze({ __proto__: null, Base: Base, Other: Other });`;

const PRELUDE = `
  const oA = { go(construct, m) { class Shared extends construct {} return String(Shared[m]()); } };
  const oB = { go(construct, m) { class Shared extends construct {} return String(Shared[m]()); } };
  function viaSub(construct, m, a) { class SubSpread extends construct {} return String(SubSpread[m](...a)); }
  function viaSubNamed(construct, a) { class SubNamed extends construct {} return String(SubNamed.one(...a)); }
  function mkCaptured(construct, cargs) {
    var called = 0;
    class R2 extends construct { constructor() { ++called; super(...cargs); } }
    var inst = new R2();
    return called + "/" + (inst === null ? "NULL" : String(inst.get()));
  }
  class LocalBase { constructor(x) { this.x = x; } static ltag() { return "L"; } two() { return this.x * 2; } }
  class LocalDerived extends LocalBase { }
  function mkFixedSuper(construct) { class R3 extends construct { constructor(x) { super(x); } } return String(new R3(7).get()); }
  function mkImplicitSuper(construct) { class R4 extends construct {} return String(new R4(8).get()); }
  function viaSubNoSpread(construct, m) { class SubPlain extends construct {} return String(SubPlain[m]("p")); }
  const A1 = ["p"];
  const A2 = ["p", "q"];
`;

/**
 * TEETH — every one of these answered wrong on the S66 head. Order is
 * load-bearing for the first three: the second-declared `Shared` is called
 * BEFORE the owner, which is what separates "declines" from "answers the
 * twin's parent".
 */
const TEETH: ReadonlyArray<readonly [string, string]> = [
  ["oB.go(NS.Other, 'tag')", "other"],
  ["oA.go(NS.Base, 'tag')", "base"],
  ["oB.go(NS.Other, 'tag')", "other"],
  ["viaSub(NS.Base, 'two', A2)", "two:p,q:2"],
  ["viaSubNamed(NS.Base, A1)", "one:p:1"],
  ["mkCaptured(NS.Base, [5])", "1/5"],
];

/** CONTROLS — must not move. */
const CONTROLS: ReadonlyArray<readonly [string, string]> = [
  ["NS.Base.one(...A1)", "one:p:1"],
  ["NS.Base.two(...A2)", "two:p,q:2"],
  ["viaSubNoSpread(NS.Base, 'one')", "one:p:1"],
  ["mkFixedSuper(NS.Base)", "7"],
  ["mkImplicitSuper(NS.Base)", "8"],
  ["new NS.Base(3).get()", "3"],
  ["NS.Base.tag()", "base"],
  ["NS.Other.tag()", "other"],
  ["(new NS.Base(1)) instanceof NS.Base", "true"],
  ["LocalDerived.ltag()", "L"],
  ["new LocalDerived(4).two()", "8"],
  ["(new LocalDerived(1)) instanceof LocalBase", "true"],
];

describe("#6644 S67 — computed static identity, spread arguments, and spread `super` across a provider link", () => {
  it("resolves the right class, expands a runtime spread, and builds `this`", async () => {
    const cases = [...TEETH, ...CONTROLS];
    const answers = await answersOfTwoFiles(
      PROVIDER,
      "NS",
      PRELUDE,
      cases.map(([expr]) => expr),
    );
    const actual = cases.map(([expr], index) => `${index}:${expr} => ${answers[index]!}`);
    const expected = cases.map(([expr, want], index) => `${index}:${expr} => ${want}`);
    expect(actual).toEqual(expected);
  });
});
