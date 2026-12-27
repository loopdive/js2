// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #6654: a method with a computed name on an instance whose class extends one of another file.

import { describe, expect, it } from "vitest";
import { answersOfTwoFiles } from "./helpers/two-files.js";

/**
 * `echo` reports its own `arguments.length`, which is the only way to see a
 * spread that was handed over as one array; `slot` reads an instance field, so
 * an unbound receiver is a thrown TypeError rather than a wrong-looking string.
 */
const PROVIDER = `
  export class Base {
    constructor(a) { this.a = a; }
    get() { return this.a; }
    echo(x, y) { return "echo:" + x + "," + y + ":" + arguments.length; }
    slot() { return this.a * 10; }
    static tag() { return "base"; }
  }
  export const NS = Object.freeze({ __proto__: null, Base: Base });`;

const PRELUDE = `
  function mkSub(construct, a) { class Sub extends construct {} return new Sub(a); }
  const A2 = ["p", "q"];
  function computedSpread(construct, m, args) { const i = mkSub(construct, 3); return String(i[m](...args)); }
  function computedPlain(construct, m) { const i = mkSub(construct, 3); return String(i[m]("p", "q")); }
  function slotComputed(construct, m) { const i = mkSub(construct, 3); return String(i[m]()); }
  function literalComputed(construct) { const i = mkSub(construct, 3); return String(i["slot"]()); }
  function literalSpread(construct, args) { const i = mkSub(construct, 3); return String(i["echo"](...args)); }
  function checkSI(construct, method, methodArgs) {
    var called = 0;
    class MySubclass extends construct { constructor() { ++called; super(3); } }
    const instance = new MySubclass();
    const result = instance[method](...methodArgs);
    return called + "/" + String(result);
  }
  function dotCall(construct) { const i = mkSub(construct, 3); return String(i.echo("p", "q")); }
  function dotSpread(construct, args) { const i = mkSub(construct, 3); return String(i.echo(...args)); }
  function slotDot(construct) { const i = mkSub(construct, 3); return String(i.slot()); }
  function directComputed(construct, m, args) { const i = new construct(3); return String(i[m](...args)); }
  function directDot(construct) { const i = new construct(3); return String(i.echo("p", "q")); }
  class LocalBase { constructor(x) { this.x = x; } echo(a, b) { return "L:" + a + "," + b + ":" + arguments.length; } }
  class LocalSub extends LocalBase {}
  function localComputedPlain(m) { const i = new LocalSub(3); return String(i[m]("p", "q")); }
  function subStatic(construct, m) { class S2 extends construct {} return String(S2[m]()); }
`;

/** TEETH — each answered wrong on the reverted base. */
const TEETH: ReadonlyArray<readonly [string, string]> = [
  ["computedSpread(NS.Base, 'echo', A2)", "echo:p,q:2"],
  ["slotComputed(NS.Base, 'slot')", "30"],
  ["checkSI(NS.Base, 'echo', A2)", "1/echo:p,q:2"],
];

/** CONTROLS — must not move. */
const CONTROLS: ReadonlyArray<readonly [string, string]> = [
  ["computedPlain(NS.Base, 'echo')", "echo:p,q:2"],
  ["literalComputed(NS.Base)", "30"],
  ["literalSpread(NS.Base, A2)", "echo:p,q:2"],
  ["dotCall(NS.Base)", "echo:p,q:2"],
  ["dotSpread(NS.Base, A2)", "echo:p,q:2"],
  ["slotDot(NS.Base)", "30"],
  ["directComputed(NS.Base, 'echo', A2)", "echo:p,q:2"],
  ["directDot(NS.Base)", "echo:p,q:2"],
  ["subStatic(NS.Base, 'tag')", "base"],
  ["localComputedPlain('echo')", "L:p,q:2"],
  ["mkSub(NS.Base, 3).get()", "3"],
  ["String(mkSub(NS.Base, 3).a)", "3"],
  ["NS.Base.tag()", "base"],
];

describe("#6654 — computed-key method call on an instance of a subclass of a linked provider class", () => {
  it("binds the receiver and expands a runtime spread", async () => {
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
