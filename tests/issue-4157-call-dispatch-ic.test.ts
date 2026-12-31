// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { allAnswersWith } from "./helpers/both-answers.js";

const PROGRAMS = [
  `
// The receiver crosses a non-inlinable \`any\` boundary, so \`r.test(s)\` is a
// real dynamic dispatch through __call_m_test_1 — not a statically-devirtualized
// direct call.
function probe(r: any, s: any): number {
  return r.test(s) ? 1 : 0;
}

export function run(): number {
  var re: any = /ab+c/;
  // An object literal WITH its own \`test\` method: fails the outermost
  // $NativeRegExp brand guard and must fall through to the unmodified
  // dispatcher's closed-struct arm.
  var fake: any = { test(s: any): any { return s === "abc"; } };
  var acc: number = 0;
  acc = acc * 2 + probe(re, "xabbcx"); // RegExp hit arm -> 1
  acc = acc * 2 + probe(re, "xyz"); // RegExp hit arm -> 0
  acc = acc * 2 + probe(fake, "abc"); // miss -> closed-struct arm -> 1
  acc = acc * 2 + probe(fake, "zzz"); // miss -> closed-struct arm -> 0
  acc = acc * 2 + probe(re, "abc"); // back to the hit arm -> 1
  return acc;
}
`,
];

describe("#4157 call-dispatch devirtualization (__call_m_* site inline)", () => {
  it.each(PROGRAMS)(
    "program %# answers as in Node",
    async (source) => {
      const { js2, node } = await allAnswersWith({ skipSemanticDiagnostics: true }, source);
      expect(js2).toEqual(node);
    },
    60_000,
  );
});
