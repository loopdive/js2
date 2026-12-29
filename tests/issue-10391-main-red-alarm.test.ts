// #10391 — a workflow that turns from green to red on main tells the subscribed session once.

import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { greenBefore, message, newlyRed } from "../scripts/main-red-alarm.mjs";

const WORKFLOWS = resolve(import.meta.dirname, "../.github/workflows");
const REPO = "loopdive/js2";

/** A run of commit `n` that finished `minutes` after the start of the test's day. */
const run = (n: number, conclusion: string, minutes: number, event = "push") => ({
  id: n,
  run_number: n,
  conclusion,
  event,
  updated_at: new Date(Date.UTC(2026, 11, 28, 0, minutes)).toISOString(),
  html_url: `https://github.com/${REPO}/actions/runs/${n}`,
  head_sha: `sha${n}`,
  name: "CI",
});

const alarms = (runs: ReturnType<typeof run>[]) =>
  runs
    .filter((r) => r.conclusion !== "success" && r.conclusion !== "cancelled" && greenBefore(r, runs))
    .map((r) => r.id);

describe("#10391 when main turned red", () => {
  it("raises one alarm for a row of red runs, across cancelled ones", () => {
    const runs = [
      run(1, "success", 0),
      run(2, "cancelled", 5),
      run(3, "failure", 10),
      run(4, "timed_out", 20),
      run(5, "failure", 400),
    ];
    expect(alarms(runs)).toEqual([3]);
    expect(greenBefore(runs[2]!, runs)).toBe(runs[0]);
  });

  it("raises one alarm when two red runs finish in the wrong order", () => {
    expect(alarms([run(1, "success", 0), run(3, "failure", 10), run(2, "failure", 20)])).toEqual([3]);
  });

  it("ignores a late red run of a commit that a green one has overtaken, and still hears the next", () => {
    const runs = [run(1, "success", 0), run(3, "success", 10), run(2, "failure", 20)];
    expect(alarms(runs)).toEqual([]);
    expect(alarms([...runs, run(4, "failure", 30)])).toEqual([4]);
  });

  it("stays quiet while a check flips, and speaks again after three hours without red", () => {
    const flips = [run(1, "success", 0), run(2, "failure", 10), run(3, "success", 20), run(4, "failure", 30)];
    expect(alarms(flips)).toEqual([2]);
    expect(alarms([...flips, run(5, "success", 40), run(6, "failure", 211)])).toEqual([2, 6]);
  });

  it("does not take a pull request from a branch named main for main", () => {
    expect(alarms([run(1, "success", 0, "pull_request"), run(2, "failure", 10)])).toEqual([]);
  });
});

describe("#10391 which job turned red", () => {
  const JOBS: Record<number, Record<string, string>> = {
    1: { tests: "failure", build: "success" },
    2: { tests: "skipped", build: "success" },
    3: { tests: "failure", build: "failure" },
    4: { tests: "failure", fresh: "failure" },
    5: {},
  };
  const jobsOf = ({ id }: { id: number }) =>
    Object.entries(JOBS[id]!).map(([name, conclusion]) => ({ name, conclusion }));
  const runs = [run(1, "failure", 0), run(2, "success", 300), run(3, "failure", 600)];

  it("does not take a green run that skipped the job for a green job", () => {
    expect(newlyRed(runs[2]!, runs, jobsOf).map(([name, green]) => [name, green?.id])).toEqual([["build", 2]]);
  });

  it("speaks of a job that never ran before", () => {
    const red = run(4, "failure", 900);
    expect(newlyRed(red, [...runs, red], jobsOf)).toEqual([["fresh", null]]);
  });

  it("judges a run without failed jobs as a whole", () => {
    const red = run(5, "startup_failure", 310);
    expect(newlyRed(red, [runs[1]!, red], jobsOf)).toEqual([["the run as a whole", runs[1]]]);
  });
});

describe("#10391 the comment", () => {
  const text = message(
    run(3, "failure", 10),
    [
      ["build", run(1, "success", 0)],
      ["fresh", null],
    ],
    REPO,
  );

  it("names the run, and for each job the commits since it was green", () => {
    expect(text).toContain(`https://github.com/${REPO}/actions/runs/3`);
    expect(text).toContain(`- build: last green in https://github.com/${REPO}/actions/runs/1, since then`);
    expect(text).toContain(`https://github.com/${REPO}/compare/sha1...sha3`);
    expect(text).toContain("- fresh: the last green run is not known");
  });
});

describe("#10391 the workflow", () => {
  it("names only workflows that exist, since GitHub ignores an unknown name silently", () => {
    const alarm = readFileSync(resolve(WORKFLOWS, "main-red-alarm.yml"), "utf8");
    const listed = /workflows:\n((?: {6}- .+\n)+)/.exec(alarm)![1]!.trim().split("\n");
    const names = readdirSync(WORKFLOWS).map(
      (file) => /^name: (.+)$/m.exec(readFileSync(resolve(WORKFLOWS, file), "utf8"))?.[1],
    );
    expect(listed.length).toBeGreaterThan(5);
    for (const line of listed) expect(names).toContain(line.replace(/^\s*- /, ""));
  });
});
