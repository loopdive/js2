// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Which changes make the merge queue run test262, and which steps carry the required verdict. */
import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(import.meta.url), "..", "..");
const WORKFLOW_PATH = resolve(ROOT, ".github/workflows/test262-sharded.yml");
const workflowText = readFileSync(WORKFLOW_PATH, "utf8");
const MATCHER = resolve(ROOT, "scripts/test262-paths-match.sh");

// Text slicing rather than a YAML parse: `yaml` is not a direct dependency and
// the rest of the workflow tests in this repo read the file as text too.

/** Text of one top-level job, from its `  <name>:` key to the next one. */
function job(name: string): string {
  const start = workflowText.indexOf(`\n  ${name}:\n`);
  expect(start, `job ${name} missing`).toBeGreaterThan(-1);
  const rest = workflowText.slice(start + 1);
  const next = rest.slice(1).search(/\n {2}[a-z][a-z0-9_-]*:\n/);
  return next === -1 ? rest : rest.slice(0, next + 1);
}

/** Text of one step within a job, from its `- name:` to the next step. */
function step(jobName: string, stepName: string): string {
  const jobText = job(jobName);
  const start = jobText.indexOf(`      - name: ${stepName}\n`);
  expect(start, `step "${stepName}" not found in job ${jobName}`).toBeGreaterThan(-1);
  const rest = jobText.slice(start);
  const next = rest.slice(1).indexOf("\n      - name: ");
  return next === -1 ? rest : rest.slice(0, next + 1);
}

/** The single-line `if:` condition of a step. */
function stepIf(jobName: string, stepName: string): string {
  const m = step(jobName, stepName).match(/\n {8}if: (.*)/);
  expect(m, `step "${stepName}" in ${jobName} has no single-line if:`).toBeTruthy();
  return (m as RegExpMatchArray)[1].trim();
}

/** A `KEY: value` entry from a job-level or step-level env block. */
function envEntry(text: string, key: string): string {
  const m = text.match(new RegExp(`\\n\\s*${key}: (.*)`));
  expect(m, `env ${key} not found`).toBeTruthy();
  return (m as RegExpMatchArray)[1].trim();
}

/**
 * Run the real `detect` step body against a synthetic merge_group diff.
 *
 * `mainTip` is what the base branch's tip resolves to (#6762). It defaults to
 * the group's own base (`"base"`): a group built directly on the base branch.
 * Any other value makes the group STACKED, and `stackDiff` is then what
 * `git diff <mainTip> <head>` prints. `mainTip: null` simulates a tip that
 * cannot be resolved.
 */
