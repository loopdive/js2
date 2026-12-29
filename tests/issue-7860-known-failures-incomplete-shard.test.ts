// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7860: a root-suite shard that hit its CI step timeout uploaded no partial and the job still passed, so its files
// went unscored without a red check. The gate now writes the partial as it goes, stops at a deadline below the step
// timeout, marks a partial that did not score its whole slice incomplete, and fails a run that cannot be scored even
// in seed mode.

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  makeToRel,
  mergeKnownPartials,
  runFiles,
  scoreKnownFailures,
  shardSlice,
  SUITES,
} from "../scripts/known-failures-gate.mjs";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");
const GATE = join(REPO, "scripts", "known-failures-gate.mjs");
const SHA = "b".repeat(40);
const A = "tests/issue-1-a.test.ts";
const B = "tests/issue-2-b.test.ts";

function partial(shard: string, files: string[], extra: { complete?: boolean; expected?: string[] } = {}) {
  return {
    format: "known-failures/1",
    suite: "issue-tests",
    sha: SHA,
    shard,
    failing: [],
    passing: files.map((f) => `${f} :: passes`),
    files,
    fileFailures: [],
    unexplained: [],
    ...(extra.complete === undefined ? {} : { complete: extra.complete }),
    expected: extra.expected ?? files,
    unexpectedPasses: [],
    flakes: [],
  };
}

const IMPORTED_AT = Date.now();
const tmpDirs: string[] = [];

/** A vitest root whose `globalSetup` never returns once `hangWhen` exists: vitest then starts no test file. */
function brokenRunnerRoot(files: Record<string, string>, hangWhen = ""): string {
  const root = mkdtempSync(join(tmpdir(), "kf-broken-"));
  tmpDirs.push(root);
  symlinkSync(join(REPO, "node_modules"), join(root, "node_modules"), "dir");
  writeFileSync(
    join(root, "vitest.config.mjs"),
    'export default { test: { include: ["**/*.test.{js,ts}"], pool: "forks", globalSetup: ["./hang-setup.mjs"] } };\n',
  );
  const guard = hangWhen ? `if (!existsSync(${JSON.stringify(hangWhen)})) return;\n  ` : "";
  writeFileSync(
    join(root, "hang-setup.mjs"),
    `import { existsSync } from "node:fs";\nexport default () => {\n  ${guard}for (;;) {}\n};\n`,
  );
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), body);
  }
  return root;
}
afterEach(() => {
  while (tmpDirs.length) rmSync(tmpDirs.pop()!, { recursive: true, force: true });
});

function fakeRepo(): string {
  const root = mkdtempSync(join(tmpdir(), "kf-7860-"));
  tmpDirs.push(root);
  for (const f of [A, B]) {
    mkdirSync(dirname(join(root, f)), { recursive: true });
    writeFileSync(join(root, f), "// fixture\n");
  }
  return root;
}

function gate(root: string, env: Record<string, string>) {
  const clean: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env))
    if (!k.startsWith("GIT_") && !["SHARD", "KNOWN_FAILURES_BASELINE", "KNOWN_FAILURES_ONLY"].includes(k)) clean[k] = v;
  const r = spawnSync(process.execPath, [GATE, "--suite", "issue-tests"], {
    cwd: root,
    encoding: "utf8",
    env: { ...clean, KNOWN_FAILURES_ROOT: root, GITHUB_SHA: SHA, ...env },
  });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

