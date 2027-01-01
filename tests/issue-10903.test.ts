// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { checked, summary } from "../benchmarks/typescript-check-emit/run.mjs";

it("keeps the eight-call score when only the last four calls reverse the ranking", () => {
  function row(early: number, late: number) {
    const times = [90, 30, 20, 10, early, early, early, early, late, late, late, late];
    const record = JSON.stringify({ chars: 2, init: 1, peakKiB: 1024, times });
    const output = Buffer.concat([Buffer.from(record + "\n"), Buffer.from("🌐", "utf16le")]);
    return { ...checked(output, true, "🌐"), processMs: 500, residualMs: 1 };
  }
  const groups = [
    { control: row(8, 2), candidate: row(2, 4) },
    { control: row(16, 4), candidate: row(2, 10) },
  ];
  const { candidate } = summary(groups, ["control", "candidate"]);
  expect(candidate.vs.control).toBeCloseTo(5 / 3);
  expect(candidate.vsLate.control).toBeCloseTo(0.45);
  expect(candidate.lateMs).toBe(7);
});
