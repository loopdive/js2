// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#10787) The queue writes on each PR how much longer its compiler takes, and holds nothing up.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { report } from "../benchmarks/compile-time/report.mjs";
import { writeReport } from "../scripts/comment-compile-time.mjs";

const BASE = "0123456789abcdef";

describe("#10787 the report", () => {
  it("weighs a program by its time and lists the largest loss first", () => {
    const runs = [
      [
        [1000, 1000],
        [3000, 3400],
      ],
      [
        [1000, 1100],
        [3000, 3500],
      ],
    ];
    const { factor, text } = report(["small.js", "large.js"], runs, BASE);
    expect(factor).toBeCloseTo(9 / 8);
    expect(text).toContain("**Compile time: +12.5 %** for 2 test262 programs, against `0123456789`");
    expect(text.split("\n").filter((line) => line.startsWith("| `"))).toEqual([
      "| `large.js` | 3.0 | 3.5 | +15.0 % |",
      "| `small.js` | 1.0 | 1.1 | +5.0 % |",
    ]);
  });

  it("calls a difference within the noise unchanged, and a gain a gain", () => {
    expect(report(["a.js"], [[[1000, 1015]]], BASE).text).toContain("unchanged** (+1.5 %, within the noise)");
    expect(report(["a.js"], [[[1000, 900]]], BASE).text).toContain("**Compile time: −10.0 %**");
  });

  it("leaves out a program that one compiler refuses, in any process", () => {
    const { factor, text } = report(
      ["a.js", "b.js"],
      [
        [[10, 10], null],
        [
          [10, 10],
          [5, 9],
        ],
      ],
      BASE,
    );
    expect(factor).toBe(1);
    expect(text).toContain("- `b.js` does not compile with both.");
    expect(report(["a.js"], [[null]], BASE).text).toContain("not measured");
  });
});

describe("#10787 the comment", () => {
  const callsFor = (existing: string) => {
    const calls: string[][] = [];
    const gh = (args: string[]) => {
      calls.push(args);
      return args.includes("--jq") ? existing : "";
    };
    writeReport(gh, "o/r", 7, "text");
    return calls.map((args) => args.slice(1, 4));
  };

  it("is written once and replaced by a later round", () => {
    expect(callsFor("")[1]).toEqual(["-X", "POST", "repos/o/r/issues/7/comments"]);
    expect(callsFor("55\n")[1]).toEqual(["-X", "PATCH", "repos/o/r/issues/comments/55"]);
  });
});

it("#10787 the job runs in the queue only and cannot stop a merge", () => {
  const ci = readFileSync(join(import.meta.dirname, "../.github/workflows/ci.yml"), "utf8");
  const job = /\n {2}compile-time:\n(?: {4}.*\n|\n)+/.exec(ci)![0];
  expect(job).toContain("if: github.event_name == 'merge_group'");
  expect(job).toContain("\n    continue-on-error: true\n");
  expect(ci).not.toMatch(/needs:.*compile-time/);
});