describe("#7860 incomplete root-suite shards", () => {
  it("seed mode fails a merged run that lost a shard partial, instead of passing it silently", () => {
    const root = fakeRepo();
    const dir = join(root, "partials");
    mkdirSync(dir);
    writeFileSync(join(dir, "p1.json"), JSON.stringify(partial("1/2", [A])));
    const r = gate(root, { MERGE_PARTIALS_DIR: dir });
    expect(r.out).toContain("SEED MODE");
    expect(r.out).toContain(`RUN FAILURE: ${B} — on disk but absent from the report (never run)`);
    expect(r.status).toBe(1);
  });

  it("seed mode still passes a complete run", () => {
    const m = mergeKnownPartials([partial("1/2", [A]), partial("2/2", [B])], "issue-tests");
    expect(scoreKnownFailures(m.summary, { known: null, expected: m.expected, diskFiles: [A, B] }).ok).toBe(true);
  });

  it("reports a partial written before its shard finished as a run failure", () => {
    const m = mergeKnownPartials(
      [partial("1/2", [A], { complete: false, expected: [A] }), partial("2/2", [B])],
      "issue-tests",
    );
    expect(m.summary.unexplained).toContain("partial for shard 1/2 is incomplete: the shard stopped early");
    expect(scoreKnownFailures(m.summary, { known: null, expected: m.expected, diskFiles: [A, B] }).ok).toBe(false);
  });

  it("a shard whose step timeout leaves no time before the deadline runs nothing, still writes its partial, and marks it incomplete", () => {
    const root = fakeRepo();
    const out = join(root, "partial.json");
    const r = gate(root, { SHARD: "1/1", PARTIAL_OUT: out, KNOWN_FAILURES_STEP_TIMEOUT_MIN: "1" });
    expect(r.out).toContain("passed its deadline; 2 file(s) not run");
    const written = JSON.parse(readFileSync(out, "utf8"));
    expect(written).toMatchObject({ shard: "1/1", complete: false, files: [], expected: [A, B] });
    expect(r.out).toContain(`RUN FAILURE: ${A} — expected by its shard but absent from the report`);
    expect(r.status).toBe(1);
  });

  it("partitions every root file once and rejects the loss of the last matrix job", () => {
    const workflow = readFileSync(join(REPO, ".github/workflows/root-suite.yml"), "utf8");
    const jobs: number[] = JSON.parse(workflow.match(/shard: (\[[^\n]+\])/)![1]!);
    expect(workflow).toContain("SHARD: ${{ matrix.shard }}/${{ strategy.job-total }}");
    const files = SUITES["issue-tests"].list(REPO);
    expect(files).toContain("tests/issue-7860-known-failures-incomplete-shard.test.ts");
    // The slowest job of run 52385377036 finished 332 out of 6,222. One 30-minute batch managed 85.
    expect(Math.ceil(6222 / jobs.length)).toBeLessThan(332);
    expect(Number(workflow.match(/KNOWN_FAILURES_BATCH: "(\d+)"/)?.[1])).toBeLessThan(85);
    const reports = jobs.map((job) => {
      const shard = `${job}/${jobs.length}`;
      const slice = shardSlice(files, shard);
      return partial(shard, slice);
    });
    expect(reports.flatMap(({ files }) => files).sort()).toEqual(files);
    function scored(parts: typeof reports) {
      const { summary, expected } = mergeKnownPartials(parts, "issue-tests");
      return scoreKnownFailures(summary, { known: null, diskFiles: files, expected }).ok;
    }
    expect(scored(reports)).toBe(true);
    expect(scored(reports.slice(0, -1))).toBe(false);
  });

  // Every workflow step that runs root test files: [workflow, shard job key, next job key, step name, next step name].
  it.each([
    [
      "root-suite.yml",
      "issue-tests-shard",
      "issue-tests-gate",
      "Run and gate root-suite shard",
      "Upload shard partial",
    ],
    ["issue-tests.yml", "shard", "gate", "Run root-suite shard", "Upload partial result"],
  ])(
    "%s's shard step takes its timeout from the variable the gate derives its deadline from",
    (file, job, next, step, after) => {
      const workflow = readFileSync(join(REPO, ".github", "workflows", file), "utf8");
      const jobText = workflow.slice(workflow.indexOf(`\n  ${job}:\n`), workflow.indexOf(`\n  ${next}:\n`));
      expect(jobText).toMatch(/\n {6}KNOWN_FAILURES_STEP_TIMEOUT_MIN: "\d+"\n/);
      const stepText = jobText.slice(jobText.indexOf(`- name: ${step}`), jobText.indexOf(`- name: ${after}`));
      expect(stepText).toContain("timeout-minutes: ${{ fromJSON(env.KNOWN_FAILURES_STEP_TIMEOUT_MIN) }}");
      expect(stepText).not.toMatch(/KNOWN_FAILURES_(DEADLINE|STEP_TIMEOUT)_MIN:/);
    },
  );

  it("issue-tests-gate records every file its shard did not run as a run error, so the merge cannot bank it", () => {
    const out = join(fakeRepo(), "partial.json");
    const clean: NodeJS.ProcessEnv = {};
    for (const [k, v] of Object.entries(process.env)) if (!k.startsWith("GIT_")) clean[k] = v;
    const r = spawnSync(process.execPath, [join(REPO, "scripts", "issue-tests-gate.mjs")], {
      cwd: REPO,
      encoding: "utf8",
      env: { ...clean, SHARD: "12/12", PARTIAL_OUT: out, KNOWN_FAILURES_STEP_TIMEOUT_MIN: "1" },
    });
    expect(r.status, `${r.stdout}${r.stderr}`).toBe(0);
    const partial = JSON.parse(readFileSync(out, "utf8"));
    // Red `<not-run>` ids keep the gap visible; the run errors stop the merge from banking it as known failures.
    expect(partial.passing).toEqual([]);
    expect(partial.failing.length).toBeGreaterThan(0);
    for (const id of partial.failing) expect(id).toMatch(/ :: <not-run>$/);
    expect(partial.runIntegrityErrors).toHaveLength(partial.failing.length);
    for (const error of partial.runIntegrityErrors) expect(error).toMatch(/^tests\/\S+\.test\.ts: not run$/);
  });

  it("scores a file that hangs when run alone red with reason timeout, and still runs the rest", async () => {
    const root = mkdtempSync(join(tmpdir(), "kf-7860-hang-"));
    tmpDirs.push(root);
    symlinkSync(join(REPO, "node_modules"), join(root, "node_modules"), "dir");
    writeFileSync(
      join(root, "vitest.config.mjs"),
      'export default { test: { include: ["*.test.js"], pool: "forks" } };\n',
    );
    writeFileSync(
      join(root, "hang.test.js"),
      'import {it} from "vitest";\nit("hangs", () => { for (;;) {} }, 600_000);\n',
    );
    writeFileSync(join(root, "ok.test.js"), 'import {it,expect} from "vitest";\nit("ok", () => expect(1).toBe(1));\n');
    // (#7876) Wide enough that a slow vitest start on a loaded box cannot time out the passing ok.test.js.
    vi.stubEnv("KNOWN_FAILURES_SERIAL_FILE_TIMEOUT_SEC", "20");
    try {
      const results = await runFiles(root, makeToRel(root), ["hang.test.js", "ok.test.js"], {
        label: "hang",
        serial: true,
      });
      expect(results.get("hang.test.js")?.crash).toMatch(/^timeout: did not finish within 20 s when run alone$/);
      expect(results.get("ok.test.js")?.entry?.status).toBe("passed");
    } finally {
      vi.unstubAllEnvs();
    }
  }, 120_000);

  it("stops the serial re-runs when the runner itself starts nothing, instead of spending the cap on every file", async () => {
    const files = ["a.test.js", "b.test.js", "c.test.js"];
    const root = brokenRunnerRoot(
      Object.fromEntries(files.map((f) => [f, 'import {it} from "vitest";\nit("x", () => {});\n'])),
    );
    const capSec = 6;
    vi.stubEnv("KNOWN_FAILURES_SERIAL_FILE_TIMEOUT_SEC", String(capSec));
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const t0 = Date.now();
      const results = await runFiles(root, makeToRel(root), files, { label: "broken", serial: true });
      expect(results.size).toBe(0);
      expect(errors.mock.calls.flat().join("\n")).toMatch(
        /started nothing in 6 s; stopping, 3 file\(s\) left unscored/,
      );
      // One invocation, not one per file.
      expect(Date.now() - t0).toBeLessThan(2 * capSec * 1000);
    } finally {
      errors.mockRestore();
      vi.unstubAllEnvs();
    }
  }, 120_000);

  it("blames the deadline, not the runner, when the deadline ends the last serial re-run, which started nothing", async () => {
    const files = ["a.test.js"];
    const root = brokenRunnerRoot(
      Object.fromEntries(files.map((f) => [f, 'import {it} from "vitest";\nit("x", () => {});\n'])),
    );
    // (#7894) The deadline falls ~3 s from now (the gate counts from its import), well before the 60 s cap.
    const stepMin = 15 + (Date.now() - IMPORTED_AT + 3000) / 60_000;
    vi.stubEnv("KNOWN_FAILURES_STEP_TIMEOUT_MIN", String(stepMin));
    vi.stubEnv("KNOWN_FAILURES_SERIAL_FILE_TIMEOUT_SEC", "60");
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const results = await runFiles(root, makeToRel(root), files, { label: "late", serial: true });
      const log = errors.mock.calls.flat().join("\n");
      expect(results.size).toBe(0);
      expect(log).not.toMatch(/started nothing/);
      expect(log).toMatch(/late passed its deadline; 1 file\(s\) not run/);
    } finally {
      errors.mockRestore();
      vi.unstubAllEnvs();
    }
  }, 120_000);

  it("fails the run when the confirm re-run cannot confirm a status change, instead of keeping the first run's", () => {
    const marker = join(tmpdir(), `kf-7894-${process.pid}-${Date.now()}`);
    const file = "tests/issue-1-a.test.ts";
    // Known red in the baseline, green in the first run; the run writes the marker, so the confirm re-run's runner hangs.
    const root = brokenRunnerRoot(
      {
        [file]: `import {it} from "vitest";\nimport {writeFileSync} from "node:fs";\nit("x", () => writeFileSync(${JSON.stringify(marker)}, ""));\n`,
      },
      marker,
    );
    tmpDirs.push(marker);
    const baseline = join(root, "baseline.json");
    writeFileSync(baseline, JSON.stringify({ suite: "issue-tests", measuredAt: SHA, knownFailures: [file] }));
    const out = join(root, "partial.json");
    const r = gate(root, {
      KNOWN_FAILURES_BASELINE: baseline,
      KNOWN_FAILURES_SERIAL_FILE_TIMEOUT_SEC: "6",
      SHARD: "1/1",
      PARTIAL_OUT: out,
    });
    expect(r.out).toMatch(/confirm re-run produced no result for 1 changed file\(s\): tests\/issue-1-a\.test\.ts/);
    expect(r.status).toBe(2);
    // The first pass wrote a complete partial; the bank must not take its unconfirmed green.
    const written = JSON.parse(readFileSync(out, "utf8"));
    expect(written.complete).toBe(false);
    expect(JSON.stringify(written.passing)).not.toContain(file);
  }, 120_000);

  it("keeps a known-red file past the confirm cap at its baseline status instead of banking one run's green", () => {
    const root = mkdtempSync(join(tmpdir(), "kf-7894-cap-"));
    tmpDirs.push(root);
    symlinkSync(join(REPO, "node_modules"), join(root, "node_modules"), "dir");
    writeFileSync(
      join(root, "vitest.config.mjs"),
      'export default { test: { include: ["**/*.test.ts"], pool: "forks" } };\n',
    );
    const files = ["tests/issue-1-a.test.ts", "tests/issue-2-b.test.ts"];
    mkdirSync(join(root, "tests"));
    for (const file of files) writeFileSync(join(root, file), 'import {it} from "vitest";\nit("x", () => {});\n');
    const baseline = join(root, "baseline.json");
    writeFileSync(baseline, JSON.stringify({ suite: "issue-tests", measuredAt: SHA, knownFailures: files }));
    const out = join(root, "partial.json");
    const r = gate(root, {
      KNOWN_FAILURES_BASELINE: baseline,
      KNOWN_FAILURES_CONFIRM_MAX: "1",
      SHARD: "1/1",
      PARTIAL_OUT: out,
    });
    expect(r.out).toMatch(/0 new red and 2 fixed candidate\(s\); confirming 1 of each/);
    const written = JSON.parse(readFileSync(out, "utf8"));
    // One fix is confirmed alone; the other, past the cap, stays red with the reason.
    expect(written.fileFailures).toEqual([
      {
        file: expect.stringMatching(/^tests\/issue-[12]-[ab]\.test\.ts$/),
        reason: "not confirmed alone (over 1 candidates)",
      },
    ]);
    expect(written.passing).toHaveLength(1);
  }, 120_000);
});
