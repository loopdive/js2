// #10391 — a workflow that turns from green to red on main starts one Claude task.

import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { greenBefore, message, startTask } from "../scripts/main-red-alarm.mjs";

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

describe("#10391 the task", () => {
  const text = message(run(3, "failure", 10), ["build", "test"], run(1, "success", 0), REPO);

  it("is told the run, the jobs and the commits since the last green run", () => {
    expect(text).toContain(`https://github.com/${REPO}/actions/runs/3`);
    expect(text).toContain("build, test");
    expect(text).toContain(`https://github.com/${REPO}/compare/sha1...sha3`);
  });

  const answer = (status: number, body: object) => new Response(JSON.stringify(body), { status });
  const start = async (...answers: Response[]) => {
    const bodies: string[] = [];
    const request = async (_url: string, init: { body: string }) => {
      bodies.push(init.body);
      return answers.shift()!;
    };
    const link = await startTask({ id: "trig_1", token: "t", text }, { request, sleep: () => {} } as any);
    return { link, bodies };
  };

  it("starts once, and again after a server error", async () => {
    const started = answer(200, { claude_code_session_url: "https://claude.ai/code/session_1" });
    const { link, bodies } = await start(answer(503, {}), started);
    expect(link).toBe("https://claude.ai/code/session_1");
    expect(bodies).toEqual([JSON.stringify({ text }), JSON.stringify({ text })]);
  });

  it("fails loudly on a wrong token", async () => {
    await expect(start(answer(401, { error: "no" }))).rejects.toThrow("HTTP 401");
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
