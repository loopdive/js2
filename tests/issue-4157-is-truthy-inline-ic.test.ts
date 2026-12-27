// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { allAnswersWith } from "./helpers/both-answers.js";

const PROGRAMS = [
  `
// Six syntactic ToBoolean contexts, each contributing one bit. Kept in separate
// functions so no single one can be folded away with its operand.
function ctxIf(v: any): number { if (v) { return 1; } return 0; }
function ctxNot(v: any): number { return !v ? 0 : 1; }
function ctxTernary(v: any): number { return v ? 1 : 0; }
function ctxAnd(v: any): number { var r: any = v && 7; return r === 7 ? 1 : 0; }
function ctxOr(v: any): number { var r: any = v || 7; return r === 7 ? 0 : 1; }
function ctxWhile(v: any): number { var n: number = 0; while (v) { n = 1; break; } return n; }

function bits(v: any): number {
  return ctxIf(v) + 2 * ctxNot(v) + 4 * ctxTernary(v) + 8 * ctxAnd(v) + 16 * ctxOr(v) + 32 * ctxWhile(v);
}

function mix(acc: number, v: any): number { return (acc * 131 + bits(v)) % 1000000007; }

export function run(): number {
  var acc: number = 0;
  // --- falsy, every one of them ---
  var undef: any = undefined;
  acc = mix(acc, undef);
  acc = mix(acc, null);
  acc = mix(acc, false);
  acc = mix(acc, 0);
  acc = mix(acc, -0);
  acc = mix(acc, 0 / 0);
  acc = mix(acc, "");
  // --- near-miss truthy twins ---
  acc = mix(acc, true);
  acc = mix(acc, "0");
  acc = mix(acc, "false");
  acc = mix(acc, " ");
  acc = mix(acc, 1);
  acc = mix(acc, -1);
  acc = mix(acc, 0.5);
  acc = mix(acc, 1 / 0);
  acc = mix(acc, -1 / 0);
  // --- outside the i31 range, so these are heap-boxed numbers ---
  acc = mix(acc, 1073741824);
  acc = mix(acc, -1073741825);
  acc = mix(acc, 1e21);
  // --- references: an empty array and an empty object are TRUTHY ---
  var arr: any = [];
  acc = mix(acc, arr);
  var obj: any = {};
  acc = mix(acc, obj);
  var fn: any = ctxIf;
  acc = mix(acc, fn);
  // --- booleans that arrive from a computation, i.e. really boxed ---
  var b1: any = 1 < 2;
  acc = mix(acc, b1);
  var b2: any = 1 > 2;
  acc = mix(acc, b2);
  var b3: any = "a" === "b";
  acc = mix(acc, b3);
  // --- a falsy value read back out of a container, not a literal ---
  var holder: any = { f: 0, g: "", h: false, i: 1 };
  acc = mix(acc, holder.f);
  acc = mix(acc, holder.g);
  acc = mix(acc, holder.h);
  acc = mix(acc, holder.i);
  acc = mix(acc, holder.missing);
  return acc;
}
`,
];

describe("#4157 __is_truthy call-site inline fast path", () => {
  it.each(PROGRAMS)(
    "program %# answers as in Node",
    async (source) => {
      const { js2, node } = await allAnswersWith({ skipSemanticDiagnostics: true }, source);
      expect(js2).toEqual(node);
    },
    60_000,
  );
});
