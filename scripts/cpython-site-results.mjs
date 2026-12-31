// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Puts what the newest daily run of CPython's tests measured (.github/workflows/cpython-tests.yml) in place of the committed
 * results of the page /python/. No bot commits them: the website's build takes them from here, and so does the next daily
 * run, which adds its point to the history.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { ghWithRetry } from "./lib/gh-api-retry.mjs";

const REPO = "loopdive/js2";
const ARTIFACT = "cpython-tests";
const RESULTS = "website/public/benchmarks/results";
const [TESTS, HISTORY] = ["cpython-tests.json", "cpython-history.json"];

const newest = (runs) => Math.max(...runs.map(({ timestamp }) => Date.parse(timestamp)));

/** The points of both, one for each commit, in the order of time. */
export function joinHistories(committed, measured) {
  const byCommit = new Map([...committed, ...measured].map((run) => [run.commit, run]));
  return [...byCommit.values()].sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
}

export function useDailyResults({ root = process.cwd(), gh = ghWithRetry } = {}) {
  const { artifacts } = JSON.parse(gh(["api", `repos/${REPO}/actions/artifacts?name=${ARTIFACT}&per_page=100`]));
  const [artifact] = artifacts
    .filter(
      ({ expired, workflow_run: run }) =>
        !expired && run.head_branch === "main" && run.head_repository_id === run.repository_id,
    )
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  if (!artifact) return console.log("No daily run of CPython's tests yet: the committed results stay.");

  const folder = mkdtempSync(join(tmpdir(), "cpython-tests-"));
  try {
    gh(["run", "download", String(artifact.workflow_run.id), "--repo", REPO, "--name", ARTIFACT, "--dir", folder]);
    const file = (name) => join(root, RESULTS, name);
    const read = (path) => JSON.parse(readFileSync(path, "utf8"));
    const committed = read(file(HISTORY));
    const measured = read(join(folder, HISTORY));
    writeFileSync(file(HISTORY), `${JSON.stringify(joinHistories(committed, measured), null, 1)}\n`);
    if (newest(measured) < newest(committed)) return console.log("The committed results are newer.");
    writeFileSync(file(TESTS), readFileSync(join(folder, TESTS)));
    console.log(`CPython's tests: the results of run ${artifact.workflow_run.id}`);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) useDailyResults();
