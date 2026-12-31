// #2856 — from-ast overlay bug: a mid-body non-terminating statement-`if`
// followed by trailing `let` declarations that read a MULTI-USE local.
//
// Root cause (lower.ts structurizer): the non-terminating mid-body `if (cond)
// { <side effect> } <rest>` rewrite (from-ast `lowerStatementList`) lowers to a
// `br_if` whose continuation block holding `<rest>` is reached from BOTH the
// then-block's `br` and the `br_if`'s false edge. The structurizer
// tail-DUPLICATES that continuation into each arm of the wasm `if`. An
// intra-block MULTI-USE value defined in the continuation (`let t = f*f; let t2
// = t*t`) is lazily materialized (`local.tee`) on first use — but the
// `materialized` bookkeeping set was function-GLOBAL, so the then-arm copy
// marked the value materialized and the else-arm copy then read a local the
// else path never set (silent 0, or an "undefined SSA value" throw for a
// cross-block def). The two arms are separate runtime paths, so `materialized`
// must be snapshotted at the branch and restored before each arm.
//
// This was the "from-ast mis-scopes a let after a non-returning statement-if
// into the then-branch" bug flagged from PRs #2966/#3203 (the `classify`
// "undefined SSA value" overlay) and #2972/#3204 (Math.log `log(2.414)`
// returned `log(2)`, worked around with ternary-init locals).
import { describe, expect, it } from "vitest";
import { allAnswers } from "./helpers/both-answers.js";

const over = (name: string, values: string) =>
  `export function test_${name}(): string { return [${values}].map((x: number) => ${name}(x)).join(); }`;

const SOURCE = `
  function twice(x: number): number {
    let f: number = x;
    if (f > 1.4) { f = f * 0.5; }
    let t: number = f * f;
    let t2: number = t * t;
    return t2;
  }
  function nested(n: number): number {
    let a: number = n;
    if (a > 1) { a = a + 1; }
    if (a > 5) { a = a * 2; }
    let q: number = a * a;
    let z: number = q * q;
    return z;
  }
  function once(x: number): number {
    let f: number = x;
    if (f > 1.4) { f = f * 0.5; }
    let t: number = f + 1;
    return t;
  }
  function logarithm(x: number): number {
    let f: number = x;
    let e: number = 0;
    while (f >= 2) { f = f * 0.5; e = e + 1; }
    while (f < 1) { f = f * 2; e = e - 1; }
    if (f > 1.4142135623730951) { f = f * 0.5; e = e + 1; }
    let t: number = (f - 1) / (f + 1);
    let t2: number = t * t;
    let p: number = (t2 + 1) * t * 2;
    return p + e * 0.6931471805599453;
  }
  ${over("twice", "1, 1.4, 2, 2.414, 3")}
  ${over("nested", "0, 1, 2, 4, 5, 7")}
  ${over("once", "1, 2, 3")}
  ${over("logarithm", "0.7, 1, 1.2, 2, 2.414, 5, 100, 0.1")}
`;

describe("#2856 locals after an if that goes on", () => {
  it("hold their values on both ways through", async () => {
    const { js2, node } = await allAnswers(SOURCE);
    expect(js2).toEqual(node);
  }, 60_000);
});
