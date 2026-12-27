// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7473: a default in an array destructuring assignment (`[n = 5] = []`) fires when the element reads as `undefined`.
import { describe, expect, it } from "vitest";
import { bothAnswers } from "./helpers/both-answers.js";

const COUNTER = "var c = 0; function d() { c += 1; return 5; }";

// [shape, declarations, body of `g()`]. Each body returns a number.
const ROWS: readonly (readonly [string, string, string])[] = [
  ["missing element", "", "var n; [n = 5] = []; return n;"],
  ["present element", "", "var n; [n = 5] = [7]; return n;"],
  ["undefined element", "", "var n; [n = 5] = [undefined]; return n;"],
  ["NaN element is present", "", "var n; [n = 5] = [NaN]; return isNaN(n) ? 1 : 0;"],
  ["let target", "", "let n; [n = 5] = []; return n;"],
  ["two elements, one missing", "", "var a, b; [a = 1, b = 2] = [9]; return a * 10 + b;"],
  ["script var target", "var gv;", "[gv = 5] = []; return gv;"],
  ["member target", "", "var o = {}; [o.x = 5] = []; return o.x;"],
  ["member target, present", "", "var o = {}; [o.x = 5] = [3]; return o.x;"],
  ["nested array pattern with a default", "", "var n; [[n = 5] = []] = []; return n;"],
  ["nested array pattern, default supplies the value", "", "var n; [[n = 5] = [7]] = []; return n;"],
  ["nested array pattern, element present", "", "var n; [[n = 5] = [7]] = [[8]]; return n;"],
  ["nested object pattern with a default", "", "var n; [{ n = 5 } = {}] = []; return n;"],
  ["nested object pattern, default supplies the value", "", "var n; [{ n } = { n: 6 }] = []; return n;"],
  ["nested object pattern, element present", "", "var n; [{ n = 5 } = {}] = [{ n: 4 }]; return n;"],
  ["default inside a nested array pattern", "", "var n; [[n = 5]] = [[]]; return n;"],
  ["undefined inside a nested array pattern", "", "var n; [[n = 5]] = [[undefined]]; return n;"],
  // The default runs exactly once when the element is absent, and not at all when it is present.
  ["default runs once when missing", COUNTER, "var n; [n = d()] = []; return n * 10 + c;"],
  ["default runs once when undefined", COUNTER, "var n; [n = d()] = [undefined]; return n * 10 + c;"],
  ["default does not run when present", COUNTER, "var n; [n = d()] = [7]; return n * 10 + c;"],
  ["nested default runs once", COUNTER, "var n; [[n = d()] = []] = []; return n * 10 + c;"],
  [
    "source evaluated once",
    "var c = 0; function s() { c += 1; return []; }",
    "var n; [n = 5] = s(); return n * 10 + c;",
  ],
  // Guards: correct before the fix.
  ["object pattern assignment", "", "var n; ({ n = 5 } = {}); return n;"],
  ["object pattern assignment, let", "", "let n; ({ n = 5 } = {}); return n;"],
  ["object pattern declaration", "", "var { n = 5 } = {}; return n;"],
  ["array pattern declaration", "", "var [n = 5] = []; return n;"],
];

describe("#7473 a default in an array destructuring assignment", () => {
  it.each(ROWS)("%s", async (_, declarations, body) => {
    const { js2, node } = await bothAnswers(`${declarations}\nexport function g() { ${body} }`, "g", [], {
      fileName: "test.js",
      allowJs: true,
    });
    expect(js2).toBe(node);
  });
});
