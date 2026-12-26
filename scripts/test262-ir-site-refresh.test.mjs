// #8155, #8636, #9060: the two-hourly refresh of the site's IR standalone figures.
import assert from "node:assert/strict";
import fs from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  decide,
  LINEAR_TITLE,
  MEASUREMENT_WORKFLOW,
  PRODUCER_JOB,
  REFRESH_INTERVAL_MS,
  refresh,
} from "./test262-ir-site-refresh.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const TIP = "tip";
const START = "2026-12-22T10:00:00Z";
const run = (fields) => ({
  id: 1,
  event: "workflow_dispatch",
  status: "completed",
  head_sha: "older",
  created_at: START,
  updated_at: "2026-12-22T11:10:00Z",
  producer: "success",
  ...fields,
});
const deploy = { created_at: "2026-12-22T11:10:05Z", conclusion: null };
/** The step `sinceStart` milliseconds after START. */
const step = (sinceStart, runs, deploys = [deploy]) =>
  decide({
    intervalMs: REFRESH_INTERVAL_MS,
    tip: TIP,
    now: Date.parse(START) + sinceStart,
    runs,
    deploys,
    unchangedSince: (sha) => sha === TIP || sha === "docs-only",
  }).action;

test("a full run in flight makes the refresh wait, however long ago it started", () => {
  for (const event of ["workflow_dispatch", "schedule"])
    assert.equal(step(2 * REFRESH_INTERVAL_MS, [run({ event, status: "in_progress", producer: undefined })]), "wait");
});

test("a new tip is measured only once the interval has passed since the last attempt started", () => {
  assert.equal(step(0, []), "measure");
  for (const fields of [{}, { event: "schedule" }, { producer: "failure" }]) {
    assert.equal(step(REFRESH_INTERVAL_MS - 1, [run(fields)]), "none");
    assert.equal(step(REFRESH_INTERVAL_MS, [run(fields)]), "measure");
  }
  // A dispatch without the IR job (a legacy rerun or bisect) is no attempt.
  assert.equal(step(0, [run({ producer: "absent" })]), "measure");
});

test("a tip that was attempted is not measured again, so a real failure cannot loop", () => {
  for (const producer of ["success", "failure"])
    assert.equal(step(2 * REFRESH_INTERVAL_MS, [run({ head_sha: TIP, producer })]), "none");
});

test("a tip that differs from the last attempt only in docs is not measured (#9060)", () => {
  assert.equal(step(2 * REFRESH_INTERVAL_MS, [run({ head_sha: "docs-only" })]), "none");
});

test("a finished measurement is deployed once, also when main moved on meanwhile", () => {
  const before = { created_at: "2026-12-22T11:09:00Z", conclusion: "success" };
  assert.equal(step(0, [run()], [before]), "deploy");
  assert.equal(step(0, [run()], [{ ...deploy, conclusion: "cancelled" }]), "deploy");
  assert.equal(step(0, [run()], [before, deploy]), "none");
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
    if (path.includes(`/workflows/${MEASUREMENT_WORKFLOW}/runs`))
      return JSON.stringify({ workflow_runs: runs.filter((r) => path.includes(`event=${r.event}&`)) });
    if (path.includes("/workflows/deploy-pages.yml/runs")) return JSON.stringify({ workflow_runs: deploys });
    const id = path.match(/runs\/(\d+)\/jobs/)?.[1];
    // The producer job is on the last page: the matrix alone has over 100 jobs.
    const shards = Array.from({ length: 100 }, (_, i) => ({ name: `shard ${i}`, conclusion: "success" }));
    if (id) return JSON.stringify({ jobs: /page=[12]$/.test(path) ? shards : (jobs[id] ?? []) });
    throw new Error(`unexpected gh ${args.join(" ")}`);
  };
  return { gh, dispatched };
}
const repo = { full_name: "loopdive/js2" };

const steps = (gh) => refresh({ repository: "loopdive/js2", gh, log: () => {} });
const command = (workflow, ...inputs) => [
  "workflow",
  "run",
  workflow,
  "--repo",
  "loopdive/js2",
  "--ref",
  "main",
  ...inputs,
];
const MEASURE = command(MEASUREMENT_WORKFLOW, "-f", "compiler_path_measurement=true");
const MEASURE_LINEAR = [...MEASURE, "-f", "measurement_target=linear"];

test("refresh dispatches an IR-only, unpromoted full measurement of main, one lane at a time (#9667)", () => {
  const { gh, dispatched } = fakeGh({ runs: [] });
  assert.deepEqual(steps(gh), { wasmgc: "measure", linear: "wait" });
  assert.deepEqual(dispatched, [MEASURE]);
});

test("a measurement in flight holds up both lanes (#9667)", () => {
  for (const title of [LINEAR_TITLE, "Test262 Sharded"]) {
    const inFlight = { ...run({ status: "in_progress", display_title: title }), head_repository: repo };
    const { gh, dispatched } = fakeGh({ runs: [inFlight] });
    assert.deepEqual(steps(gh), { wasmgc: "wait", linear: "wait" });
    assert.deepEqual(dispatched, []);
  }
});

test("refresh reads the producer job of completed runs and deploys after a success", () => {
  const runs = [{ ...run({ id: 7 }), head_repository: repo }];
  const jobs = { 7: [{ name: PRODUCER_JOB, conclusion: "success" }] };
  const { gh, dispatched } = fakeGh({ runs, jobs });
  assert.equal(steps(gh).wasmgc, "deploy");
  assert.deepEqual(dispatched, [MEASURE_LINEAR, command("deploy-pages.yml")]);
  // A skipped producer job is no attempt: measure.
  const skipped = fakeGh({ runs, jobs: { 7: [{ name: PRODUCER_JOB, conclusion: "skipped" }] } });
  assert.equal(steps(skipped.gh).wasmgc, "measure");
  // A fork's run never counts.
  const fork = fakeGh({ runs: [{ ...runs[0], head_repository: { full_name: "someone/js2" } }], jobs });
  assert.equal(steps(fork.gh).wasmgc, "measure");
});

test("refresh reads no jobs of runs older than the newest measured one (#9060)", () => {
  const runs = [1, 2, 3].map((id) => ({
    ...run({ id, created_at: `2026-12-22T0${id}:00:00Z` }),
    head_repository: repo,
  }));
  const jobs = {
    3: [{ name: PRODUCER_JOB, conclusion: "failure" }],
    2: [{ name: PRODUCER_JOB, conclusion: "success" }],
  };
  const { gh } = fakeGh({ runs, jobs });
  const read = new Set();
  const counting = (args) => {
    const id = args[1]?.match(/runs\/(\d+)\/jobs/)?.[1];
    if (id) read.add(id);
    return gh(args);
  };
  steps(counting);
  assert.deepEqual([...read], ["3", "2"]);
});

test("the producer job name and the dispatch input exist in the measurement workflow", () => {
  const workflow = fs.readFileSync(join(root, ".github/workflows", MEASUREMENT_WORKFLOW), "utf8");
  assert.match(workflow, new RegExp(`name: ${PRODUCER_JOB}\\n`));
  assert.match(workflow, /\n {6}compiler_path_measurement:\n/);
  assert.match(workflow, /options: \[standalone, linear\]/);
  assert.ok(workflow.includes(`run-name: \${{ inputs.measurement_target == 'linear' && '${LINEAR_TITLE}' || '' }}`));
});
