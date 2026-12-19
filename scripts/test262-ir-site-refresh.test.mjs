// #8155: the per-merge refresh of the site's IR standalone figures.
import assert from "node:assert/strict";
import fs from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  decide,
  MEASUREMENT_WORKFLOW,
  PRODUCER_JOB,
  REFRESH_MAX_PARALLEL,
  refresh,
} from "./test262-ir-site-refresh.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const TIP = "tip";
const run = (fields) => ({
  id: 1,
  event: "push",
  status: "completed",
  head_sha: TIP,
  updated_at: "2026-12-18T10:00:00Z",
  ...fields,
});

test("a dispatched run in flight, or the tip's scheduled one, makes the refresh wait", () => {
  for (const runs of [
    [run({ event: "workflow_dispatch", status: "in_progress", head_sha: "older" })],
    [run({ event: "workflow_dispatch", status: "queued" })],
    [run({ event: "schedule", status: "in_progress" })],
  ])
    assert.equal(decide({ tip: TIP, runs, deploys: [] }).action, "wait");
  // An older commit's scheduled run, or a push run, does not hold the tip back.
  const runs = [run({ event: "schedule", status: "in_progress", head_sha: "older" }), run({ status: "in_progress" })];
  assert.equal(decide({ tip: TIP, runs, deploys: [] }).action, "measure");
});

test("a tip without a full IR measurement attempt is measured", () => {
  assert.equal(decide({ tip: TIP, runs: [], deploys: [] }).action, "measure");
  // A push run (edition only), an older commit's measurement and a dispatch without the IR job
  // (a legacy rerun or bisect) are not attempts.
  const runs = [
    run({ producer: "success" }),
    run({ event: "workflow_dispatch", head_sha: "older", producer: "success" }),
    run({ event: "workflow_dispatch", producer: "absent" }),
  ];
  assert.equal(decide({ tip: TIP, runs, deploys: [] }).action, "measure");
});

test("a failed measurement of the tip is not retried, so a real failure cannot loop", () => {
  const runs = [run({ event: "workflow_dispatch", producer: "failure" })];
  assert.equal(decide({ tip: TIP, runs, deploys: [] }).action, "none");
});

test("a measured tip is deployed once: only a deploy started after the measurement counts", () => {
  const runs = [run({ event: "workflow_dispatch", producer: "success", updated_at: "2026-12-18T10:00:00Z" })];
  const before = { created_at: "2026-12-18T09:59:00Z", conclusion: "success" };
  const after = { created_at: "2026-12-18T10:00:05Z", conclusion: null };
  assert.equal(decide({ tip: TIP, runs, deploys: [before] }).action, "deploy");
  assert.equal(decide({ tip: TIP, runs, deploys: [{ ...after, conclusion: "cancelled" }] }).action, "deploy");
  assert.equal(decide({ tip: TIP, runs, deploys: [before, after] }).action, "none");
  // The daily schedule measuring the tip counts the same way.
  const scheduled = [run({ event: "schedule", producer: "success" })];
  assert.equal(decide({ tip: TIP, runs: scheduled, deploys: [after] }).action, "none");
});

/** A fake `gh` over canned API answers that records the dispatches. */
function fakeGh({ runs, jobs = {}, deploys = [] }) {
  const dispatched = [];
  const gh = (args) => {
    if (args[0] === "workflow") {
      dispatched.push(args);
      return "";
    }
    const path = args[1];
    if (path.endsWith("/commits/main")) return JSON.stringify({ sha: TIP });
    if (path.includes(`/workflows/${MEASUREMENT_WORKFLOW}/runs`)) return JSON.stringify({ workflow_runs: runs });
    if (path.includes("/workflows/deploy-pages.yml/runs")) return JSON.stringify({ workflow_runs: deploys });
    const id = path.match(/runs\/(\d+)\/jobs/)?.[1];
    if (id) return JSON.stringify({ jobs: jobs[id] ?? [] });
    throw new Error(`unexpected gh ${args.join(" ")}`);
  };
  return { gh, dispatched };
}
const repo = { full_name: "loopdive/js2" };

test("refresh dispatches an IR-only, unpromoted, throttled full measurement of main", () => {
  const { gh, dispatched } = fakeGh({ runs: [] });
  assert.equal(refresh({ repository: "loopdive/js2", gh, log: () => {} }).action, "measure");
  assert.deepEqual(dispatched, [
    [
      "workflow",
      "run",
      MEASUREMENT_WORKFLOW,
      "--repo",
      "loopdive/js2",
      "--ref",
      "main",
      "-f",
      "compiler_path_measurement=true",
      "-f",
      `measurement_max_parallel=${REFRESH_MAX_PARALLEL}`,
    ],
  ]);
});

test("refresh reads the producer job of the tip's completed runs and deploys after a success", () => {
  const runs = [{ ...run({ id: 7, event: "workflow_dispatch" }), head_repository: repo }];
  const jobs = { 7: [{ name: PRODUCER_JOB, conclusion: "success" }] };
  const { gh, dispatched } = fakeGh({ runs, jobs });
  assert.equal(refresh({ repository: "loopdive/js2", gh, log: () => {} }).action, "deploy");
  assert.deepEqual(dispatched, [["workflow", "run", "deploy-pages.yml", "--repo", "loopdive/js2", "--ref", "main"]]);
  // A skipped producer job is no attempt: measure.
  const skipped = fakeGh({ runs, jobs: { 7: [{ name: PRODUCER_JOB, conclusion: "skipped" }] } });
  assert.equal(refresh({ repository: "loopdive/js2", gh: skipped.gh, log: () => {} }).action, "measure");
  // A fork's run never counts.
  const fork = fakeGh({ runs: [{ ...runs[0], head_repository: { full_name: "someone/js2" } }], jobs });
  assert.equal(refresh({ repository: "loopdive/js2", gh: fork.gh, log: () => {} }).action, "measure");
});

test("the producer job name and the dispatch input exist in the measurement workflow", () => {
  const workflow = fs.readFileSync(join(root, ".github/workflows", MEASUREMENT_WORKFLOW), "utf8");
  assert.match(workflow, new RegExp(`name: ${PRODUCER_JOB}\\n`));
  assert.match(workflow, /\n {6}measurement_max_parallel:\n/);
  assert.match(workflow, /\n {6}compiler_path_measurement:\n/);
});
