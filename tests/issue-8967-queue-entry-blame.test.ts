// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#8967) A red test262 run that several queue entries share names the PR that lost the tests, and only that PR is held.
import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { predecessorPassed } from "../scripts/auto-park-merge-group-failure.mjs";
import { BLAME_ANNOTATION_TITLE, errorAnnotation } from "../scripts/lib/regression-annotation.mjs";
import { blame, queueEntries } from "../scripts/test262-blame-queue-entry.mjs";

const commit = (digit: number) => String(digit).repeat(40);
const ENTRIES = [1, 2, 3, 4].map((pr) => ({ pr, commit: commit(pr) }));
const A = "test/a.js";
const B = "test/b.js";

/** Measures commits from a table `commit digit -> file -> status`; everything else passes. */
function measuring(table: Record<number, Record<string, string>>) {
  const calls: [number, string[]][] = [];
  const measure = (sha: string, files: string[]) => {
    calls.push([Number(sha[0]), files]);
    return new Map(files.map((file) => [file, table[Number(sha[0])]?.[file] ?? "pass"]));
  };
  return { calls, measure };
}

describe("#8967 which queue entry lost a test", () => {
  it("reads the entries from the first-parent log", () => {
    const log = [
      `${commit(1)} Merge pull request #11 from loopdive/x`,
      `${commit(2)} docs: nothing`,
      `${commit(3)} Merge pull request #13 from loopdive/y`,
    ].join("\n");
    expect(queueEntries(log)).toEqual([
      { pr: 11, commit: commit(1) },
      { pr: 13, commit: commit(3) },
    ]);
  });

  it("blames the first entry where a test fails, and repeats only what is still open", () => {
    const { calls, measure } = measuring({ 2: { [A]: "fail" }, 3: { [A]: "fail", [B]: "compile_error" } });
    expect(blame(ENTRIES, [A, B], measure)).toEqual([
      { ...ENTRIES[1], files: [A] },
      { ...ENTRIES[2], files: [B] },
    ]);
    expect(calls).toEqual([
      [1, [A, B]],
      [2, [A, B]],
      [3, [B]],
    ]);
  });

  it("blames the last entry, without measuring it, for a test every other one passes", () => {
    const { calls, measure } = measuring({});
    expect(blame(ENTRIES, [A], measure)).toEqual([{ ...ENTRIES[3], files: [A] }]);
    expect(calls.map(([entry]) => entry)).toEqual([1, 2, 3]);
  });

  it("blames nobody for a test that timed out or gave no row", () => {
    expect(blame(ENTRIES, [A], measuring({ 1: { [A]: "compile_timeout" } }).measure)).toEqual([]);
    expect(blame(ENTRIES, [A], () => new Map())).toEqual([]);
  });
});

describe("auto-park on a run that is not built on main", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "blame-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  /** Parks the red run of PR 2, stacked on PR 1 (not on main); PR 9 is not in the run. `known` answers first. */
  function park(message: string, headOfPr1 = commit(7), known: [string, string][] = []) {
    const answers: [string, string][] = [
      ...known,
      [
        "actions/runs/5/jobs",
        '{"id":6,"name":"merge","conclusion":"failure","steps":[{"name":"Fail","conclusion":"failure"}]}',
      ],
      [
        "actions/runs/5 ",
        `{"head_branch":"gh-readonly-queue/main/pr-2-${commit(1)}","head_sha":"${commit(2)}","event":"merge_group","conclusion":"failure","name":"Test262"}`,
      ],
      ["check-runs/6/annotations", JSON.stringify([{ title: BLAME_ANNOTATION_TITLE, message }])],
      ["...main", "diverged"],
      [`compare/${commit(9)}`, "diverged"],
      ["compare/", "ahead"],
      [
        `commits/${commit(1)}`,
        JSON.stringify({ subject: "Merge pull request #1 from loopdive/x", parents: [commit(8), commit(7)] }),
      ],
      [
        `commits/${commit(9)}`,
        JSON.stringify({ subject: "Merge pull request #9 from loopdive/z", parents: [commit(8), commit(6)] }),
      ],
      ["pulls/1 ", headOfPr1],
      ["pulls/9 ", commit(6)],
    ];
    const gh = `#!/usr/bin/env node
const args = process.argv.slice(2).join(" ");
console.log(${JSON.stringify(answers)}.find(([part]) => args.includes(part))[1]);
`;
    writeFileSync(join(dir, "gh"), gh);
    chmodSync(join(dir, "gh"), 0o755);
    const log = execFileSync("node", ["scripts/auto-park-merge-group-failure.mjs", "5", "--dry-run"], {
      env: { ...process.env, PATH: `${dir}:${process.env.PATH}` },
      encoding: "utf8",
    });
    return [...log.matchAll(/would park #(\d+)/g)].map((match) => Number(match[1]));
  }

  it("holds the entry ahead, not the one the run is named after", () => {
    expect(park(JSON.stringify([{ ...ENTRIES[0], files: [A] }]))).toEqual([1]);
  });

  it("holds nobody the queue does not confirm", () => {
    expect(park(JSON.stringify([{ pr: 9, commit: commit(9), files: [A] }]))).toEqual([]);
    expect(park(JSON.stringify([{ pr: 9, commit: commit(1), files: [A] }]))).toEqual([]);
    expect(park(JSON.stringify([{ ...ENTRIES[0], files: ["@someone"] }]))).toEqual([]);
    expect(park(JSON.stringify([{ ...ENTRIES[0], files: [A] }]), commit(5))).toEqual([]);
    expect(park("not json")).toEqual([]);
  });

  describe("#9112 a red CI run", () => {
    const queueRun = `{"head_branch":"gh-readonly-queue/main/pr-2-${commit(1)}","head_sha":"${commit(2)}","event":"merge_group"`;
    const own = JSON.stringify({ subject: "Merge pull request #2 from loopdive/y", parents: [commit(1), commit(5)] });
    const ci = (predecessor: string, headOfPr2 = commit(5), name = "CI") =>
      park("", undefined, [
        ["actions/workflows/ci.yml/runs", predecessor],
        ["actions/runs/5 ", `${queueRun},"conclusion":"failure","name":"${name}"}`],
        [`commits/${commit(2)}`, own],
        ["pulls/2 ", headOfPr2],
      ]);
    const green = '{"status":"completed","conclusion":"success"}';

    it("holds its PR when the entry ahead is green", () => {
      expect(ci(green)).toEqual([2]);
    });

    it("holds nobody when the entry ahead is not green, the PR has moved on, or the run may have deferred", () => {
      for (const conclusion of ["failure", "cancelled"])
        expect(ci(`{"status":"completed","conclusion":"${conclusion}"}`)).toEqual([]);
      expect(ci(green, commit(6))).toEqual([]);
      expect(ci(green, commit(5), "Test262 Sharded")).toEqual([]);
    });

    it("waits for the entry ahead, but not for ever", async () => {
      const running = { status: "in_progress", conclusion: null };
      const runs = [running, null, { status: "completed", conclusion: "success" }];
      expect(
        await predecessorPassed(
          () => runs.shift()!,
          async () => {},
        ),
      ).toBe(true);
      expect(
        await predecessorPassed(
          () => running,
          async () => {},
          3,
        ),
      ).toBe(false);
    });
  });

  it("writes an annotation GitHub keeps on one line", () => {
    expect(errorAnnotation("t", "a\n100%")).toBe("::error title=t::a%0A100%25");
  });
});
