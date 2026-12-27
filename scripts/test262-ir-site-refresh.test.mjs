// #8155, #8636, #9060: the two-hourly refresh of the site's IR standalone figures.
import assert from "node:assert/strict";
import fs from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  awaitEnd,
  decide,
  LINEAR_ARTIFACT,
  LINEAR_BACKEND,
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

test("linear memory is measured when its backend changed, and otherwise once a night (#9811)", () => {
  const measuresLinear = (now, linear) =>
    decide({
      tip: TIP,
      now: Date.parse(now),
      runs: [],
      deploys: [],
      unchangedSince: () => false,
      linear,
      linearBackendChangedSince: (sha) => sha === "other-backend",
    }).linear;
  const linear = { head_sha: "older", created_at: "2026-12-22T02:00:00Z" };
  assert.equal(measuresLinear("2026-12-22T23:59:00Z", linear), false);
  assert.equal(measuresLinear("2026-12-23T00:00:00Z", linear), true);
  assert.equal(measuresLinear("2026-12-22T04:00:00Z", { ...linear, head_sha: "other-backend" }), true);
  assert.equal(measuresLinear("2026-12-22T04:00:00Z", undefined), true);
});

test("a finished measurement is deployed once, also when main moved on meanwhile", () => {
  const before = { created_at: "2026-12-22T11:09:00Z", conclusion: "success" };
  assert.equal(step(0, [run()], [before]), "deploy");
  assert.equal(step(0, [run()], [{ ...deploy, conclusion: "cancelled" }]), "deploy");
  assert.equal(step(0, [run()], [before, deploy]), "none");
});

/** A fake `gh` over canned API answers that records the dispatches. */
function fakeGh({ runs, jobs = {}, deploys = [], artifacts = [], backends = {} }) {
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
    if (path.includes(`/artifacts?name=${LINEAR_ARTIFACT}&`)) return JSON.stringify({ artifacts });
    const tree = path.match(/git\/trees\/([^:]+):(.+)$/);
    if (tree) {
      assert.equal(tree[2], dirname(LINEAR_BACKEND));
      return JSON.stringify({
        tree: [
          { path: "wasmgc", sha: "x" },
          { path: "linear", sha: backends[tree[1]] },
        ],
      });
    }
    const id = path.match(/runs\/(\d+)\/jobs/)?.[1];
    // The producer job is on the last page: the matrix alone has over 100 jobs.
    const shards = Array.from({ length: 100 }, (_, i) => ({ name: `shard ${i}`, conclusion: "success" }));
    if (id) return JSON.stringify({ jobs: /page=[12]$/.test(path) ? shards : (jobs[id] ?? []) });
    throw new Error(`unexpected gh ${args.join(" ")}`);
  };
  return { gh, dispatched };
}
const repo = { full_name: "loopdive/js2" };

/** The `linear_memory` of the one full measurement of main that a refresh dispatches. */
function dispatchedLinear(answers) {
  const { gh, dispatched } = fakeGh({ runs: [], ...answers });
  assert.equal(refresh({ repository: "loopdive/js2", gh, log: () => {} }).action, "measure");
  const [args, ...others] = dispatched;
  assert.deepEqual(others, []);
  const linear = args.pop();
  assert.deepEqual(
    args,
    ["workflow", "run", MEASUREMENT_WORKFLOW, "--repo", "loopdive/js2", "--ref", "main"].concat(
      ["-f", "compiler_path_measurement=true"],
      ["-f"],
    ),
  );
  return linear;
}

test("refresh dispatches an IR-only, unpromoted full measurement on main, with linear memory when due (#9811)", () => {
  const artifact = (head_sha, run = {}) => ({
    created_at: new Date().toISOString(),
    workflow_run: { head_sha, head_branch: "main", head_repository_id: 1, repository_id: 1, ...run },
  });
  const backends = { [TIP]: "a", same: "a", different: "b" };
  assert.equal(dispatchedLinear({}), "linear_memory=true");
  assert.equal(dispatchedLinear({ backends, artifacts: [artifact("same")] }), "linear_memory=false");
  assert.equal(dispatchedLinear({ backends, artifacts: [artifact("different")] }), "linear_memory=true");
  // A measurement of a branch or of a fork does not count.
  for (const run of [{ head_branch: "topic" }, { head_repository_id: 2 }])
    assert.equal(dispatchedLinear({ backends, artifacts: [artifact("same", run)] }), "linear_memory=true");
});

test("refresh reads the producer job of completed runs and deploys after a success", () => {
  const runs = [{ ...run({ id: 7 }), head_repository: repo }];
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
  refresh({ repository: "loopdive/js2", gh: counting, log: () => {} });
  assert.deepEqual([...read], ["3", "2"]);
});

test("a refresh that a full run starts with its last job waits until that run has ended (#9881)", () => {
  const waited = (statuses, attempts) => {
    let sleeps = 0;
    const gh = ([, path]) => {
      assert.equal(path, "repos/loopdive/js2/actions/runs/7");
      return JSON.stringify({ status: statuses.shift() });
    };
    awaitEnd({ repository: "loopdive/js2", run: "7", gh, sleep: () => sleeps++, attempts });
    return sleeps;
  };
  assert.equal(waited(["completed"]), 0);
  assert.equal(waited(["in_progress", "in_progress", "completed"]), 2);
  assert.throws(() => waited(["in_progress", "in_progress"], 2), /run 7 did not end/);
});

test("the full run that the refresh dispatches starts it again at its end (#9881)", () => {
  const workflow = (name) => fs.readFileSync(join(root, ".github/workflows", name), "utf8");
  const job = workflow(MEASUREMENT_WORKFLOW).match(/\n {2}publish-full-measurement:\n(?: {4}.*\n|\n)+/)[0];
  assert.match(job, /needs: \[merge-ir-measurement\]/);
  assert.match(job, /actions: write/);
  assert.match(job, /gh workflow run test262-ir-site-refresh\.yml .*\\\n +-f ending_run="\$GITHUB_RUN_ID"/);
  const refreshWorkflow = workflow("test262-ir-site-refresh.yml");
  assert.match(refreshWorkflow, /\n {6}ending_run:\n/);
  assert.match(refreshWorkflow, /ENDING_RUN: \$\{\{ inputs\.ending_run \}\}/);
});

test("the producer job name and the dispatch input exist in the measurement workflow", () => {
  const workflow = fs.readFileSync(join(root, ".github/workflows", MEASUREMENT_WORKFLOW), "utf8");
  // WasmGC's job has the bare name; what the name of another lane's job ends with keeps it apart.
  assert.ok(workflow.includes(`name: ${PRODUCER_JOB}\${{ matrix.lane.suffix }}\n`));
  assert.match(workflow, /\n {6}compiler_path_measurement:\n/);
  assert.match(workflow, /\n {6}linear_memory:\n/);
});
