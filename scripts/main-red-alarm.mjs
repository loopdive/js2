#!/usr/bin/env node
/**
 * Start a Claude task when a workflow turns from green to red on main (#10391).
 *
 *   RUN_ID=<red run> TASK_ID=<trig_…> TASK_TOKEN=<token> node scripts/main-red-alarm.mjs
 *
 * FORCE=true raises the alarm whatever came before the run. Run by .github/workflows/main-red-alarm.yml.
 */

import { pathToFileURL } from "node:url";
import { ghWithRetry, sleepSeconds } from "./lib/gh-api-retry.mjs";

/** A check that flips with every other merge raises one alarm, not one per flip. */
const QUIET_HOURS = 3;
const RED = new Set(["failure", "timed_out", "startup_failure"]);
const RETRY_DELAYS_SECONDS = [5, 20];

const isGreen = (run) => run.conclusion === "success";
const isRed = (run) => RED.has(run.conclusion);
const finished = (run) => Date.parse(run.updated_at);

/**
 * The green run that `run` ended, or null when it is no reason for an alarm: main was red already, was red within the
 * last QUIET_HOURS, or a newer commit has been green since. Runs overlap, so they are ordered by when they finished:
 * of two red ones, exactly the first raises the alarm.
 */
export function greenBefore(run, runs) {
  const earlier = runs.filter(
    (other) => other.id !== run.id && other.event !== "pull_request" && finished(other) <= finished(run),
  );
  const greens = earlier.filter(isGreen);
  const overtaken = (red, at) =>
    greens.some((green) => green.run_number > red.run_number && finished(green) <= finished(at));
  if (overtaken(run, run)) return null;

  const reds = earlier.filter((other) => isRed(other) && !overtaken(other, other));
  const lastRed = Math.max(...reds.map(finished));
  if (finished(run) - lastRed < QUIET_HOURS * 3600_000) return null;
  const lastGreen = greens.sort((a, b) => finished(b) - finished(a))[0];
  return lastGreen && finished(lastGreen) >= lastRed ? lastGreen : null;
}

/** What the task is told. No commit or PR text: anybody can write those. */
export function message(run, failedJobs, green, repo) {
  return [
    `Workflow: ${run.name}`,
    `Roter Lauf: ${run.html_url}`,
    `Fehlgeschlagene Jobs: ${failedJobs.join(", ") || "keine, der Lauf ist als Ganzes gescheitert"}`,
    `Commit: ${run.head_sha}`,
    green
      ? `Seit dem letzten grünen Lauf (${green.html_url}): https://github.com/${repo}/compare/${green.head_sha}...${run.head_sha}`
      : "Der letzte grüne Lauf ist nicht bekannt.",
  ].join("\n");
}

/** Returns the link to the started task. A second task after an unclear answer costs less than a lost alarm. */
export async function startTask({ id, token, text }, { request = fetch, sleep = sleepSeconds } = {}) {
  for (let attempt = 0; ; attempt++) {
    const response = await request(`https://api.anthropic.com/v1/claude_code/routines/${id}/fire`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "anthropic-version": "2023-06-01",
        "content-type": "application/json",
      },
      body: JSON.stringify({ text }),
    });
    if (response.ok) return (await response.json()).claude_code_session_url;
    if (response.status < 500 || attempt === RETRY_DELAYS_SECONDS.length)
      throw new Error(`the task did not start: HTTP ${response.status} ${await response.text()}`);
    sleep(RETRY_DELAYS_SECONDS[attempt]);
  }
}

async function main({ GITHUB_REPOSITORY: repo, RUN_ID, FORCE, TASK_ID, TASK_TOKEN }) {
  const api = (path) => JSON.parse(ghWithRetry(["api", `repos/${repo}/actions/${path}`]));
  const run = api(`runs/${RUN_ID}`);
  if (!isRed(run) || run.head_branch !== "main") throw new Error(`run ${RUN_ID} is not a red run on main`);

  const history = api(`workflows/${run.workflow_id}/runs?branch=main&status=completed&per_page=100`).workflow_runs;
  const green = greenBefore(run, history);
  if (!green && FORCE !== "true") {
    console.log(`No alarm for ${run.html_url}: main did not just turn red.`);
    return;
  }
  if (!TASK_TOKEN) throw new Error("the repository secret MAIN_ALARM_TOKEN is missing, so nobody hears this alarm");
  const failedJobs = api(`runs/${RUN_ID}/jobs?per_page=100`).jobs.filter(isRed);
  const text = message(
    run,
    failedJobs.map((job) => job.name),
    green,
    repo,
  );
  console.log(`${text}\nTask: ${await startTask({ id: TASK_ID, token: TASK_TOKEN, text })}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main(process.env);
