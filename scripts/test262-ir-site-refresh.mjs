// Keeps the site's IR standalone test262 figures at most about four hours behind main (#8155, #8636, #9060).
//
// The site publishes the newest FULL-corpus IR measurement (scripts/test262-ir-site-measurements.mjs).
// test262-ir-site-refresh.yml runs this after every Test262 Sharded run on main, so after every merge
// (#9060), and on a schedule. Each call takes one step:
//   wait     a dispatched or scheduled Test262 Sharded run is still in flight
//   deploy   the newest full measurement finished but no Pages deploy started after it
//   measure  something that can change a result changed on main since the last attempt, and that attempt started
//            REFRESH_INTERVAL_MS ago or longer: dispatch an IR-only full measurement (compiler_path_measurement, no promotion)
//   none     nothing is due. A failed attempt counts as one, so a real failure cannot loop.
//
// It does so for each lane of LANES: WasmGC, and once a day linear memory (#9211). One lane measures at a time: two
// full runs would only take the runners from each other (#9667).
//
// Usage: node scripts/test262-ir-site-refresh.mjs   (GITHUB_REPOSITORY and GH_TOKEN set)
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ghWithRetry } from "./lib/gh-api-retry.mjs";
import { unchangedSince } from "./test262-unchanged-since.mjs";

export const MEASUREMENT_WORKFLOW = "test262-sharded.yml";
export const DEPLOY_WORKFLOW = "deploy-pages.yml";
/** The job that uploads a full IR measurement (test262-sharded.yml), as in test262-ir-site-measurements.mjs. */
export const PRODUCER_JOB = "merge complete IR standalone measurement";
const HOUR_MS = 60 * 60 * 1000;
/** Project-lead decision of 2026-12-24 (#9060; six hours before, #8636). */
export const REFRESH_INTERVAL_MS = 2 * HOUR_MS;
/** The run title of a linear measurement (`run-name` in test262-sharded.yml). */
export const LINEAR_TITLE = "Test262 IR measurement, linear memory";
/** Each lane's interval, the dispatch inputs that name it, and which runs are its own. */
export const LANES = {
  wasmgc: { intervalMs: REFRESH_INTERVAL_MS, inputs: [], owns: (run) => run.display_title !== LINEAR_TITLE },
  linear: {
    intervalMs: 24 * HOUR_MS,
    inputs: ["-f", "measurement_target=linear"],
    owns: (run) => run.display_title === LINEAR_TITLE,
  },
};
/** Events whose Test262 Sharded run on main can measure the full IR corpus, and how many of each to read: more than a day's. */
const FULL_EVENTS = { workflow_dispatch: 30, schedule: 2 };

const isInFlight = (run) => run.status !== "completed";

/**
 * The next step, from plain data.
 * @param {object} state
 * @param {number} state.intervalMs the least time between the starts of two attempts
 * @param {string} state.tip main's tip commit
 * @param {number} state.now epoch milliseconds
 * @param {Array<{id:number,event:string,status:string,head_sha:string,created_at:string,updated_at:string,producer?:string}>} state.runs
 *   recent dispatched and scheduled Test262 Sharded runs on main, newest first; `producer` is the IR producer job's
 *   conclusion for a completed run ("success", "failure", … or "absent" when the run had no such job)
 * @param {Array<{created_at:string,conclusion:string|null}>} state.deploys recent Deploy GitHub Pages runs
 * @param {(sha:string)=>boolean} state.unchangedSince whether main has nothing new to measure since a commit
 * @returns {{action:"wait"|"measure"|"deploy"|"none", reason:string}}
 */
export function decide({ intervalMs, tip, now, runs, deploys, unchangedSince }) {
  const inFlight = runs.find(isInFlight);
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
  if (last && now - Date.parse(last.created_at) < intervalMs)
    return { action: "none", reason: `run ${last.id} started ${last.created_at}, less than the refresh interval ago` };
  if (last && unchangedSince(last.head_sha))
    return { action: "none", reason: `nothing to measure changed since run ${last.id} (${last.head_sha})` };
  return { action: "measure", reason: `tip ${tip} is due for a full IR measurement` };
}

/** Reads one state per lane from the Actions API. */
export function readStates({ repository, gh = ghWithRetry }) {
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
  const deploys = api(
    `repos/${repository}/actions/workflows/${DEPLOY_WORKFLOW}/runs?branch=main&per_page=20`,
  ).workflow_runs;
  return Object.entries(LANES).map(([lane, { intervalMs, owns }]) => ({
    lane,
    intervalMs,
    tip,
    now: Date.now(),
    runs: withProducers(api, repository, runs.filter(owns)),
    deploys,
    unchangedSince: (base) => unchangedSince({ repository, base, head: tip, gh }),
  }));
}

/** Notes the producer job's conclusion on `runs`, newest first. Older runs than the newest measured one decide nothing. */
function withProducers(api, repository, runs) {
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
  return runs;
}

/** Takes the step `decide` names for each lane, with one deploy at most, and returns the steps by lane. */
export function refresh({ repository, gh = ghWithRetry, log = console.log }) {
  const steps = {};
  const dispatch = (workflow, ...inputs) =>
    gh(["workflow", "run", workflow, "--repo", repository, "--ref", "main", ...inputs]);
  const states = readStates({ repository, gh });
  let isMeasuring = states.some(({ runs }) => runs.some(isInFlight));
  for (const { lane, ...state } of states) {
    const due = decide(state);
    const step =
      due.action === "measure" && isMeasuring ? { action: "wait", reason: "another lane is measuring" } : due;
    isMeasuring ||= step.action === "measure";
    log(`${lane}: ${step.action}: ${step.reason}`);
    if (step.action === "measure")
      dispatch(MEASUREMENT_WORKFLOW, "-f", "compiler_path_measurement=true", ...LANES[lane].inputs);
    steps[lane] = step.action;
  }
  if (Object.values(steps).includes("deploy")) dispatch(DEPLOY_WORKFLOW);
  return steps;
}

const invokedDirectly = process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) refresh({ repository: process.env.GITHUB_REPOSITORY });
