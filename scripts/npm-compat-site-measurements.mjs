#!/usr/bin/env node
// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Each coordinator publishes an artifact even when the first PR is already queued.
// Pages can read both without moving the PR head or waiting for the slowest worker.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { validateNpmCompatData } from "./check-npm-compat-promotion.mjs";
import { ghWithRetry } from "./lib/gh-api-retry.mjs";
import { mergeNpmCompatPartials } from "./lib/npm-compat-partials.mjs";
import { mergeNpmPerfHistory } from "./lib/npm-compat-perf.mjs";
import { readNpmSnapshot, writeNpmSnapshot } from "./lib/npm-compat-snapshot.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const REPOSITORY = "loopdive/js2";

function producer(api, artifact, lane, main) {
  const ref = artifact.workflow_run;
  if (artifact.expired || ref?.head_branch !== "main" || !main.has(ref.head_sha)) return false;
  const path = "runs/" + ref.id;
  const run = api(path);
  if (
    run.path !== ".github/workflows/npm-compat-refresh.yml" ||
    !["push", "workflow_dispatch"].includes(run.event) ||
    run.status !== "completed" ||
    run.head_repository?.full_name !== REPOSITORY ||
    run.head_branch !== "main" ||
    run.head_sha !== ref.head_sha
  )
    return false;

  // A lost worker makes the workflow red. Require the exact coordinator's checks instead.
  for (let page = 1; ; page++) {
    const { jobs } = api(path + "/jobs?per_page=100&page=" + page);
    const job = jobs.find((entry) => entry.name === "refresh-" + lane + " / refresh");
    if (job) {
      return (
        job.conclusion === "success" &&
        job.steps.some((step) => step.name === "Sanity-check the generated artifact" && step.conclusion === "success")
      );
    }
    if (jobs.length < 100) return false;
  }
}

function download(gh, artifact) {
  const dir = mkdtempSync(join(tmpdir(), "npm-compat-pages-"));
  try {
    const { id, head_sha } = artifact.workflow_run;
    gh(["run", "download", String(id), "--repo", REPOSITORY, "--name", artifact.name, "--dir", dir]);
    const snapshot = readNpmSnapshot(dir);
    const { generatedAt } = snapshot.summary;
    const point = snapshot.perfHistory.runs.find((run) => run.generatedAt === generatedAt);
    // A snapshot without a new speed is allowed to have no history entry (#9739).
    if (point && point.sourceRevision !== head_sha) throw new Error("npm artifact revision does not match its run");
    return snapshot;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Preserve a newer row even if a more recent partial report carried an older copy from main. */
export function combineNpmSnapshots(committed, candidates) {
  const snapshots = [committed, ...candidates].sort(
    (a, b) => Date.parse(a.summary.generatedAt) - Date.parse(b.summary.generatedAt),
  );
  const latest = snapshots.at(-1).summary;
  const rows = new Map();
  for (const { summary } of snapshots) {
    for (const row of summary.packages) {
      if (!Number.isFinite(Date.parse(row.measuredAt)) && row.tests?.status !== "refresh-failed") {
        throw new Error("Missing npm measurement date for " + row.name);
      }
      const current = rows.get(row.name);
      if (!current || Date.parse(row.measuredAt) >= (Date.parse(current.measuredAt) || 0)) rows.set(row.name, row);
    }
  }

  // Retain original history points and source revisions. Passing the chosen rows as the
  // existing set prevents the normal worker aggregator from adding a fictitious run.
  const history = mergeNpmPerfHistory(
    committed.perfHistory,
    candidates.flatMap(({ perfHistory }) => perfHistory.runs),
    { preserveDistinctMeasurements: true },
  );
  const fresh = latest.packages.filter((row) => row.refresh?.status !== "stale" && row === rows.get(row.name));
  const result = mergeNpmCompatPartials(fresh.length ? [{ packages: fresh }] : [], {
    existingSummaryMeta: latest,
    expectedNames: committed.summary.packages.map((row) => row.name),
    existingPackages: [...rows.values()],
    existingHistory: history,
    generatedAt: latest.generatedAt,
    allowStaleFallback: true,
  });
  validateNpmCompatData(result.summary, result.perfRows, result.perfHistory);
  return result;
}

export function publishNpmMeasurements({ root = ROOT, gh = ghWithRetry, main } = {}) {
  const committed = readNpmSnapshot(join(root, "benchmarks/results"));
  const catalog = new Set(committed.summary.packages.map((row) => row.name));
  const revisions =
    main ??
    new Set(
      execFileSync("git", ["rev-list", "--first-parent", "HEAD"], {
        cwd: root,
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
      })
        .trim()
        .split("\n"),
    );
  const api = (path) => JSON.parse(gh(["api", "repos/" + REPOSITORY + "/actions/" + path]));
  const candidates = [];
  for (const lane of ["fast", "slow"]) {
    const name = "npm-compat-generated-" + lane;
    const { artifacts } = api("artifacts?name=" + name + "&per_page=100");
    for (const artifact of artifacts.sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))) {
      if (artifact.name !== name || !producer(api, artifact, lane, revisions)) continue;
      const snapshot = download(gh, artifact);
      const names = new Set(snapshot.summary.packages.map((row) => row.name));
      if (names.size !== snapshot.summary.packages.length) throw new Error("Duplicate package in npm snapshot");
      if (names.size === catalog.size && [...names].every((n) => catalog.has(n))) {
        console.log("Using", name, artifact.id, snapshot.summary.generatedAt);
        candidates.push(snapshot);
      }
      break;
    }
  }
  if (!candidates.length) return;
  const result = combineNpmSnapshots(committed, candidates);
  writeNpmSnapshot(root, result);
  console.log("npm measurements", result.summary.measuredRange);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) publishNpmMeasurements();
