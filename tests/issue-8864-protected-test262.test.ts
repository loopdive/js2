// #8864 — a test262 test that was ever green on the standalone IR path stays
// green: all numbered editions in the merge queue, the rest on main after the merge. The
// scopes, the ever-green list, what is judged a loss, who is charged, and the lane's workflow.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { EVER_GREEN_RULE_SHA } from "../scripts/lib/test262-timeout-watch.mjs";
import {
  type ScopeMeta,
  buildReport,
  everGreenRuleStatuses,
  gatedScope,
  protectedScope,
  readCurrentEdition,
  readScope,
  renderSummary,
  scopePaths,
} from "../scripts/test262-edition-scope.ts";
import { EVERGREEN_FILE, addPasses, collect } from "../scripts/test262-evergreen.ts";
import { incidents, renderIncident } from "../scripts/test262-post-merge-alarm.mjs";

const ES5 = "test/built-ins/Object/create/15.2.3.5-1-1.js";
const ES2015 = "test/built-ins/Map/constructor.js";
const ES2022_GREEN = "test/built-ins/Array/prototype/at/length.js";
const ES2022_RED = "test/built-ins/Array/prototype/at/name.js";
const DRAFT = "test/built-ins/Atomics/pause/name.js";
const INTL = "test/intl402/DateTimeFormat/name.js";
const PROPOSAL = "test/language/import/source.js";
const STAGING = "test/staging/sm/Array/example.js";
const UNCLASSIFIED = "test/built-ins/Object/unclassified.js";
const NUMBERED = [ES5, ES2015, ES2022_GREEN, ES2022_RED, DRAFT].sort();
const OTHER = [INTL, PROPOSAL, STAGING, UNCLASSIFIED].sort();

let root: string;
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "issue-8864-"));
  const yaml = {
    [ES5]: "es5id: 15.2.3.5-1-1",
    [ES2015]: "es6id: 23.1.1.1\nfeatures: [Map]",
    [ES2022_GREEN]: "features: [Array.prototype.at]",
    [ES2022_RED]: "features: [Array.prototype.at]",
    [DRAFT]: "features: [Atomics.pause]",
    [INTL]: "es5id: 15.2.3.5-1-1",
    [PROPOSAL]: "features: [source-phase-imports]",
    [STAGING]: "features: [Map]",
    [UNCLASSIFIED]: "esid: sec-example",
  };
  for (const [file, header] of Object.entries(yaml)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), `/*---\n${header}\n---*/\nassert(true);\n`);
  }
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("#8864 scopes", () => {
  const evergreen = new Set([ES5, ES2015, ES2022_GREEN, "test/removed-upstream.js"]);

  it("gates every numbered edition including the draft and keeps the site and protected scopes distinct", () => {
    const { gatedYear, gatedThrough } = readCurrentEdition();
    expect(gatedThrough).toBe("all");
    expect(scopePaths(root, readScope("gated"))).toEqual(NUMBERED);
    expect(readScope("gated").includes("future.js", 2099)).toBe(true);
    expect(scopePaths(root, readScope("current"))).toEqual([ES5]);
    expect(scopePaths(root, readScope("rest"))).toEqual(OTHER);
    expect(scopePaths(root, protectedScope(gatedYear, new Set([...evergreen, INTL])))).toEqual([INTL]);
  });

  it("can reproduce the previous boundary for a historical comparison", () => {
    expect(scopePaths(root, gatedScope("", 2015))).toEqual([ES2015, ES5].sort());
    expect(scopePaths(root, protectedScope(2015, evergreen))).toEqual([ES2022_GREEN]);
  });

  it("no ever-green test falls between the two", () => {
    for (const year of [5, 2015, 2022, readCurrentEdition().gatedYear]) {
      const covered = [...scopePaths(root, gatedScope("", year)), ...scopePaths(root, protectedScope(year, evergreen))];
      expect(covered, String(year)).toEqual(expect.arrayContaining([ES5, ES2015, ES2022_GREEN]));
    }
  });

  it("widening the gate keeps ES5 compared with the last ES5 run; narrowing it compares nothing", () => {
    const at = (gatedThrough?: string): ScopeMeta => ({
      scope: "edition",
      edition: "ES5",
      gatedThrough,
      sourceSha: "a",
      test262Sha: "t",
    });
    const compare = (before: ScopeMeta, now: ScopeMeta) =>
      buildReport({
        run: new Map([
          [ES5, "fail"],
          [ES2015, "fail"],
        ]),
        meta: now,
        paths: new Set([ES5, ES2015]),
        baseline: { statuses: new Map([[ES5, "pass"]]), meta: before },
      });
    const widened = compare(at(), at("ES2015"));
    expect(widened.diff).toMatchObject({ regressions: [{ file: ES5, now: "fail" }], unbaselined: 1 });
    expect(renderSummary(widened)).toContain("ES5 through ES2015");
    expect(compare(at("ES2015"), at("ES5")).baseline).toBeNull();
  });
});

