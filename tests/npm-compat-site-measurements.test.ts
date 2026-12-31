// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";

import { validateNpmCompatPromotion } from "../scripts/check-npm-compat-promotion.mjs";
import { mergeNpmCompatPartials } from "../scripts/lib/npm-compat-partials.mjs";
import { npmPerfHistoryPoint } from "../scripts/lib/npm-compat-perf.mjs";
import { readNpmSnapshot, writeNpmSnapshot } from "../scripts/lib/npm-compat-snapshot.mjs";
import { combineNpmSnapshots, publishNpmMeasurements } from "../scripts/npm-compat-site-measurements.mjs";

const names = Array.from({ length: 78 }, (_, i) => "example-" + i);
const sha = "a".repeat(40);
const time = (hour: number) => new Date(Date.UTC(2026, 11, 28, hour)).toISOString();
const folders: string[] = [];
const directory = () => {
  const root = mkdtempSync(join(tmpdir(), "npm-compat-site-test-"));
  folders.push(root);
  return root;
};
afterEach(() => {
  for (const root of folders.splice(0)) rmSync(root, { recursive: true, force: true });
});

function snapshot(hour: number, fresh = 78, previous?: ReturnType<typeof mergeNpmCompatPartials>) {
  const packages = names.slice(0, fresh).map((name) => ({
    name,
    version: "1.0",
    compile: { success: true },
    measuredAt: time(hour),
    perf: { lanes: { standaloneDynamic: { status: "measured", wasmUs: hour, nodeUs: 2 } } },
  }));
  return mergeNpmCompatPartials([{ packages }], {
    generatedAt: time(hour),
    sourceRevision: sha,
    expectedNames: names,
    allowStaleFallback: true,
    existingPackages: previous?.summary.packages,
    existingHistory: previous?.perfHistory,
  });
}

it("retains the 60 later measurements, their dates and separate history across two partial promotions", () => {
  const base = snapshot(1);
  const slow = snapshot(2, 17, base);
  const fast = snapshot(3, 77, base);
  const result = combineNpmSnapshots(slow, [fast, slow]);
  expect(result.summary.refresh).toMatchObject({ freshCount: 77, stalePackages: ["example-77"] });
  expect(result.summary.measuredRange).toEqual({ oldest: time(1), newest: time(3) });
  expect(result.perfHistory.runs.map((r) => r.generatedAt)).toEqual([time(1), time(2), time(3)]);
  const later = snapshot(4, 17, base);
  const replay = combineNpmSnapshots(later, [fast, slow]);
  const retained = replay.summary.packages.find((p) => p.name === "example-40");
  expect(retained).toMatchObject({ measuredAt: time(3), refresh: { status: "stale", lastMeasuredAt: time(3) } });
  expect(replay.perfRows.find((r) => r.name.startsWith("example-40 "))).toMatchObject({ wasmUs: 3 });
  expect(replay.perfHistory.runs.at(-1)?.packages).not.toHaveProperty("example-40");
  expect(combineNpmSnapshots(replay, [slow, fast])).toEqual(replay);
});

function trial() {
  const root = directory(),
    remote = directory();
  const base = snapshot(1);
  writeNpmSnapshot(root, base);
  const candidate = snapshot(3, 77, base);
  writeNpmSnapshot(remote, candidate);
  const artifact = {
    id: 20,
    expired: false,
    name: "npm-compat-generated-fast",
    workflow_run: { id: 5, head_branch: "main", head_sha: sha },
  };
  const run = {
    path: ".github/workflows/npm-compat-refresh.yml",
    status: "completed",
    conclusion: "failure",
    event: "push",
    head_sha: sha,
    head_branch: "main",
    head_repository: { full_name: "loopdive/js2" },
  };
  const job = {
    name: "refresh-fast / refresh",
    conclusion: "success",
    steps: [{ name: "Sanity-check the generated artifact", conclusion: "success" }],
  };
  let downloads = 0;
  const gh = (args: string[]) => {
    if (args[0] === "run") {
      downloads++;
      cpSync(join(remote, "benchmarks/results"), args.at(-1)!, { recursive: true });
      return "";
    }
    const url = args[1]!;
    if (url.includes("artifacts?")) return JSON.stringify({ artifacts: [artifact] });
    if (url.includes("/jobs?")) return JSON.stringify({ jobs: [job] });
    if (url.endsWith("/runs/5")) return JSON.stringify(run);
    throw new Error(url);
  };
  return {
    root,
    remote,
    artifact,
    run,
    job,
    downloads: () => downloads,
    build: () => publishNpmMeasurements({ root, main: new Set([sha]), gh }),
  };
}

