#!/usr/bin/env node
/**
 * Run the merge queue's own checks on a pull request before it is queued (#9498).
 *
 *   node scripts/queue-check.mjs start <PR>          what the label `queue-check` runs
 *   node scripts/queue-check.mjs report <workflow>   the last job of each started workflow
 *
 * `start` merges the PR's head into the current main on the branch queue-check/<PR>, as the queue would, and starts
 * the workflows in CHECKS there. Each one is a commit status of the PR's head: pending until `report` has the result,
 * and red or pending keeps the auto-enqueue away (scripts/enqueue-green-prs.mjs).
 */

import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { UPSTREAM_REPO } from "./lib/open-pr-issue-files.mjs";

export const LABEL = "queue-check";
const BRANCH_PREFIX = "queue-check/";

/** The workflows with a required check, and what makes a dispatched run measure what a queue run does. */
export const CHECKS = {
  "ci.yml": { context: "queue check: CI", inputs: { queue_check: "true" } },
  "test262-sharded.yml": {
    context: "queue check: test262",
    inputs: { queue_check: "true", compiler_path_measurement: "true" },
  },
};

function ghApi(method, path, body) {
  const args = ["api", "--method", method, `repos/${process.env.GITHUB_REPOSITORY || UPSTREAM_REPO}/${path}`];
  const input = body && JSON.stringify(body);
  const out = execFileSync("gh", input ? [...args, "--input", "-"] : args, {
    input,
    encoding: "utf8",
    stdio: ["pipe", "pipe", "pipe"],
  });
  return out.trim() ? JSON.parse(out) : null;
}

const reasonOf = (error) => String(error?.stderr || error?.message || error).split("\n")[0];

function setStatus(api, sha, context, state, description, url) {
  // GitHub refuses a description of more than 140 characters.
  api("POST", `statuses/${sha}`, { state, context, description: description.slice(0, 140), target_url: url });
}

const openRuns = (api, branch) =>
  api("GET", `actions/runs?branch=${encodeURIComponent(branch)}&per_page=100`).workflow_runs.filter(
    (run) => run.status !== "completed",
  );

/** For a branch or label that may not be there. */
function remove(api, path) {
  try {
    api("DELETE", path);
  } catch {
    // It was not there.
  }
}

/** Makes `branch` the merge of `head` into main, with main as the first parent. */
function mergeIntoMain(api, branch, head) {
  const main = api("GET", "git/ref/heads/main").object.sha;
  remove(api, `git/refs/heads/${branch}`);
  api("POST", "git/refs", { ref: `refs/heads/${branch}`, sha: main });
  try {
    if (!api("POST", "merges", { base: branch, head })) throw new Error("main already contains this head");
  } catch (error) {
    remove(api, `git/refs/heads/${branch}`);
    throw error;
  }
}

export function start(number, api = ghApi) {
  const { head } = api("GET", `pulls/${number}`);
  const branch = `${BRANCH_PREFIX}${number}`;
  // The label is a button: it goes off at once, so setting it again starts a new check.
  remove(api, `issues/${number}/labels/${LABEL}`);
  for (const run of openRuns(api, branch)) api("POST", `actions/runs/${run.id}/cancel`);

  const mark = (state, description) => {
    try {
      for (const [file, { context }] of Object.entries(CHECKS))
        setStatus(api, head.sha, context, state, description, `${head.repo.html_url}/actions/workflows/${file}`);
    } catch (error) {
      // Not worth stopping for: `report` sets the result, and an error must show its own cause.
      console.warn(`queue-check: no "${state}" status on #${number}: ${reasonOf(error)}`);
    }
  };
  try {
    mergeIntoMain(api, branch, head.sha);
    mark("pending", `Runs on ${branch}, this head merged into main`);
    for (const [file, { inputs }] of Object.entries(CHECKS))
      api("POST", `actions/workflows/${file}/dispatches`, { ref: branch, inputs });
  } catch (error) {
    mark("error", `Did not start: ${reasonOf(error)}`);
    throw error;
  }
}

/** `needs` is the workflow's `needs` context: the jobs that gate the queue, each with its result. */
export function report(file, { needs, sha, branch, runId, url }, api = ghApi) {
  const { context } = CHECKS[file];
  // A later `start` moved the branch: its own runs answer.
  if (api("GET", `git/ref/heads/${branch}`).object.sha !== sha) return;
  const head = api("GET", `commits/${sha}`).parents[1].sha;
  const red = Object.entries(needs).filter(([, { result }]) => result !== "success");
  const description = red.length ? red.map(([job, { result }]) => `${job}: ${result}`).join(", ") : "Passed";
  setStatus(api, head, context, red.length ? "failure" : "success", description, url);

  // The other workflow still needs the branch to report.
  if (openRuns(api, branch).every((run) => run.id === runId)) remove(api, `git/refs/heads/${branch}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [command, target] = process.argv.slice(2);
  const env = process.env;
  if (command === "start" && /^\d+$/.test(target)) start(Number(target));
  else if (command === "report" && target in CHECKS)
    report(target, {
      needs: JSON.parse(env.NEEDS),
      sha: env.GITHUB_SHA,
      branch: env.GITHUB_REF_NAME,
      runId: Number(env.GITHUB_RUN_ID),
      url: `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`,
    });
  else {
    console.error("usage: node scripts/queue-check.mjs start <PR> | report <ci.yml|test262-sharded.yml>");
    process.exit(2);
  }
}
