// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #4503 — the IR BOOLEAN BRAND, and the one consumer that pays for it now.
//
// Before: a JS `boolean` and a native-annotated integer shared the IR's bare
// `i32` carrier, so once the checker family was gone the lowerer could not tell
// `${true}` from `${1}`. #4467 therefore had to keep REJECTING boolean template
// substitutions (its measured residual) — admitting them would have produced
// WRONG OUTPUT ("1"/"0") rather than a demote.
//
// After: `irBool()` brands the boolean-producing sites (literal, comparison,
// `!`, the equality folds) on the same `i32` carrier, and the template arm
// dispatches on the brand BEFORE the numeric conversion.
//
// The brand is deliberately ERASABLE under `irTypeEquals` (see the first
// describe block): that is what makes threading it through producers unable to
// create a new join mismatch or demotion — the backward-compatibility property
// this change rests on. It lives in `src/ir/numeric/boolean-brand.ts` together with the
// §7.1.17 ToString(Boolean) lowering that reads it.
//
// READING STRINGS BACK: the native lanes carry a string as an opaque
// `$AnyString` struct that JS cannot stringify at the export boundary, so every
// runtime assertion reconstructs the string through `.length` / `.charCodeAt`
// INSIDE wasm (same convention as tests/issue-4467.test.ts).

import { describe, expect, it, vi } from "vitest";
import { irBool } from "../src/ir/numeric/boolean-brand.js";
import { irTypeIsBoolean } from "../src/ir/core/types.js";
import { irTypeEquals, irVal } from "../src/ir/nodes.js";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

describe("#4503 IR boolean brand", () => {
  it("preserves booleans when a relational operand needs runtime numeric conversion", async ({ onTestFinished }) => {
    onTestFinished(() => vi.restoreAllMocks());
    const body =
      "var calls = 0; var x = { valueOf: function () { calls = calls + 1; return 7; } };" +
      "var out = String(x < 8) + ':' + String(7 > x) + ':' + String(x <= 7) + ':' + String(8 >= x) + ':' + calls;";
    await agreesWithNode(body, true, runnerOptions());
  }, 180_000);

  describe("the brand itself", () => {
    it("marks a boolean-carrying i32 and nothing else", () => {
      expect(irTypeIsBoolean(irBool())).toBe(true);
      expect(irTypeIsBoolean(irVal({ kind: "i32" }))).toBe(false);
      expect(irTypeIsBoolean(irVal({ kind: "f64" }))).toBe(false);
      expect(irTypeIsBoolean({ kind: "string" })).toBe(false);
    });

    it("does NOT change the value representation — still the i32 carrier", () => {
      const t = irBool();
      expect(t.kind).toBe("val");
      expect(t.kind === "val" && t.val.kind).toBe("i32");
    });

    it("is ERASABLE under irTypeEquals, so it cannot create a new join mismatch", () => {
      // This is the backward-compatibility property, not an accident: a branded
      // and an unbranded i32 stay interchangeable at joins/slot writes/verify,
      // so branding a producer can only add information a consumer may read —
      // never reject something that used to type-check. A new `bool` IrType arm
      // would have been STRICT here and broken exactly those joins.
      expect(irTypeEquals(irBool(), irVal({ kind: "i32" }))).toBe(true);
      expect(irTypeEquals(irVal({ kind: "i32" }), irBool())).toBe(true);
      expect(irTypeEquals(irBool(), irVal({ kind: "f64" }))).toBe(false);
    });
  });
});

