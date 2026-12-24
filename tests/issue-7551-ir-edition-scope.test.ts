// #7551 — per-merge test262 scope: the current ES edition on the IR path.
// Exercises scripts/test262-edition-scope.ts on a fixture test262 tree (real
// frontmatter shapes, classified by the edition ratchet's own classifier) and
// through its CLI, including the exit codes the workflow gates on.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { readJobAnnotations, renderFailureLines } from "../scripts/auto-park-merge-group-failure.mjs";
import { DEFAULT_MAX_FLOOR_AGE_HOURS, floorAge } from "../scripts/check-baseline-floor-staleness.mjs";
import { GH_RETRY_DELAYS_SECONDS, ghWithRetry } from "../scripts/lib/gh-api-retry.mjs";
import { REGRESSION_ANNOTATION_TITLE } from "../scripts/lib/regression-annotation.mjs";
import {
  MISSING_STATUS,
  REGRESSION_EXIT_CODE,
  type ScopeMeta,
  addGatedRows,
  baselineCandidates,
  buildReport,
  candidateRejection,
  compareEditionRuns,
  editionScope,
  gatedScope,
  readCurrentEdition,
  readReclassified,
  regressionAnnotation,
  renderSummary,
  restScope,
  scopePaths,
} from "../scripts/test262-edition-scope.ts";
import { FULL_RUN_JOBS, isFullRun, lastFullRun } from "../scripts/test262-last-full-run.mjs";

const ES5_A = "test/built-ins/Object/create/15.2.3.5-1-1.js";
const ES5_B = "test/built-ins/Array/prototype/forEach/15.4.4.18-4-1.js";
const ES5_C = "test/language/statements/with/S12.10_A1.1_T1.js";
const ES2015 = "test/built-ins/Map/constructor.js";
const FIXTURE = "test/built-ins/Object/create/helper_FIXTURE.js";

const header = (yaml: string) => `/*---\n${yaml}\n---*/\n`;
let root: string;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "issue-7551-"));
  const files: Record<string, string> = {
    [ES5_A]: header("es5id: 15.2.3.5-1-1"),
    [ES5_B]: header("es5id: 15.4.4.18-4-1"),
    [ES5_C]: header("es5id: 12.10-0-1"),
    [ES2015]: header("es6id: 23.1.1.1\nfeatures: [Map]"),
    [FIXTURE]: header("es5id: 0"),
  };
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), body + "assert(true);\n");
  }
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const meta = (over: Partial<ScopeMeta> = {}): ScopeMeta => ({
  scope: "edition",
  edition: "ES5",
  sourceSha: "head",
  test262Sha: "t262",
  evalEngine: "quickjs",
  ...over,
});
const statuses = (rows: Record<string, string>) => new Map(Object.entries(rows));

describe("#7551 edition path list", () => {
  it("selects the edition's test files by the ratchet classifier, skipping fixtures", () => {
    expect(scopePaths(root, editionScope("", [5]))).toEqual([ES5_B, ES5_A, ES5_C].sort());
    expect(scopePaths(root, editionScope("", [2015]))).toEqual([ES2015]);
  });

  it("reads the committed current edition and refuses a non-edition", () => {
    const committed = readCurrentEdition();
    expect(committed.year).toBeGreaterThanOrEqual(5);
    expect(committed.chunks).toBeGreaterThan(0);
    const bad = join(root, "bad.json");
    for (const config of [
      { edition: "Proposals", chunks: 8 },
      { edition: "ES5", chunks: 0 },
      { edition: "ES2015", gatedThrough: "ES5", chunks: 8 },
    ]) {
      writeFileSync(bad, JSON.stringify(config));
      expect(() => readCurrentEdition(bad)).toThrow();
    }
  });
});

