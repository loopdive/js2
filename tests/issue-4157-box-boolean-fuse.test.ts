// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { allAnswersWith } from "./helpers/both-answers.js";

const PROGRAMS = [
  `
// FUSED shapes: an externref logical merge consumed immediately by ToBoolean.
// fusedAnd nests the merge (a && (b && (c > 0))) so one site carries a
// box-call leaf AND two cond-reuse leaves through a nested if tree.
function fusedAnd(a: any, b: any, c: number): number { if (a && (b && (c > 0))) { return 1; } return 0; }
function fusedOr(a: any, n: number): number { return (a || n > 0) ? 1 : 0; }
// DECLINED shapes: the pass must refuse these untouched.
function declinedAnd(a: any, b: any): number { if (a && b) { return 1; } return 0; }
function declinedLocal(v: any): number { var t: any = v; if (t) { return 1; } return 0; }

// Unit probes for the poison inversion — values built in-module so the 'any'
// params hold real boxed representations, not host values.
export function pAnd111(): number { var a: any = "x"; var b: any = 1; return fusedAnd(a, b, 1); }
export function pAnd110(): number { var a: any = "x"; var b: any = 1; return fusedAnd(a, b, 0); }
export function pAnd011(): number { var a: any = 0; var b: any = 1; return fusedAnd(a, b, 1); }

export function run(): number {
  var acc: number = 0;
  var vals: any[] = [0, 1, -1, "", "a", true, false, 1.5, 0 / 0];
  for (var i = 0; i < vals.length; i++) {
    var v: any = vals[i];
    for (var j = 0; j < vals.length; j++) {
      var w: any = vals[j];
      acc = (acc * 131 + fusedAnd(v, w, i - 4) + 2 * fusedOr(v, j - 4) + 4 * declinedAnd(v, w) + 8 * declinedLocal(v)) % 1000000007;
    }
  }
  return acc;
}
`,
];

describe("#4157 unboxed boolean fusion", () => {
  it.each(PROGRAMS)(
    "program %# answers as in Node",
    async (source) => {
      const { js2, node } = await allAnswersWith({ skipSemanticDiagnostics: true }, source);
      expect(js2).toEqual(node);
    },
    60_000,
  );
});