it("publishes the successful coordinator of a failed matrix and updates both copies", () => {
  const t = trial();
  t.build();
  expect(t.downloads()).toBe(1);
  expect(validateNpmCompatPromotion(t.root)).toMatchObject({ generatedAt: time(3), packageCount: 78 });
});
it.each(["branch", "main history", "workflow", "repository", "coordinator", "check", "expired"] as const)(
  "rejects an unrelated or incomplete %s before download",
  (kind) => {
    const t = trial();
    if (kind === "branch") t.artifact.workflow_run.head_branch = "test";
    if (kind === "main history") t.artifact.workflow_run.head_sha = "b".repeat(40);
    if (kind === "workflow") t.run.path = ".github/workflows/other.yml";
    if (kind === "repository") t.run.head_repository.full_name = "somewhere/else";
    if (kind === "coordinator") t.job.conclusion = "failure";
    if (kind === "check") t.job.steps[0]!.conclusion = "skipped";
    if (kind === "expired") t.artifact.expired = true;
    t.build();
    expect(t.downloads()).toBe(0);
    expect(validateNpmCompatPromotion(t.root).generatedAt).toBe(time(1));
  },
);

it("leaves the checkout intact on an incompatible package catalog or malformed download", () => {
  const t = trial(),
    dir = join(t.remote, "benchmarks/results");
  const other = readNpmSnapshot(dir);
  other.summary.packages[0].name = "different";
  writeNpmSnapshot(t.remote, other);
  t.build();
  expect(validateNpmCompatPromotion(t.root).generatedAt).toBe(time(1));
  writeFileSync(join(dir, "npm-compat-perf.json"), "[]");
  expect(t.build).toThrow(/performance measurements/);
  expect(validateNpmCompatPromotion(t.root).generatedAt).toBe(time(1));
});

it("runs the overlay before building Pages, with read-only Actions access", () => {
  const workflow = readFileSync(new URL("../.github/workflows/deploy-pages.yml", import.meta.url), "utf8");
  expect(workflow).toMatch(
    /actions: read[\s\S]+run: node scripts\/npm-compat-site-measurements\.mjs[\s\S]+run: pnpm build:pages/,
  );
});

it("rejects a history point measured on a different revision", () => {
  const t = trial();
  const data = readNpmSnapshot(join(t.remote, "benchmarks/results"));
  data.perfHistory.runs.at(-1).sourceRevision = "b".repeat(40);
  writeNpmSnapshot(t.remote, data);
  expect(t.build).toThrow(/revision does not match/);
  expect(validateNpmCompatPromotion(t.root).generatedAt).toBe(time(1));
});

it("keeps a new failure visible instead of copying a previous successful timing", () => {
  const base = snapshot(1);
  const updated = snapshot(2);
  const failed = updated.summary.packages.find((p) => p.name === "example-2");
  failed.perf.lanes.standaloneDynamic = { status: "runtime-error", diagnostic: "missing fs" };
  updated.perfHistory.runs[1] = npmPerfHistoryPoint(updated.summary.packages, time(2), sha);
  const result = combineNpmSnapshots(base, [updated]);
  expect(result.perfRows.some((row) => row.name.startsWith("example-2 "))).toBe(false);
  expect(result.summary.packages.find((row) => row.name === "example-2").perf.lanes.standaloneDynamic.status).toBe(
    "runtime-error",
  );
});
