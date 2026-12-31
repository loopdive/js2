// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { allAnswersWith } from "./helpers/both-answers.js";

const PROGRAMS = [
  `
function Pt(x, y) { this.x = x; this.y = y; }
export function main(n) {
  var acc = 0;
  for (var i = 0; i < n; i++) { var p = new Pt(i, i + 1); var a = [p.x, p.y]; acc += a[0] + a[1]; }
  return acc;
}
`,
];

describe("#3921: per-type allocation census", () => {
  it.each(PROGRAMS)(
    "program %# answers as in Node",
    async (source) => {
      const { js2, node } = await allAnswersWith(
        { fileName: "program.mjs", allowJs: true, skipSemanticDiagnostics: true },
        source,
        5,
        2,
        3,
      );
      expect(js2).toEqual(node);
    },
    60_000,
  );
});