function runDetect(
  diff: string | null,
  { eventName = "merge_group", mainTip = "base" as string | null, stackDiff = null as string | null } = {},
) {
  const detectBody = step("changes", "Detect test262-relevant changes");
  const runIdx = detectBody.indexOf("\n        run: |\n");
  expect(runIdx, "detect step body missing").toBeGreaterThan(-1);
  const script = detectBody
    .slice(runIdx + "\n        run: |\n".length)
    .split("\n")
    .map((l) => (l.startsWith("          ") ? l.slice(10) : l))
    .join("\n");

  const dir = mkdtempSync(join(tmpdir(), "detect-"));
  const scriptPath = join(dir, "detect.sh");
  const outPath = join(dir, "github_output");
  const binDir = join(dir, "bin");
  mkdirSync(binDir);
  writeFileSync(scriptPath, script);
  writeFileSync(outPath, "");
  // Stub `git` so the step sees exactly the diff under test. `diff === null`
  // simulates a failing `git diff` (the fail-safe path). A diff FROM the
  // stacked main tip (#6762) prints `stackDiff` instead (`null` fails it);
  // `rev-parse` answers the main tip, failing when it is unresolvable.
  writeFileSync(
    join(binDir, "git"),
    [
      "#!/bin/bash",
      'case "$1" in',
      "  diff)",
      '    if [ "$3" = "$SYNTH_MAIN_TIP" ] && [ "$SYNTH_MAIN_TIP" != "base" ]; then',
      '      [ "$SYNTH_STACK_FAIL" = "1" ] && exit 128; printf \'%s\\n\' "$SYNTH_STACK_DIFF"; exit 0',
      "    fi",
      '    [ "$SYNTH_FAIL" = "1" ] && exit 128; printf \'%s\\n\' "$SYNTH_DIFF"; exit 0;;',
      '  rev-parse) [ -n "$SYNTH_MAIN_TIP" ] || exit 128; printf \'%s\\n\' "$SYNTH_MAIN_TIP"; exit 0;;',
      "  *) exit 0;;",
      "esac",
      "",
    ].join("\n"),
    { mode: 0o755 },
  );

  try {
    execFileSync("bash", [scriptPath], {
      encoding: "utf8",
      stdio: "ignore",
      cwd: ROOT,
      env: {
        ...process.env,
        PATH: `${binDir}:${process.env.PATH}`,
        GITHUB_OUTPUT: outPath,
        EVENT_NAME: eventName,
        MG_BASE_SHA: "base",
        MG_HEAD_SHA: "head",
        MG_BASE_REF: "refs/heads/main",
        SYNTH_DIFF: diff ?? "",
        SYNTH_FAIL: diff === null ? "1" : "0",
        SYNTH_MAIN_TIP: mainTip ?? "",
        SYNTH_STACK_DIFF: stackDiff ?? "",
        SYNTH_STACK_FAIL: stackDiff === null ? "1" : "0",
      },
    });

    const verdict: Record<string, string> = {};
    for (const line of readFileSync(outPath, "utf8").split("\n")) {
      const eq = line.indexOf("=");
      if (eq > 0) verdict[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
    }
    return verdict;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const RUN = { run_shards: "true" };
const SKIP = { run_shards: "false" };

describe("test262 selection — the `detect` step", () => {
  it.each([
    "src/ir/from-ast.ts",
    "tests/test262-slow-tests-standalone.json",
    "tests/test262-module-goal.mjs",
    "README.md\nsrc/compiler.ts",
  ])("runs for %j", (diff) => expect(runDetect(diff)).toEqual(RUN));

  it("skips a docs-only queue entry", () => expect(runDetect("README.md\ndocs/x.md")).toEqual(SKIP));

  it("agrees with the matcher that the other callers use", () => {
    for (const input of ["src/compiler.ts", "README.md", "docs/x.md\nplan/y.md"])
      expect(runDetect(input).run_shards, input).toBe(
        execFileSync("bash", [MATCHER], { input, encoding: "utf8" }).trim(),
      );
  });

  it("FAIL-SAFE: every uncertain path runs", () => {
    expect(runDetect(null), "git diff failed").toEqual(RUN);
    expect(runDetect(""), "empty diff").toEqual(RUN);
    for (const eventName of ["push", "workflow_dispatch", "pull_request"])
      expect(runDetect("README.md", { eventName }), eventName).toEqual(RUN);
  });
});

// #6762 — GitHub merges every queue entry UNDER a passing merge group, even
// entries whose own group failed. On 2026-09-29 artifact-only npm-compat PRs
// stacked on failed groups classified only their own diff, skipped every shard,
// went green, and merged the failed entries beneath them.
describe("#6762 — a stacked merge group is classified by the whole stack", () => {
  it("an artifact-only entry on top of a compiler change runs", () => {
    expect(runDetect("docs/x.md", { mainTip: "main-tip", stackDiff: "docs/x.md\nsrc/compiler.ts" })).toEqual({
      ...RUN,
      own_shards: "false",
    });
  });

  it("(#8956) an entry's own compiler change is reported as its own", () => {
    const own = "src/compiler.ts";
    expect(runDetect(own, { mainTip: "main-tip", stackDiff: `docs/x.md\n${own}` })).toEqual({
      ...RUN,
      own_shards: "true",
    });
  });

  it("a stack that is docs-only all the way down still skips", () => {
    expect(runDetect("docs/x.md", { mainTip: "main-tip", stackDiff: "docs/x.md\nREADME.md" })).toEqual({
      ...SKIP,
      own_shards: "false",
    });
  });

  it("FAIL-SAFE: an unresolvable main tip or a failing stack diff runs everything", () => {
    expect(runDetect("docs/x.md", { mainTip: null }), "main tip unresolvable").toEqual(RUN);
    expect(runDetect("docs/x.md", { mainTip: "main-tip", stackDiff: null }), "stack diff failed").toEqual(RUN);
  });

  it("the step reads the base ref and filters manifests against the stack's base", () => {
    const detect = step("changes", "Detect test262-relevant changes");
    expect(envEntry(detect, "MG_BASE_REF")).toBe("${{ github.event.merge_group.base_ref }}");
    expect(detect).toContain('--base "$FILTER_BASE"');
    expect(detect).not.toContain('manifest-version-only.mjs --base "$MG_BASE_SHA"');
  });
});

describe("test262 selection — the required contexts", () => {
  it("regression-gate only publishes its context (#8057)", () => {
    const gate = job("regression-gate");
    expect(gate).toContain("name: check for test262 regressions");
    expect(gate).toContain("if: github.event_name == 'pull_request' || github.event_name == 'merge_group'");
    // Without `needs:`, no skipped ancestor can take the required context away.
    expect(gate).not.toContain("needs:");
    expect(gate).not.toContain("download-artifact");
  });

  it("merge-report carries the verdict of the edition measurement in the queue (#7551)", () => {
    expect(stepIf("merge-report", "No-op pass (pull request)")).toBe("github.event_name == 'pull_request'");
    expect(stepIf("merge-report", "IR current-edition gate (#7551)")).toBe(
      "github.event_name == 'merge_group' && needs.compiler-path-measurement-plan.outputs.deferred == ''",
    );
    expect(stepIf("merge-report", "Record pending prefix without publishing a merge verdict")).toBe(
      "github.event_name == 'merge_group' && needs.compiler-path-measurement-plan.outputs.deferred != ''",
    );
  });

  it("the full measurement keeps its absolute floors", () => {
    const check = job("check-full-measurement");
    expect(check).toContain("check-standalone-highwater.mjs");
    expect(check).toContain("test262-edition-ratchet.ts");
  });
});
