// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9171) The merge queue can defer committing a successful refresh for hours. Every Pages build,
// including an unrelated push, needs the newer measurements until the committed snapshot catches up.
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { BENCHMARK_MANIFEST_VERSION, publishedAt, validateSnapshot } from "./benchmark-lifecycle.mjs";
import { ghWithRetry } from "./lib/gh-api-retry.mjs";

const REPO = "loopdive/js2";
const WORKFLOW = "benchmark-refresh.yml";
const RESULTS = "benchmarks/results";

function firstParents(root) {
  const commits = execFileSync("git", ["rev-list", "--first-parent", "HEAD"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  return new Set(commits.trim().split("\n"));
}

export function useMeasuredBenchmarks({ root = process.cwd(), gh = ghWithRetry, main = firstParents(root) } = {}) {
  const committed = Date.parse(publishedAt(root));
  const path = `repos/${REPO}/actions/workflows/${WORKFLOW}/runs?branch=main&status=success&per_page=5`;
  const { workflow_runs: runs } = JSON.parse(gh(["api", path]));
  const run = runs.find(
    (row) =>
      row.path === `.github/workflows/${WORKFLOW}` &&
      row.head_repository?.full_name === REPO &&
      row.head_branch === "main" &&
      row.conclusion === "success" &&
      ["push", "workflow_dispatch"].includes(row.event) &&
      main.has(row.head_sha),
  );
  if (!run || Date.parse(run.updated_at) <= committed) return;

  const dir = mkdtempSync(join(tmpdir(), "pages-benchmarks-"));
  try {
    const name = `benchmark-candidate-${run.id}-${run.run_attempt}`;
    try {
      gh(["run", "download", String(run.id), "--repo", REPO, "--name", name, "--dir", dir]);
    } catch (error) {
      // Expired candidates are gone for good. A transient failure must not roll the live site back.
      if (!/no (?:valid |matching )?artifacts found/i.test(error.message)) throw error;
      console.warn(`::warning::Using committed benchmarks because ${name} is no longer available.`);
      return;
    }
    const snapshot = join(dir, "candidate-snapshot");
    const { schemaVersion } = JSON.parse(readFileSync(join(snapshot, RESULTS, "benchmark-manifest.json"), "utf8"));
    if (schemaVersion < BENCHMARK_MANIFEST_VERSION) {
      console.warn(`::warning::Using committed benchmarks because ${name} is from before the set of files changed.`);
      return;
    }
    // A queued refresh resolves main at startup. Its source may be newer than the triggering push.
    const { sourceSha, generatedAt } = validateSnapshot(snapshot);
    if (!main.has(sourceSha)) throw new Error(`Benchmark source ${sourceSha} is outside the deployed main history`);
    if (Date.parse(generatedAt) <= committed) return;

    const target = join(root, RESULTS);
    rmSync(join(target, "loadtime"), { recursive: true, force: true });
    cpSync(join(snapshot, RESULTS), target, { recursive: true });
    console.log(`Pages uses benchmark run ${run.id}, measured at ${generatedAt} from ${sourceSha}`);
    return sourceSha;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) useMeasuredBenchmarks();