describe("#9061 a full run completed with the queue's measurement", () => {
  it("splits the corpus into the gated editions and the rest", () => {
    for (const year of [5, 2015]) {
      const halves = [gatedScope("", year), restScope(year)].flatMap((scope) => scopePaths(root, scope));
      expect(halves.sort()).toEqual(scopePaths(root, { label: "all", includes: () => true }));
    }
  });

  const row = (file: string) => ({ file, status: "pass" });
  const rest = { rows: [row(ES2015)], meta: meta({ scope: "full" }) };
  const gated = { rows: [row(ES5_A), row(ES5_B)], meta: meta({}), paths: new Set([ES5_A, ES5_B]) };

  it("adds the queue's rows of the same commit", () => {
    expect(addGatedRows(rest, gated)).toEqual([row(ES2015), row(ES5_A), row(ES5_B)]);
  });

  it("refuses another commit's rows, and rows that are not exactly the gated scope", () => {
    for (const bad of [
      { ...gated, meta: meta({ sourceSha: "other" }) },
      { ...gated, meta: meta({ evalEngine: "interpreter" }) },
      { ...gated, rows: [row(ES5_A)] },
      { ...gated, rows: [...gated.rows, row(ES2015)] },
      { ...gated, rows: [...gated.rows, row(ES5_A)] },
    ])
      expect(() => addGatedRows(rest, bad)).toThrow(/the queue's measurement/);
  });
});

describe("#7551 per-test comparison", () => {
  const paths = new Set([ES5_A, ES5_B, ES5_C]);
  const SAME = { sameTest262Revision: true, baselineCoversEdition: false };

  it("gates every pass -> not-pass, lists a first compile_timeout instead (#7537), and lists improvements", () => {
    const diff = compareEditionRuns(
      statuses({
        [ES5_A]: "compile_error",
        [ES5_B]: "pass",
        [ES5_C]: "compile_timeout",
        [ES2015]: "fail",
      }),
      statuses({
        [ES5_A]: "pass",
        [ES5_B]: "fail",
        [ES5_C]: "pass",
        [ES2015]: "pass",
      }),
      paths,
      SAME,
    );
    expect(diff.regressions).toEqual([{ file: ES5_A, now: "compile_error" }]);
    // #7537 (owner 2026-11-27): a first pass -> compile_timeout is listed and watched, not gated.
    expect(diff.timeouts).toEqual([ES5_C]);
    expect(diff.improvements).toEqual([ES5_B]);
    // ES2015 regressed too, but it is outside the edition.
    expect(diff.regressions.some((r) => r.file === ES2015)).toBe(false);
  });

  it("counts edition tests the baseline never ran instead of calling them regressions", () => {
    const diff = compareEditionRuns(statuses({ [ES5_A]: "fail" }), statuses({}), paths, SAME);
    expect(diff).toMatchObject({ regressions: [], unbaselined: 1 });
  });

  it("gates a baseline-passing test the run dropped, unless the test262 revision changed", () => {
    const run = statuses({ [ES5_A]: "pass" });
    const baseline = statuses({
      [ES5_A]: "pass",
      [ES5_B]: "pass",
      [ES5_C]: "fail",
    });
    expect(compareEditionRuns(run, baseline, paths, SAME)).toMatchObject({
      regressions: [{ file: ES5_B, now: MISSING_STATUS }],
      notComparable: [],
    });
    expect(
      compareEditionRuns(run, baseline, paths, {
        ...SAME,
        sameTest262Revision: false,
      }),
    ).toMatchObject({
      regressions: [],
      notComparable: [ES5_B],
    });
    const changed = buildReport({
      run,
      meta: meta(),
      paths,
      baseline: {
        statuses: baseline,
        meta: meta({ sourceSha: "base", test262Sha: "older" }),
      },
    });
    expect(changed.baseline?.test262Changed).toEqual({
      from: "older",
      to: "t262",
    });
    expect(renderSummary(changed)).toContain("Not comparable (test262 revision changed)");
  });

  it("an edition baseline remembers tests a narrowed classifier dropped from today's list", () => {
    // Today's list lost ES5_C (as if the classifier or the categories narrowed);
    // the run did not report it either.
    const narrowed = new Set([ES5_A, ES5_B]);
    const run = statuses({ [ES5_A]: "pass", [ES5_B]: "pass" });
    const baseline = statuses({
      [ES5_A]: "pass",
      [ES5_B]: "pass",
      [ES5_C]: "pass",
    });
    const covers = { sameTest262Revision: true, baselineCoversEdition: true };
    expect(compareEditionRuns(run, baseline, narrowed, covers).regressions).toEqual([
      { file: ES5_C, now: MISSING_STATUS },
    ]);
    expect(
      compareEditionRuns(run, baseline, narrowed, {
        ...covers,
        sameTest262Revision: false,
      }).notComparable,
    ).toEqual([ES5_C]);
    // Only an EDITION baseline can say so: a full-corpus one holds every edition's rows.
    expect(compareEditionRuns(run, baseline, narrowed, SAME).regressions).toEqual([]);
    // buildReport turns it on for an edition-scope baseline.
    const report = buildReport({
      run,
      meta: meta(),
      paths: narrowed,
      baseline: { statuses: baseline, meta: meta({ sourceSha: "base" }) },
    });
    expect(report.diff?.regressions).toEqual([{ file: ES5_C, now: MISSING_STATUS }]);
  });

  it("a deliberate reclassification passes only through the reviewed allow-list", () => {
    const narrowed = new Set([ES5_A, ES5_B]);
    const run = statuses({ [ES5_A]: "pass", [ES5_B]: "pass" });
    const baseline = {
      statuses: statuses({ [ES5_A]: "pass", [ES5_C]: "pass" }),
      meta: meta({ sourceSha: "base" }),
    };
    const report = buildReport({
      run,
      meta: meta(),
      paths: narrowed,
      baseline,
      reclassified: new Set([ES5_C]),
    });
    expect(report.diff).toMatchObject({
      regressions: [],
      reclassified: [ES5_C],
    });
    expect(renderSummary(report)).toContain("deliberately reclassified out of the edition");

    // The committed file parses; an entry without a reason is refused.
    expect(readReclassified()).toBeInstanceOf(Set);
    const bad = join(root, "reclassified-bad.json");
    writeFileSync(bad, JSON.stringify({ files: [{ file: ES5_C }] }));
    expect(() => readReclassified(bad)).toThrow(/reason/);
  });

  it("never reports 'no regressions' without a comparable baseline", () => {
    const run = statuses({ [ES5_A]: "fail" });
    const none = buildReport({ run, meta: meta(), paths });
    expect(none.diff).toBeUndefined();
    expect(renderSummary(none)).toContain("No baseline — not compared");
    expect(renderSummary(none)).not.toContain("Regressions (pass");
    expect(renderSummary(none)).toContain("Regressions cannot be ruled out");

    const baseline = {
      statuses: statuses({ [ES5_A]: "pass" }),
      meta: meta({ sourceSha: "base" }),
    };
    for (const other of [meta({ evalEngine: "interpreter", sourceSha: "base" }), meta({ edition: "ES2015" })]) {
      const report = buildReport({
        run,
        meta: meta(),
        paths,
        baseline: { ...baseline, meta: other },
      });
      expect(report.diff).toBeUndefined();
      expect(report.noBaselineReason).toMatch(/not comparable/);
    }
  });

  it("accepts a full-corpus baseline and lists the regression in the summary", () => {
    const report = buildReport({
      run: statuses({ [ES5_A]: "fail", [ES5_B]: "pass" }),
      meta: meta(),
      paths,
      baseline: {
        statuses: statuses({ [ES5_A]: "pass", [ES2015]: "pass" }),
        meta: meta({ scope: "full", edition: undefined, sourceSha: "weekly" }),
        distance: 3,
      },
    });
    expect(report.counts).toMatchObject({ pass: 1, fail: 1, total: 2 });
    expect(report.diff?.regressions).toHaveLength(1);
    const summary = renderSummary(report);
    expect(summary).toContain("Regressions (pass → not pass): 1");
    expect(summary).toContain(`\`${ES5_A}\` → fail`);
    expect(summary).toContain("3 first-parent commit(s) back");
  });
});

describe("#7551 baseline resolution", () => {
  const EDITION = "test262-ir-standalone-edition-measurement";
  const FULL = "test262-ir-standalone-measurement";
  const art = (id: number, sha: string, createdAt: string, name = EDITION) => ({
    id,
    name,
    runId: id,
    sha,
    createdAt,
  });

  it("ranks edition measurements ahead of full ones, even a newer full one on the same commit", () => {
    // The weekly full run lands on main tip X after X's own edition measurement.
    const found = baselineCandidates(
      ["x", "x-parent"],
      [
        art(1, "x", "2026-11-26T10:00:00Z", EDITION),
        art(2, "x", "2026-11-29T13:00:00Z", FULL),
        art(3, "x-parent", "2026-11-26T09:00:00Z", EDITION),
      ],
    );
    expect(found.map((c) => c.artifact.id)).toEqual([1, 3, 2]);
    // A full measurement serves only when the window has no edition one.
    expect(baselineCandidates(["x"], [art(2, "x", "2026-11-29T13:00:00Z", FULL)])[0]?.artifact.id).toBe(2);
  });

  it("orders candidates nearest first — the predecessor in the normal case", () => {
    const found = baselineCandidates(
      ["parent", "grandparent"],
      [art(1, "grandparent", "2026-11-26T01:00:00Z"), art(2, "parent", "2026-11-26T02:00:00Z")],
    );
    expect(found[0]).toEqual({
      artifact: art(2, "parent", "2026-11-26T02:00:00Z"),
      distance: 0,
    });
    expect(found.map((c) => c.artifact.id)).toEqual([2, 1]);
  });

  it("walks past commits without a measurement and puts the newest re-run of a commit first", () => {
    const found = baselineCandidates(
      ["docs-only", "parent"],
      [
        art(1, "parent", "2026-11-26T01:00:00Z"),
        art(3, "parent", "2026-11-26T03:00:00Z"),
        art(9, "unrelated", "2026-11-27T00:00:00Z"),
      ],
    );
    expect(found.map((c) => [c.artifact.id, c.distance])).toEqual([
      [3, 1],
      [1, 1],
    ]);
  });

  it("has no candidates when nothing on the lineage was measured", () => {
    expect(baselineCandidates(["a", "b"], [art(1, "elsewhere", "2026-11-26T00:00:00Z")])).toEqual([]);
  });

  it("rejects a non-comparable candidate, so the download step keeps walking", () => {
    const dir = (name: string, scope?: ScopeMeta) => {
      const d = join(root, `candidate-${name}`);
      mkdirSync(d, { recursive: true });
      writeFileSync(join(d, "results.jsonl"), "");
      if (scope) writeFileSync(join(d, "scope.json"), JSON.stringify(scope));
      return d;
    };
    expect(candidateRejection(dir("old"), meta())).toMatch(/predates scope\.json/);
    expect(candidateRejection(dir("engine", meta({ evalEngine: "interpreter" })), meta())).toMatch(/eval engine/);
    expect(candidateRejection(dir("edition", meta({ edition: "ES2015" })), meta())).toMatch(/measured ES2015/);
    expect(candidateRejection(dir("ok", meta({ sourceSha: "base" })), meta())).toBeNull();
    expect(candidateRejection(dir("full", meta({ scope: "full", edition: undefined })), meta())).toBeNull();
  });
});

describe("#7551 queue gate plumbing", () => {
  it("the park comment lists the regressed tests the edition report annotated", () => {
    const report = buildReport({
      run: statuses({ [ES5_A]: "fail", [ES5_B]: "compile_error" }),
      meta: meta(),
      paths: new Set([ES5_A, ES5_B]),
      baseline: {
        statuses: statuses({ [ES5_A]: "pass", [ES5_B]: "pass" }),
        meta: meta({ sourceSha: "base" }),
      },
    });
    const line = regressionAnnotation(report);
    const match = /^::error title=([^:]+)::(.*)$/.exec(line);
    expect(match).not.toBeNull();
    // What GitHub stores: the workflow-command data, percent-decoded.
    const annotation = {
      title: match![1],
      message: match![2]!.replace(/%0A/g, "\n").replace(/%0D/g, "\r").replace(/%25/g, "%"),
    };
    expect(annotation.title).toBe(REGRESSION_ANNOTATION_TITLE);
    const { regressionNotes } = readJobAnnotations([annotation]);
    const comment = renderFailureLines([
      {
        job: "merge complete IR standalone measurement",
        url: null,
        failedSteps: ["Fail on an edition regression (#7551)"],
        notes: regressionNotes,
      },
    ]);
    expect(comment).toContain(`  - ${ES5_A} -> fail`);
    expect(comment).toContain(`  - ${ES5_B} -> compile_error`);
  });

  it("'the last green full run' is a schedule OR full_run dispatch run whose full-run jobs both succeeded", () => {
    const job = (name: string, conclusion = "success") => ({
      name,
      conclusion,
    });
    const full = FULL_RUN_JOBS.map((n) => job(n));
    expect(isFullRun(full)).toBe(true);
    // A legacy-only or IR-only run is not a full run.
    expect(isFullRun([job(FULL_RUN_JOBS[0]!)])).toBe(false);
    expect(isFullRun([job(FULL_RUN_JOBS[0]!), job(FULL_RUN_JOBS[1]!, "skipped")])).toBe(false);

    const runs: Record<string, object[]> = {
      schedule: [
        {
          id: 1,
          head_sha: "weekly",
          html_url: "u1",
          created_at: "2026-11-22T11:00:00Z",
        },
      ],
      workflow_dispatch: [
        {
          id: 2,
          head_sha: "release",
          html_url: "u2",
          created_at: "2026-11-25T15:00:00Z",
        },
        {
          id: 3,
          head_sha: "ir-only",
          html_url: "u3",
          created_at: "2026-11-26T15:00:00Z",
        },
      ],
    };
    const jobsOf: Record<number, object[]> = {
      1: full,
      2: full,
      3: [job(FULL_RUN_JOBS[1]!)],
    };
    const gh = (args: string[]) => {
      const event = /event=(\w+)/.exec(args[1]!)?.[1];
      if (event) return JSON.stringify({ workflow_runs: runs[event] });
      const id = Number(/runs\/(\d+)\/jobs/.exec(args[2]!)?.[1]);
      return jobsOf[id]!.map((j) => JSON.stringify(j)).join("\n");
    };
    // The green release dispatch (newer than the weekly run) shortens the range;
    // the even newer IR-only dispatch does not count.
    expect(lastFullRun("o/r", gh)).toEqual({
      sha: "release",
      url: "u2",
      createdAt: "2026-11-25T15:00:00Z",
    });
  });

  // Kept outside the files a gate rollback restores, so the owner's
  // no-auto-heal decision (2026-11-26) survives a rollback of the gate.
  it("the staleness alert only alerts: nothing in it dispatches a baseline refresh", () => {
    const code = readFileSync(join(process.cwd(), ".github/workflows/baseline-floor-staleness-alert.yml"), "utf-8")
      .split("\n")
      .filter((line) => !/^\s*#/.test(line))
      .join("\n");
    // No dispatch call (the messages may still NAME the manual lever).
    // A `gh workflow run` that EXECUTES (starts a command line, or follows && / ||);
    // the messages may quote the manual command inside echo strings.
    expect(code).not.toMatch(/(?:^\s*|&&\s*|\|\|\s*)gh workflow run|actions\/workflows\/[^"]*\/dispatches/m);
    // Without actions:write it could not dispatch even if a step tried.
    expect(code).not.toMatch(/actions:\s*write/);
    // Still fails loudly on a breach.
    expect(code).toMatch(/if: steps\.staleness\.outputs\.breach == 'true'[\s\S]*?exit 1/);
  });

  it("the floor goes stale by age, after a missed daily promotion (#7537), not by merge count", () => {
    const now = Date.parse("2026-11-27T12:00:00Z");
    expect(DEFAULT_MAX_FLOOR_AGE_HOURS).toBe(48);
    expect(floorAge("2026-11-25T00:00:00Z", now, DEFAULT_MAX_FLOOR_AGE_HOURS, 1)).toEqual({
      ageHours: 60,
      breach: true,
    });
    // (#9060) Nothing to measure since: the daily run skipped itself, so no age is a missed promotion.
    expect(floorAge("2026-11-25T00:00:00Z", now, DEFAULT_MAX_FLOOR_AGE_HOURS, 0)?.breach).toBe(false);
    // A healthy floor: the latest measured start delay plus run time, ~38 h.
    expect(floorAge("2026-11-25T22:00:00Z", now, DEFAULT_MAX_FLOOR_AGE_HOURS, 1)).toEqual({
      ageHours: 38,
      breach: false,
    });
    // No usable timestamp is "undetermined", never a false breach.
    expect(floorAge(null, now, DEFAULT_MAX_FLOOR_AGE_HOURS, 1)).toBeNull();
    expect(floorAge("not a date", now, DEFAULT_MAX_FLOOR_AGE_HOURS, 1)).toBeNull();
  });
});

describe("#7551 gh calls survive one transient GitHub error", () => {
  const failure = (stderr: string) => Object.assign(new Error("Command failed: gh api x"), { stderr });
  const scripted = (outcomes: (string | Error)[]) => {
    const calls: string[][] = [];
    const exec = (_: string, args: string[]) => {
      calls.push(args);
      const next = outcomes.shift();
      if (next instanceof Error) throw next;
      return next!;
    };
    return { calls, exec };
  };

  it("retries an HTTP 5xx or a network failure with backoff, then returns the success", () => {
    const { calls, exec } = scripted([
      failure("HTTP 502: Bad Gateway"),
      failure("read: connection reset by peer"),
      failure("stream error: stream ID 1; CANCEL; received from peer"),
      "ok",
    ]);
    const slept: number[] = [];
    expect(
      ghWithRetry(["api", "x"], {
        exec,
        sleep: (s: number) => slept.push(s),
        log: () => {},
      }),
    ).toBe("ok");
    expect(calls).toHaveLength(4);
    expect(slept).toEqual(GH_RETRY_DELAYS_SECONDS);
  });

  it("fails at once on an HTTP 4xx, and after the last retry on a persistent 5xx", () => {
    const notFound = scripted([failure("HTTP 404: Not Found"), "never"]);
    expect(() =>
      ghWithRetry(["api", "x"], {
        exec: notFound.exec,
        sleep: () => {},
        log: () => {},
      }),
    ).toThrow(/gh api/);
    expect(notFound.calls).toHaveLength(1);

    const down = scripted(Array.from({ length: 10 }, () => failure("HTTP 503")));
    expect(() =>
      ghWithRetry(["api", "x"], {
        exec: down.exec,
        sleep: () => {},
        log: () => {},
      }),
    ).toThrow();
    expect(down.calls).toHaveLength(GH_RETRY_DELAYS_SECONDS.length + 1);
  });

  it("retries a failed artifact download and clears its half-written --dir first", () => {
    const blob = failure('error downloading x: Get "https://blob/x.zip": unexpected EOF');
    const { calls, exec } = scripted([blob, "done"]);
    const cleaned: string[] = [];
    const args = ["run", "download", "42", "--name", "a", "--dir", "dest"];
    expect(
      ghWithRetry(args, {
        exec,
        sleep: () => {},
        log: () => {},
        clean: (d: string) => cleaned.push(d),
      }),
    ).toBe("done");
    expect(calls).toHaveLength(2);
    expect(cleaned).toEqual(["dest"]);
  });
});

describe("#7551 report CLI exit codes", () => {
  const cli = (args: string[]) =>
    spawnSync(process.execPath, ["--experimental-strip-types", "scripts/test262-edition-scope.ts", ...args], {
      encoding: "utf-8",
    });
  const write = (dir: string, rows: Record<string, string>, m: ScopeMeta) => {
    mkdirSync(dir, { recursive: true });
    const lines = Object.entries(rows).map(([file, status]) => JSON.stringify({ file, status }));
    writeFileSync(join(dir, "results.jsonl"), lines.join("\n") + "\n");
    writeFileSync(join(dir, "scope.json"), JSON.stringify(m));
  };
  const report = (run: string, baselineDir: string) =>
    cli([
      "report",
      ...["--results", join(run, "results.jsonl"), "--meta", join(run, "scope.json"), "--test262", root],
      ...["--baseline-dir", baselineDir, "--summary", join(run, "s.md"), "--json", join(run, "r.json")],
    ]);

  it("fails on a regression, passes on an unchanged run, and passes loudly without a baseline", () => {
    const base = join(root, "cli-base");
    const run = join(root, "cli-run");
    const same = join(root, "cli-same");
    write(base, { [ES5_A]: "pass", [ES5_B]: "fail" }, meta({ sourceSha: "base" }));
    write(run, { [ES5_A]: "fail", [ES5_B]: "fail" }, meta());
    write(same, { [ES5_A]: "pass", [ES5_B]: "pass" }, meta());

    const regressed = report(run, base);
    expect(regressed.status).toBe(REGRESSION_EXIT_CODE);
    expect(readFileSync(join(run, "s.md"), "utf-8")).toContain(ES5_A);
    expect(existsSync(join(run, "r.json"))).toBe(true);

    expect(report(same, base).status).toBe(0);
    expect(readFileSync(join(same, "s.md"), "utf-8")).toContain("Improvements (not pass → pass): 1");

    const missing = report(run, join(root, "absent"));
    expect(missing.status).toBe(0);
    expect(readFileSync(join(run, "s.md"), "utf-8")).toContain("No baseline — not compared");
  });

  it("a crash (truncated baseline JSONL) exits neither 0 nor the regression code, and writes no report", () => {
    const base = join(root, "cli-truncated");
    const run = join(root, "cli-crash");
    write(base, { [ES5_A]: "pass" }, meta({ sourceSha: "base" }));
    writeFileSync(join(base, "results.jsonl"), '{"file":"test/a.js","status":"pa');
    write(run, { [ES5_A]: "fail" }, meta());
    const crashed = report(run, base);
    expect([0, REGRESSION_EXIT_CODE]).not.toContain(crashed.status);
    expect(existsSync(join(run, "r.json"))).toBe(false);
  });
});
