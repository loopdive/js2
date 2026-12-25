// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8906 — the npm corpus: its rows name pinned packages, and its figures count what they say.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { packageNames } from "../scripts/npm-corpus/program.mts";
import {
  lostCalls,
  newWrongAnswers,
  publishedPackages,
  renderSummary,
  type Row,
} from "../scripts/npm-corpus/summary.mts";

const right: Row = { file: "a", calls: [{ call: "p(1)", ok: true }] };
const wrong: Row = { file: "b", calls: [{ call: "p(2)", ok: false, expected: "1", got: "2" }] };
const refused: Row = {
  file: "c",
  refusal: { detail: 'identifier "y" is not in scope in f' },
  calls: [{ call: "p()", ok: false }],
};
const lost: Row = { file: "d", status: "timeout", error: "census timeout" };

describe("#8906 npm corpus", () => {
  it("pins every package it calls and calls every package it pins", () => {
    const { dependencies } = JSON.parse(readFileSync("scripts/npm-corpus/package.json", "utf8"));
    expect(packageNames().sort()).toEqual(Object.keys(dependencies).sort());
  });

  it("counts packages and calls, and names why the others are not right", () => {
    const summary = renderSummary([right, wrong, refused, lost]);
    expect(summary).toContain("every call right: 1/4");
    expect(summary).toMatch(/calls right: +1\/3/);
    expect(summary).toMatch(/wrong answers: +1 in 1 packages/);
    expect(summary).toContain("wrong answer\n      b");
    expect(summary).toContain('refused: identifier "x" is not in scope\n      c');
    expect(summary).toContain("timeout: census timeout\n      d");
  });

  it("publishes one outcome per package, with the first error where a call does not match", () => {
    const stops: Row = { file: "s", calls: [right.calls![0]!, { call: "p(3)", ok: false, stopped: "aborted:\nno" }] };
    const packages = publishedPackages([stops, wrong, refused, lost, right], () => ({ version: "1.0.0", total: 2 }));
    expect(packages[0]).toEqual({ name: "a", version: "1.0.0", outcome: "matches", matched: 1, total: 2, error: null });
    expect(packages.map(({ name, outcome, matched, error }) => [name, outcome, matched, error])).toEqual([
      ["a", "matches", 1, null],
      ["b", "wrong", 0, "p(2) gives 2, in Node 1"],
      ["c", "refused", 0, 'identifier "y" is not in scope in f'],
      ["d", "refused", 0, "timeout: census timeout"],
      ["s", "stops", 1, "aborted: no"],
    ]);
  });

  it("lists a call that another run got right, in the packages that both measured", () => {
    const before: Row[] = [right, { file: "b", calls: [{ call: "p(2)", ok: true }] }, { ...right, file: "e" }];
    expect(lostCalls(before, [right, wrong])).toEqual(["b: p(2)"]);
  });
  it("lists a wrong answer that another run did not give, however the call ended there", () => {
    const stopped: Row = { file: "b", calls: [{ call: "p(2)", ok: false, stopped: "aborted" }] };
    expect(newWrongAnswers([stopped], [right, wrong])).toEqual(["b: p(2)"]);
    expect(newWrongAnswers([wrong], [wrong])).toEqual([]);
    expect(newWrongAnswers([wrong], [stopped])).toEqual([]);
  });
});
