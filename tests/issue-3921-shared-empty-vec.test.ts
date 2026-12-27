// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { allAnswersWith } from "./helpers/both-answers.js";

const PROGRAMS = [
  `
export function main() {
  var a = [1]; a.pop();
  var b = [1]; b.pop();
  a.push(7); a.push(8);
  var out = a.length * 100 + b.length * 10 + a[0];
  b.push(3);
  return out + b.length + b[0] + a.length;
}
`,
  `
export function main() {
  var a = [1]; a.pop();
  var b = [1]; b.pop();
  return a.length + b.length + (a.length === 0 ? 5 : 0);
}
`,
  `
function f(x) {
  return x.length;
}
const r = f([]);
export function main() {
  return r + f([]);
}
`,
];

describe("#3921: shared zero-length backing store", () => {
  it.each(PROGRAMS)(
    "program %# answers as in Node",
    async (source) => {
      const { js2, node } = await allAnswersWith(
        { fileName: "program.mjs", allowJs: true, skipSemanticDiagnostics: true },
        source,
      );
      expect(js2).toEqual(node);
    },
    60_000,
  );
});
