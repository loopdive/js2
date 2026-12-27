// Keeps the site's IR standalone test262 figures at most about four hours behind main (#8155, #8636, #9060).
//
// The site publishes the newest FULL-corpus IR measurement (scripts/test262-ir-site-measurements.mjs).
// test262-ir-site-refresh.yml runs this after every Test262 Sharded run on main, so after every merge
// (#9060), at the end of a full run that it dispatched itself (#9881), and on a schedule. Each call takes one step:
//   wait     a dispatched or scheduled Test262 Sharded run is still in flight
//   deploy   the newest full measurement finished but no Pages deploy started after it
//   measure  something that can change a result changed on main since the last attempt, and that attempt started
//            REFRESH_INTERVAL_MS ago or longer: dispatch an IR-only full measurement (compiler_path_measurement, no
//            promotion) of WasmGC. It measures linear memory too (linear_memory, #9668) when that backend changed since
//            its last measurement, and otherwise once a night (#9811). The same programs then run as native ones (#9904)
//   none     nothing is due. A failed attempt counts as one, so a real failure cannot loop.
//
// Usage: node scripts/test262-ir-site-refresh.mjs   (GITHUB_REPOSITORY and GH_TOKEN set; ENDING_RUN: the run that
// started this one with its last job, which is waited for first)
import { realpathSync } from "node:fs";
import { basename, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { ghWithRetry, sleepSeconds } from "./lib/gh-api-retry.mjs";
import { unchangedSince } from "./test262-unchanged-since.mjs";

export const MEASUREMENT_WORKFLOW = "test262-sharded.yml";
export const DEPLOY_WORKFLOW = "deploy-pages.yml";
/** The job that uploads the full measurement of WasmGC (test262-sharded.yml), as in test262-ir-site-measurements.mjs. */
export const PRODUCER_JOB = "merge complete IR standalone measurement";
/** Project-lead decision of 2026-12-24 (#9060; six hours before, #8636). */
export const REFRESH_INTERVAL_MS = 2 * 60 * 60 * 1000;
/** Project-lead decision of 2026-12-26 (#9811): the sources that only linear memory uses on the IR path. */
export const LINEAR_BACKEND = "src/backend/linear";
/** The merged job of the lane for linear memory uploads it (test262-sharded.yml). */
export const LINEAR_ARTIFACT = "test262-ir-linear-measurement";
/** (#9904) The same programs as native ones, measured in the same run. */
export const NATIVE_ARTIFACT = "test262-ir-native-measurement";
/** Events whose Test262 Sharded run on main can measure the full IR corpus, and how many of each to read. */
const FULL_EVENTS = { workflow_dispatch: 10, schedule: 2 };

/**
 * Whether a measurement started now includes linear memory: its backend changed since `linear`, the last one that did,
 * or none finished since midnight UTC, when the merge queue is quietest.
 */
const linearDue = ({ now, linear, linearBackendChangedSince }) =>
  !linear ||
  linear.created_at.slice(0, 10) < new Date(now).toISOString().slice(0, 10) ||
  linearBackendChangedSince(linear.head_sha);

/**
 * The next step, from plain data.
 * @param {object} state
 * @param {string} state.tip main's tip commit
 * @param {number} state.now epoch milliseconds
 * @param {Array<{id:number,event:string,status:string,head_sha:string,created_at:string,updated_at:string,producer?:string}>} state.runs
 *   recent dispatched and scheduled Test262 Sharded runs on main, newest first; `producer` is the IR producer job's
 *   conclusion for a completed run ("success", "failure", … or "absent" when the run had no such job)
 * @param {Array<{created_at:string,conclusion:string|null}>} state.deploys recent Deploy GitHub Pages runs
 * @param {(sha:string)=>boolean} state.unchangedSince whether main has nothing new to measure since a commit
 * @param {{head_sha:string,created_at:string}} [state.linear] the commit and end of the last linear memory measurement
 * @param {(sha:string)=>boolean} state.linearBackendChangedSince whether LINEAR_BACKEND differs between a commit and main
 * @returns {{action:"wait"|"measure"|"deploy"|"none", reason:string, linear?:boolean}}
 */
export function decide(state) {
  const { tip, now, runs, deploys, unchangedSince } = state;
  const inFlight = runs.find((run) => run.status !== "completed");
  if (inFlight) return { action: "wait", reason: `run ${inFlight.id} (${inFlight.event}) is still in flight` };
  const attempts = runs.filter((run) => run.producer !== "absent");
  const measured = attempts.find((run) => run.producer === "success");
  const deployed = (run) =>
    deploys.some(
      (deploy) => deploy.created_at >= run.updated_at && !["cancelled", "skipped"].includes(deploy.conclusion),
    );
  if (measured && !deployed(measured))
    return { action: "deploy", reason: `run ${measured.id} measured ${measured.head_sha}; no deploy started after it` };
  const last = attempts[0];
  if (last && now - Date.parse(last.created_at) < REFRESH_INTERVAL_MS)
    return { action: "none", reason: `run ${last.id} started ${last.created_at}, less than the refresh interval ago` };
  if (last && unchangedSince(last.head_sha))
    return { action: "none", reason: `nothing to measure changed since run ${last.id} (${last.head_sha})` };
  const linear = linearDue(state);
  const backends = linear ? "WasmGC, linear memory and native programs" : "WasmGC";
  return { action: "measure", linear, reason: `tip ${tip} is due for a full IR measurement of ${backends}` };
}

/** (#9881) Waits until the run whose last job started this one is completed: `decide` waits for a run in flight. */
export function awaitEnd({ repository, run, gh = ghWithRetry, sleep = sleepSeconds, attempts = 18 }) {
  const ended = () => JSON.parse(gh(["api", `repos/${repository}/actions/runs/${run}`])).status === "completed";
  for (let attempt = 1; !ended(); attempt++) {
    if (attempt === attempts) throw new Error(`run ${run} did not end`);
    sleep(10);
  }
}

/** Reads the state from the Actions API. */
export function readState({ repository, gh = ghWithRetry }) {
  const api = (path) => JSON.parse(gh(["api", path]));
  const tip = api(`repos/${repository}/commits/main`).sha;
  const runs = Object.entries(FULL_EVENTS)
    .flatMap(
      ([event, count]) =>
        api(
          `repos/${repository}/actions/workflows/${MEASUREMENT_WORKFLOW}/runs?branch=main&event=${event}&per_page=${count}`,
        ).workflow_runs,
    )
    .filter((run) => run.head_repository?.full_name === repository)
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
  // Older runs than the newest measured one decide nothing.
  for (const run of runs) {
    if (run.status !== "completed") continue;
    const jobs = [];
    // A full run has more than one page of jobs, the daily one more than two.
    for (let page = 1; jobs.length === (page - 1) * 100; page++)
      jobs.push(...api(`repos/${repository}/actions/runs/${run.id}/jobs?per_page=100&page=${page}`).jobs);
    const producer = jobs.find((job) => job.name === PRODUCER_JOB);
    run.producer = !producer || producer.conclusion === "skipped" ? "absent" : producer.conclusion;
    if (run.producer === "success") break;
  }
  const deploys = api(
    `repos/${repository}/actions/workflows/${DEPLOY_WORKFLOW}/runs?branch=main&per_page=20`,
  ).workflow_runs;
  const linear = api(`repos/${repository}/actions/artifacts?name=${LINEAR_ARTIFACT}&per_page=100`).artifacts.find(
    ({ workflow_run: run }) => run.head_branch === "main" && run.head_repository_id === run.repository_id,
  );
  // A tree's hash answers for any distance; the compare API stops at 300 files.
  const linearBackend = (sha) =>
    api(`repos/${repository}/git/trees/${sha}:${dirname(LINEAR_BACKEND)}`).tree.find(
      ({ path }) => path === basename(LINEAR_BACKEND),
    ).sha;
  return {
    tip,
    now: Date.now(),
    runs,
    deploys,
    linear: linear && { head_sha: linear.workflow_run.head_sha, created_at: linear.created_at },
    linearBackendChangedSince: (sha) => linearBackend(sha) !== linearBackend(tip),
    unchangedSince: (base) => unchangedSince({ repository, base, head: tip, gh }),
  };
}

/** Takes the step `decide` names. */
export function refresh({ repository, gh = ghWithRetry, log = console.log }) {
  const step = decide(readState({ repository, gh }));
  log(`${step.action}: ${step.reason}`);
  if (step.action === "measure")
    gh([
      "workflow",
      "run",
      MEASUREMENT_WORKFLOW,
      "--repo",
      repository,
      "--ref",
      "main",
      "-f",
      "compiler_path_measurement=true",
      "-f",
      `linear_memory=${step.linear}`,
    ]);
  if (step.action === "deploy") gh(["workflow", "run", DEPLOY_WORKFLOW, "--repo", repository, "--ref", "main"]);
  return step;
}

const invokedDirectly = process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  const { GITHUB_REPOSITORY: repository, ENDING_RUN: run } = process.env;
  if (run) awaitEnd({ repository, run });
  refresh({ repository });
}
