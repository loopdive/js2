// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { annotateIr } from "../scripts/annotate-ir.mts";
import { describeNumberPrograms } from "./helpers/integer-programs.js";

function counter(start: number | string, test = "i < n"): string {
  return `function count(n) {
    let i = ${start}, left = 8;
    do { i++; if (--left === 0) break; } while (${test});
    return i;
  }`;
}

it("rounds the parameter before testing a wide counter", () => {
  const ir = annotateIr("main.js", "export " + counter(0));
  expect(ir).toMatch(/f64\.ceil.*i64\.trunc_sat_f64_s.*while\.loop.*i64\.lt_s/s);
});

it.each([counter(-3), counter(0.25), counter("+new Uint8Array(0)[0]"), counter(0, "i < --n"), counter(0, "i <= n")])(
  "keeps the original limit for %s",
  (source) => {
    expect(annotateIr("main.js", "export " + source)).not.toContain("f64.ceil");
  },
);

it("leaves a shared bound alone when the counter only supplies masked words", () => {
  const source = `export function sum(n) {
    let i = 0, total = 0;
    do { total = (total + (i & 3)) | 0; i++; } while (i < n);
    return total + n;
  }`;
  expect(annotateIr("main.js", source)).not.toContain("f64.ceil");
});

describeNumberPrograms("wide counter bounds", {
  fractions: [counter(0), "return count(2.1) + 10 * count(3) + 100 * count(3.9);"],
  extremes: [counter(0), "return count(1e300) + 10 * count(-1e300) + 100 * count(1/0) + 1000 * count(-1/0);"],
  unordered: [counter(0), "return count(0/0) + 10 * count(-0) + 100 * count(-0.2);"],
  changing: [counter(0, "i < --n"), "return count(7.5);"],
  missing: [counter(0), "return count() + 10 * count(3.2);"],
  negative: [counter(-3), "return count(0/0) + 10 * count(-1.5);"],
  wide: [counter(4294967294), "return count(4294967296.5) - count(0);"],
});
