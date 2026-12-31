// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { allAnswersWith } from "./helpers/both-answers.js";

const PROGRAMS = [
  `
function eq(a: any, b: any): number { return a === b ? 1 : 0; }
function firstIndex(s: any, needle: any): number { return s.indexOf(needle); }
function codeAt(s: any, i: number): number { return s.charCodeAt(i); }

// Genuine rope: runtime concatenation of any-typed parts, opaque to folding.
function makeRope(seed: any, n: number): any {
  var s: any = seed;
  for (var i = 0; i < n; i++) { s = s + "ab"; }
  return s;
}

function mix(acc: number, v: number): number { return (acc * 131 + v) % 1000000007; }

export function run(): number {
  var acc: number = 0;
  var flat: any = "xababab";      // interned flat literal
  var flatTwin: any = "xababab";  // same contents (interned: likely same ref)
  var rope: any = makeRope("x", 3);      // "xababab" as a cons chain
  var rope2: any = makeRope("x", 3);     // equal contents, distinct rope
  var shorter: any = makeRope("x", 2);   // "xabab" — length reject vs rope
  // --- identity (same reference) ---
  acc = mix(acc, eq(flat, flat));
  acc = mix(acc, eq(rope, rope));
  // --- equal contents: flat/flat, flat/rope, rope/rope ---
  acc = mix(acc, eq(flat, flatTwin));
  acc = mix(acc, eq(flat, rope));
  acc = mix(acc, eq(rope, rope2));
  // --- same length, unequal ---
  acc = mix(acc, eq("abcd", "abce"));
  acc = mix(acc, eq(flat, "xababac"));
  // --- length rejects ---
  acc = mix(acc, eq("a", "ab"));
  acc = mix(acc, eq(rope, shorter));
  acc = mix(acc, eq("", "a"));
  // --- reads through self-flattening helpers, on flat AND rope operands ---
  acc = mix(acc, firstIndex(flat, "bab"));
  acc = mix(acc, firstIndex(rope, "bab"));
  acc = mix(acc, firstIndex(rope, "zz"));
  acc = mix(acc, codeAt(flat, 0));
  acc = mix(acc, codeAt(rope, 4));
  // --- compare again AFTER the reads (rope is now memoized in place) ---
  acc = mix(acc, eq(rope, flat));
  acc = mix(acc, eq(rope, "nope"));
  return acc;
}
`,
];

describe("#4157 __str_flatten/__str_equals call-site fast paths", () => {
  it.each(PROGRAMS)(
    "program %# answers as in Node",
    async (source) => {
      const { js2, node } = await allAnswersWith({ skipSemanticDiagnostics: true }, source);
      expect(js2).toEqual(node);
    },
    60_000,
  );
});
