// Keeps the site's IR standalone test262 figures at main's tip (#8155).
//
// The site publishes the newest FULL-corpus IR measurement (scripts/test262-ir-site-measurements.mjs).
// Before #8155 only the daily schedule produced one, so every merge of the day was missing from the
// headline. test262-ir-site-refresh.yml runs this after every push to main, after every Test262 Sharded
// run on main, and on a short schedule as a fallback. Each call takes one step toward "main's tip is
// measured and deployed":
//   wait     a dispatched Test262 Sharded run (or the tip's scheduled one) is still in flight; its
//            completion calls this again, so at most one refresh measurement runs at a time and a burst
//            of merges drains to the newest tip instead of queuing one run per merge
//   measure  dispatch an IR-only full measurement of main (compiler_path_measurement, no promotion)
//   deploy   the tip's measurement finished but no Pages deploy started after it
//   none     the tip is measured and deployed, or its measurement was attempted and failed (the next
//            merge tries again; retrying the same commit would loop on a real failure)
//
// Usage: node scripts/test262-ir-site-refresh.mjs   (GITHUB_REPOSITORY and GH_TOKEN set)
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ghWithRetry } from "./lib/gh-api-retry.mjs";

export const MEASUREMENT_WORKFLOW = "test262-sharded.yml";
export const DEPLOY_WORKFLOW = "deploy-pages.yml";
/** The job that uploads a full IR measurement (test262-sharded.yml), as in test262-ir-site-measurements.mjs. */
export const PRODUCER_JOB = "merge complete IR standalone measurement";
/** Shard concurrency of a refresh run: half the daily run's 40, so the merge queue keeps runners. */
export const REFRESH_MAX_PARALLEL = 20;
/** Events whose Test262 Sharded run on main measures the full IR corpus. */
const FULL_EVENTS = new Set(["workflow_dispatch", "schedule"]);

/**
 * The next step, from plain data.
 * @param {object} state
 * @param {string} state.tip main's tip commit
 * @param {Array<{id:number,event:string,status:string,head_sha:string,updated_at:string,producer?:string}>} state.runs
 *   recent Test262 Sharded runs on main; `producer` is the IR producer job's conclusion for a completed
 *   run of the tip ("success", "failure", … or "absent" when the run had no such job)
 * @param {Array<{created_at:string,conclusion:string|null}>} state.deploys recent Deploy GitHub Pages runs
 * @returns {{action:"wait"|"measure"|"deploy"|"none", reason:string}}
 */
export function decide({ tip, runs, deploys }) {
  const inFlight = runs.find(
    (run) =>
      run.status !== "completed" &&
      (run.event === "workflow_dispatch" || (run.event === "schedule" && run.head_sha === tip)),
  );
  if (inFlight) return { action: "wait", reason: `run ${inFlight.id} (${inFlight.event}) is still in flight` };
  const attempts = runs.filter(
    (run) => run.head_sha === tip && FULL_EVENTS.has(run.event) && run.producer && run.producer !== "absent",
  );
  if (attempts.length === 0) return { action: "measure", reason: `tip ${tip} has no full IR measurement` };
  const measured = attempts
    .filter((run) => run.producer === "success")
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at))[0];
  if (!measured) return { action: "none", reason: `the IR measurement of tip ${tip} failed; the next merge retries` };
  const deployed = deploys.some(
    (deploy) => deploy.created_at >= measured.updated_at && !["cancelled", "skipped"].includes(deploy.conclusion),
  );
  return deployed
    ? { action: "none", reason: `tip ${tip} is measured (run ${measured.id}) and deployed` }
    : { action: "deploy", reason: `run ${measured.id} measured tip ${tip}; no deploy started after it` };
}

/** Reads the state from the Actions API. Only the tip's completed runs need their jobs listed. */
export function readState({ repository, gh = ghWithRetry }) {
  const api = (path) => JSON.parse(gh(["api", path]));
  const tip = api(`repos/${repository}/commits/main`).sha;
  const runs = api(
    `repos/${repository}/actions/workflows/${MEASUREMENT_WORKFLOW}/runs?branch=main&per_page=50`,
  ).workflow_runs.filter((run) => run.head_repository?.full_name === repository);
  for (const run of runs) {
    if (run.head_sha !== tip || run.status !== "completed" || !FULL_EVENTS.has(run.event)) continue;
    const jobs = api(`repos/${repository}/actions/runs/${run.id}/jobs?per_page=100`).jobs;
    const producer = jobs.find((job) => job.name === PRODUCER_JOB);
    run.producer = !producer || producer.conclusion === "skipped" ? "absent" : producer.conclusion;
  }
  const deploys = api(
    `repos/${repository}/actions/workflows/${DEPLOY_WORKFLOW}/runs?branch=main&per_page=20`,
  ).workflow_runs;
  return { tip, runs, deploys };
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
      `measurement_max_parallel=${REFRESH_MAX_PARALLEL}`,
    ]);
  if (step.action === "deploy") gh(["workflow", "run", DEPLOY_WORKFLOW, "--repo", repository, "--ref", "main"]);
  return step;
}

const invokedDirectly = process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) refresh({ repository: process.env.GITHUB_REPOSITORY });
