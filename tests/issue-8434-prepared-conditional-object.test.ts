// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8434 — on the Prepared path the arms of a conditional, and the operands of `&&`, `||` and `??`, that no typed
// representation holds together join on the dynamic value, also where both are objects the realm just made.
import { afterEach, describe, expect, it, vi } from "vitest";
import { irVal, type IrType } from "../src/ir/core/types.js";
import { joinsOnCarrier } from "../src/ir/dynamic/conditional-carrier-join.js";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 240_000;

/** What a value is, for arms of any two kinds. */
const KIND = `function kind(x) { return x === null ? "null" : typeof x === "object" ? "object" + x.v : typeof x === "function" ? "function" : typeof x + x; } `;

describe("#8434 — arms that join on the dynamic value", () => {
  it.each([
    [
      "an object against every other kind, and a function against every other kind",
      `${KIND}
       function a(c) { return c ? { v: 1 } : 7; } function b(c) { return c ? "s" : { v: 2 }; } function d(c) { return c ? { v: 3 } : true; }
       function e(c) { return c ? { v: 4 } : null; } function f(c) { return c ? function () {} : { v: 5 }; } function g(c) { return c ? () => 1 : 1.5; }
       function h(c) { return c ? function () {} : "t"; } function i(c) { return c ? { v: 6 } : { w: 7 }; } function j(c) { return c ? false : function () {}; }
       [a, b, d, e, f, g, h, i, j].forEach(function (one) { print(kind(one(true)) + ":" + kind(one(false))); });`,
    ],
    [
      "as the operand of typeof, !, a condition, a template, a member call and a logical operator",
      `function f(c) { return typeof (c ? { v: 1 } : null) + !(c ? { v: 1 } : null) + ((c ? { v: 1 } : null) ? "t" : "f"); } print(f(1) + f(0));
       function t(c) { return \`<\${c ? { toString() { return "o"; } } : 7}>\`; } print(t(1) + t(0));
       function m(c) { return (c ? { m() { return this.v; }, v: 1 } : { m() { return 2; } }).m(); } print(m(1) + ":" + m(0));
       function l(c) { return ((c ? { v: 1 } : null) || { v: 2 }).v; } print(l(1) + ":" + l(0));
       print(({ a: 1 } && { v: 1 }).v); print(({ a: 4 } || { a: 5 }).a); print(({ a: 6 } ?? { a: 7 }).a);`,
    ],
    [
      "as what a logical assignment keeps or stores",
      `function f(c) { let o = c ? { v: 1 } : null; o ||= { w: 2 }; return o.v + ":" + o.w; } print(f(1)); print(f(0));
       var p = { v: 1 }; print((p &&= { v: 2 }).v + p.v); var q; q ??= { v: 3 }; q ??= { v: 4 }; print(q.v);
       var o = { a: { v: 1 } }; print((o.a ||= { v: 2 }).v + (o.b ??= { v: 3 }).v + (o.a &&= { v: 4 }).v);`,
    ],
    [
      "destructured, stored in a binding that a later write changes, as a property's value and as an element",
      `function d(c) { var { v, w = 5 } = c ? { v: 1 } : { v: 2, w: 3 }; return v + ":" + w; } print(d(1)); print(d(0));
       function s(c) { let o = c ? { v: 1 } : null; o = { z: 3 }; return o.z; } print(s(1)); let o = o1() ? { v: 1 } : null; o = { z: 4 }; print(o.z);
       function o1() { return 1; } function p(c) { return { p: c ? { v: 1 } : { v: 2 }, q: [c ? { v: 3 } : 4, c ? null : { v: 5 }] }; }
       print(JSON.stringify(p(1))); print(JSON.stringify(p(0)));`,
    ],
    [
      "written through, deleted from and thrown",
      `function w(c) { var o = c ? { v: 1 } : { v: 2 }; o.v += 5; o.w = 1; delete o.w; return Object.keys(o).join() + o.v; } print(w(1)); print(w(0));
       function x(c) { return delete (c ? { v: 1 } : { v: 2 }).v; } print(x(1));
       function t(c) { throw c ? { v: 1 } : { w: 2 }; } try { t(1); } catch (e) { print(e.v); } try { t(0); } catch (e) { print(e.w); }`,
    ],
    [
      "keeps the arm's identity and runs only the chosen arm",
      `var a = { v: 1 }; var b = {}; function f(c) { return c ? a : b; } print(f(1) === a); print(f(0) === b);
       function fresh(c) { return c ? {} : {}; } print(fresh(1) === fresh(1)); var log = [];
       function l(x) { log.push(x); return x; } function g(c) { return c ? { a: l("a") } : { b: l("b") }; } g(1); g(0); g(1); print(log.join());`,
    ],
    [
      "nested, at the top level, and with an object without a prototype",
      `function n(c, d) { return c ? (d ? { v: 1 } : "s") : d ? function () { return 1; } : null; }
       print(typeof n(1, 1) + typeof n(1, 0) + typeof n(0, 1) + n(0, 0)); var top = n(1, 1) ? { v: 5 } : { v: 6 }; print(top.v);
       function bare(c) { return c ? Object.create(null) : { v: 4 }; } print(Object.getPrototypeOf(bare(1))); print(bare(0).v);`,
    ],
  ])("%s", async (_shape, program) => printsAsNode(program), SLOW);

  it("joins only unlike arms, and only on the Prepared lane", () => {
    const lane = { createsFunctionObjects: () => true };
    const typed: IrType[] = [irVal({ kind: "f64" }), irVal({ kind: "i32" }), { kind: "string" }];
    for (const type of typed) expect(joinsOnCarrier(lane, type, type)).toBe(false);
    expect(joinsOnCarrier(lane, typed[0]!, typed[1]!)).toBe(true);
    expect(joinsOnCarrier(undefined, typed[0]!, typed[1]!)).toBe(false);
  });
});