describe("#4503 IR boolean brand", () => {
  itAnswersAsNode([
    [
      "AC#1: boolean param claims (was template-substitution-unsupported)",
      `function fmt(b: boolean): string { return \`v=\${b}!\`; }
export function flen(x: number): number { return fmt(x > 0).length; }
export function fcode(x: number, i: number): number { return fmt(x > 0).charCodeAt(i); }`,
      [
        ["flen", 1],
        ["fcode", 1, 0],
        ["fcode", 1, 1],
        ["fcode", 1, 2],
        ["fcode", 1, 3],
        ["fcode", 1, 4],
        ["fcode", 1, 5],
        ["fcode", 1, 6],
        ["flen", -1],
        ["fcode", -1, 0],
        ["fcode", -1, 1],
        ["fcode", -1, 2],
        ["fcode", -1, 3],
        ["fcode", -1, 4],
        ["fcode", -1, 5],
        ["fcode", -1, 6],
        ["fcode", -1, 7],
      ],
    ],
    [
      "AC#1: comparison claims (was template-substitution-unsupported)",
      `function fmt(b: boolean): string { return \`v=\${b === true}!\`; }
export function flen(x: number): number { return fmt(x > 0).length; }
export function fcode(x: number, i: number): number { return fmt(x > 0).charCodeAt(i); }`,
      [
        ["flen", 1],
        ["fcode", 1, 0],
        ["fcode", 1, 1],
        ["fcode", 1, 2],
        ["fcode", 1, 3],
        ["fcode", 1, 4],
        ["fcode", 1, 5],
        ["fcode", 1, 6],
        ["flen", -1],
        ["fcode", -1, 0],
        ["fcode", -1, 1],
        ["fcode", -1, 2],
        ["fcode", -1, 3],
        ["fcode", -1, 4],
        ["fcode", -1, 5],
        ["fcode", -1, 6],
        ["fcode", -1, 7],
      ],
    ],
    [
      "AC#1: logical not claims (was template-substitution-unsupported)",
      `function fmt(b: boolean): string { return \`v=\${!!b}!\`; }
export function flen(x: number): number { return fmt(x > 0).length; }
export function fcode(x: number, i: number): number { return fmt(x > 0).charCodeAt(i); }`,
      [
        ["flen", 1],
        ["fcode", 1, 0],
        ["fcode", 1, 1],
        ["fcode", 1, 2],
        ["fcode", 1, 3],
        ["fcode", 1, 4],
        ["fcode", 1, 5],
        ["fcode", 1, 6],
        ["flen", -1],
        ["fcode", -1, 0],
        ["fcode", -1, 1],
        ["fcode", -1, 2],
        ["fcode", -1, 3],
        ["fcode", -1, 4],
        ["fcode", -1, 5],
        ["fcode", -1, 6],
        ["fcode", -1, 7],
      ],
    ],
    [
      "AC#1: boolean local claims (was template-substitution-unsupported)",
      `function fmt(b: boolean): string { const t: boolean = b; return \`v=\${t}!\`; }
export function flen(x: number): number { return fmt(x > 0).length; }
export function fcode(x: number, i: number): number { return fmt(x > 0).charCodeAt(i); }`,
      [
        ["flen", 1],
        ["fcode", 1, 0],
        ["fcode", 1, 1],
        ["fcode", 1, 2],
        ["fcode", 1, 3],
        ["fcode", 1, 4],
        ["fcode", 1, 5],
        ["fcode", 1, 6],
        ["flen", -1],
        ["fcode", -1, 0],
        ["fcode", -1, 1],
        ["fcode", -1, 2],
        ["fcode", -1, 3],
        ["fcode", -1, 4],
        ["fcode", -1, 5],
        ["fcode", -1, 6],
        ["fcode", -1, 7],
      ],
    ],
    [
      "AC#4: booleans, numbers and strings mix in ONE template without cross-talk",
      `function mixed(s: string, n: number, b: boolean): string { return \`\${s}|\${n}|\${b}|\${!b}|\${true}|\${false}|\${s.length}\`; }
export function mlen(x: number): number { return mixed("ab", x, x > 0).length; }
export function mcode(x: number, i: number): number { return mixed("ab", x, x > 0).charCodeAt(i); }`,
      [
        ["mlen", 1],
        ["mcode", 1, 0],
        ["mcode", 1, 1],
        ["mcode", 1, 2],
        ["mcode", 1, 3],
        ["mcode", 1, 4],
        ["mcode", 1, 5],
        ["mcode", 1, 6],
        ["mcode", 1, 7],
        ["mcode", 1, 8],
        ["mcode", 1, 9],
        ["mcode", 1, 10],
        ["mcode", 1, 11],
        ["mcode", 1, 12],
        ["mcode", 1, 13],
        ["mcode", 1, 14],
        ["mcode", 1, 15],
        ["mcode", 1, 16],
        ["mcode", 1, 17],
        ["mcode", 1, 18],
        ["mcode", 1, 19],
        ["mcode", 1, 20],
        ["mcode", 1, 21],
        ["mcode", 1, 22],
        ["mcode", 1, 23],
        ["mcode", 1, 24],
        ["mcode", 1, 25],
        ["mcode", 1, 26],
        ["mcode", 1, 27],
        ["mlen", -3.5],
        ["mcode", -3.5, 0],
        ["mcode", -3.5, 1],
        ["mcode", -3.5, 2],
        ["mcode", -3.5, 3],
        ["mcode", -3.5, 4],
        ["mcode", -3.5, 5],
        ["mcode", -3.5, 6],
        ["mcode", -3.5, 7],
        ["mcode", -3.5, 8],
        ["mcode", -3.5, 9],
        ["mcode", -3.5, 10],
        ["mcode", -3.5, 11],
        ["mcode", -3.5, 12],
        ["mcode", -3.5, 13],
        ["mcode", -3.5, 14],
        ["mcode", -3.5, 15],
        ["mcode", -3.5, 16],
        ["mcode", -3.5, 17],
        ["mcode", -3.5, 18],
        ["mcode", -3.5, 19],
        ["mcode", -3.5, 20],
        ["mcode", -3.5, 21],
        ["mcode", -3.5, 22],
        ["mcode", -3.5, 23],
        ["mcode", -3.5, 24],
        ["mcode", -3.5, 25],
        ["mcode", -3.5, 26],
        ["mcode", -3.5, 27],
        ["mcode", -3.5, 28],
        ["mcode", -3.5, 29],
        ["mcode", -3.5, 30],
      ],
    ],
    [
      "AC#5: the NUMERIC path is untouched — an i32-carried number still prints digits",
      `function numeric(s: string, n: number): string { return \`\${s.length}/\${n}\`; }
export function nlen(x: number): number { return numeric("abc", x).length; }
export function ncode(x: number, i: number): number { return numeric("abc", x).charCodeAt(i); }`,
      [
        ["nlen", 0],
        ["ncode", 0, 0],
        ["ncode", 0, 1],
        ["ncode", 0, 2],
        ["nlen", 1],
        ["ncode", 1, 0],
        ["ncode", 1, 1],
        ["ncode", 1, 2],
        ["nlen", -1],
        ["ncode", -1, 0],
        ["ncode", -1, 1],
        ["ncode", -1, 2],
        ["ncode", -1, 3],
        ["nlen", 3.5],
        ["ncode", 3.5, 0],
        ["ncode", 3.5, 1],
        ["ncode", 3.5, 2],
        ["ncode", 3.5, 3],
        ["ncode", 3.5, 4],
        ["nlen", NaN],
        ["ncode", NaN, 0],
        ["ncode", NaN, 1],
        ["ncode", NaN, 2],
        ["ncode", NaN, 3],
        ["ncode", NaN, 4],
        ["nlen", Infinity],
        ["ncode", Infinity, 0],
        ["ncode", Infinity, 1],
        ["ncode", Infinity, 2],
        ["ncode", Infinity, 3],
        ["ncode", Infinity, 4],
        ["ncode", Infinity, 5],
        ["ncode", Infinity, 6],
        ["ncode", Infinity, 7],
        ["ncode", Infinity, 8],
        ["ncode", Infinity, 9],
      ],
    ],
  ]);
});