describe("#10335 switching to all numbered editions", () => {
  function verdict(scope: "gated" | "protected", loss: string, history: string[], previous?: string[]) {
    const dir = mkdtempSync(join(root, "transition-"));
    const protectedRun = scope === "protected";
    const file = (name: string) => join(dir, name);
    const meta = {
      scope: "edition",
      edition: protectedRun ? "ever-green tests outside the merge queue" : "ES5",
      gatedThrough: protectedRun ? undefined : "all",
      sourceSha: "head",
      test262Sha: "pin",
    };
    const rows = (paths: string[], red?: string) =>
      paths.map((file) => JSON.stringify({ file, status: file === red ? "fail" : "pass" })).join("\n");
    writeFileSync(file("meta.json"), JSON.stringify(meta));
    writeFileSync(file("run.jsonl"), rows(protectedRun ? OTHER : NUMBERED, loss));
    writeFileSync(file(EVERGREEN_FILE), JSON.stringify({ files: history }));
    if (previous) {
      const before = { ...meta, sourceSha: "base", gatedThrough: protectedRun ? undefined : "ES2015" };
      writeFileSync(file("scope.json"), JSON.stringify(before));
      writeFileSync(file("results.jsonl"), rows(previous));
    }
    const result = spawnSync(
      process.execPath,
      [
        "--experimental-strip-types",
        "scripts/test262-edition-scope.ts",
        "report",
        "--editions",
        scope,
        "--test262",
        root,
        "--baseline-dir",
        dir,
        "--meta",
        file("meta.json"),
        "--results",
        file("run.jsonl"),
        "--summary",
        file("report.md"),
        "--json",
        file("report.json"),
      ],
      { encoding: "utf8", env: { ...process.env, TEST262_EVERGREEN_FILE: file(EVERGREEN_FILE) } },
    );
    return { ...result, report: () => JSON.parse(readFileSync(file("report.json"), "utf8")) };
  }

  it("compares the old gate and the added editions on the first run, even after expiry", () => {
    for (const previous of [[ES5, ES2015], undefined]) {
      const result = verdict("gated", DRAFT, previous ? [ES2022_GREEN, ES2022_RED, DRAFT] : NUMBERED, previous);
      expect(result.status, result.stderr).toBe(3);
      expect(result.stdout).toContain("all numbered ES editions");
      expect(result.report().historyRows).toBe(previous ? 3 : 5);
      expect(result.report().diff).toMatchObject({ unbaselined: 0, regressions: [{ file: DRAFT, now: "fail" }] });
    }
  });

  it("fails closed when the old scope and pass history leave a gap on the same pin", () => {
    const result = verdict("gated", DRAFT, [ES2022_GREEN, ES2022_RED], [ES5, ES2015]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Incomplete pass history for 1 gated tests");
  });

  it("removes only transferred files from the protected baseline and still catches an Intl loss", () => {
    const result = verdict("protected", INTL, [...NUMBERED, ...OTHER], [ES2022_GREEN, DRAFT, ...OTHER]);
    expect(result.status, result.stderr).toBe(3);
    expect(result.report().diff.regressions).toEqual([{ file: INTL, now: "fail" }]);
  });
});

describe("#8864 ever-green list", () => {
  const rows = (o: Record<string, string>) =>
    Object.entries(o)
      .map(([file, status]) => JSON.stringify({ file, status }))
      .join("\n");
  const run = (id: number, over = {}) => ({
    id,
    expired: false,
    created_at: `2026-12-${id}T00:00:00Z`,
    workflow_run: {
      id,
      head_branch: "main",
      head_repository_id: 1,
      repository_id: 1,
      ...over,
    },
  });

  /** GitHub with the given artifacts; `files` maps a run id to what its download holds. */
  function github(artifacts: Record<string, object[]>, files: Record<number, [string, string]>) {
    const downloads: number[] = [];
    const gh = (args: string[]) => {
      if (args[0] === "api")
        return JSON.stringify({
          artifacts: artifacts[/name=([\w-]+)/.exec(args[1])![1]] ?? [],
        });
      const id = Number(args[2]);
      downloads.push(id);
      const [name, content] = files[id];
      writeFileSync(join(args[args.indexOf("--dir") + 1], name), content);
      return "";
    };
    return { gh, downloads };
  }
  const FULL = "test262-ir-standalone-measurement";
  const PROTECTED = "test262-ir-standalone-protected-measurement";
  const quiet = () => {};

  it("is rebuilt from every full measurement of main, whatever failed later", () => {
    const { gh } = github(
      {
        [FULL]: [run(11), run(12), run(13, { head_branch: "x" }), run(14, { head_repository_id: 2 })],
      },
      {
        11: ["results.jsonl", rows({ a: "pass", b: "fail" })],
        12: ["results.jsonl", rows({ a: "fail", b: "pass" })],
      },
    );
    const list = collect("o/r", gh, quiet);
    expect(list.files).toEqual(["a", "b"]);
    expect(list.fullRuns.sort()).toEqual([11, 12]);
  });

  it("carries on from the newest protected measurement and reads only new full ones", () => {
    const previous = JSON.stringify({ fullRuns: [11], files: ["a"] });
    const { gh, downloads } = github(
      { [PROTECTED]: [run(15), run(20)], [FULL]: [run(11), run(19)] },
      {
        20: [EVERGREEN_FILE, previous],
        19: ["results.jsonl", rows({ c: "pass" })],
      },
    );
    expect(collect("o/r", gh, quiet)).toEqual({
      fullRuns: [11, 19],
      files: ["a", "c"],
    });
    expect(downloads).toEqual([20, 19]);
  });

  it("never forgets a test", () => {
    expect(addPasses({ fullRuns: [1], files: ["b"] }, ["a", "b"])).toEqual({
      fullRuns: [1],
      files: ["a", "b"],
    });
  });
});

describe("#8864 verdict and alarm", () => {
  const meta = (sourceSha: string): ScopeMeta => ({
    scope: "edition",
    edition: "protected",
    sourceSha,
    test262Sha: "t262",
  });
  const paths = new Set([ES2022_RED, ES2022_GREEN]);
  const evergreen = new Set([ES2022_GREEN]);
  const report = (run: Record<string, string>, before?: Record<string, string>) =>
    buildReport({
      run: new Map(Object.entries(run)),
      meta: meta("b".repeat(40)),
      paths,
      evergreen,
      baseline: {
        statuses: everGreenRuleStatuses(evergreen, before && new Map(Object.entries(before))),
        meta: meta(before ? "a".repeat(40) : EVER_GREEN_RULE_SHA),
      },
    });

  it("charges a new loss to the PRs since the last measurement; a test that never passed is no loss", () => {
    const r = report(
      { [ES2022_RED]: "fail", [ES2022_GREEN]: "fail" },
      { [ES2022_RED]: "fail", [ES2022_GREEN]: "pass" },
    );
    expect(r.diff!.regressions).toEqual([{ file: ES2022_GREEN, now: "fail" }]);
    const [incident] = incidents(r, "protected", [9001]);
    expect(incident).toMatchObject({ kind: "regression", prs: [9001] });
    const text = renderIncident({
      incident,
      lane: "protected",
      sha: "b",
      runUrl: "url",
      now: new Date(0),
      measuredOn: "main",
    });
    expect(text).toContain("1 protected test(s) stopped passing after this merge");
  });

  it("an old loss is listed on every run and charged to nobody again", () => {
    const r = report(
      { [ES2022_RED]: "pass", [ES2022_GREEN]: "fail" },
      { [ES2022_RED]: "pass", [ES2022_GREEN]: "fail" },
    );
    expect(incidents(r, "protected", [9001])).toEqual([]);
    expect(r.lostEvergreen).toEqual([{ file: ES2022_GREEN, now: "fail" }]);
    expect(renderSummary(r)).toContain("Passed once, do not pass now (old losses included): 1");
  });

  it("the first run reports what is already lost and labels no PR", () => {
    const r = report({ [ES2022_RED]: "fail", [ES2022_GREEN]: "fail" });
    expect(incidents(r, "protected", [9001])).toMatchObject([{ kind: "noBaseline", prs: [] }]);
  });
});

describe("#8864 workflow", () => {
  const read = (name: string) => readFileSync(`.github/workflows/${name}`, "utf8");
  const lane = read("test262-protected.yml");

  it("judges a row exactly as the merge queue's shards do", () => {
    const sharded = read("test262-sharded.yml");
    const queue = sharded.slice(
      sharded.indexOf("\n  test262-ir-measurement-shard:"),
      sharded.indexOf("\n  merge-ir-measurement:"),
    );
    for (const setting of [
      "TEST262_COMPILER_PATH: ir",
      "TEST262_ORACLE_MODE: honest",
      'VITEST_FORK_MAX_OLD_SPACE_SIZE: "1024"',
    ]) {
      expect(queue, setting).toContain(setting);
      expect(lane, setting).toContain(setting);
    }
    // scripts/test262-ir-pages-artifacts.test.mjs exercises the plan with the queue events.
    const recheck = sharded.slice(sharded.indexOf("\n  merge-ir-measurement:"));
    for (const [setting, output, value] of [
      ["TEST262_WORKER_MAX_OLD_SPACE_SIZE", "worker_heap_mb", "1024"],
      ["TEST262_IT_TIMEOUT_MS", "callback_timeout_ms", "300000"],
    ]) {
      expect(queue).toContain(`${setting}: \${{ needs.compiler-path-measurement-plan.outputs.${output} }}`);
      expect(lane).toContain(`${setting}: "${value}"`);
      expect(recheck).toContain(`${setting}: "${value}"`);
    }
  });

  it("leaves the runners to the merge queue: one run at a time, eight shards, never on a PR", () => {
    expect(lane).toContain("cancel-in-progress: false");
    expect(lane).toContain("max-parallel: 8");
    expect(lane).not.toMatch(/^ {2}(pull_request|merge_group):/m);
  });

  it("only the alarm can write, and it installs and measures nothing", () => {
    const [measured, alarm] = lane.split("\n  alarm:\n");
    expect(measured).not.toMatch(/: write/);
    expect(alarm).toContain("pull-requests: write");
    expect(alarm).not.toMatch(/pnpm|vitest|test262-runner-setup/);
  });
});
