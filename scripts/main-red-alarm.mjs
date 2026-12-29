#!/usr/bin/env node
/**
 * Tell the subscribed Claude session when a workflow turns from green to red on main (#10391).
 *
 *   RUN_ID=<red run> node scripts/main-red-alarm.mjs
 *
 * FORCE=true raises the alarm whatever came before the run. Run by .github/workflows/main-red-alarm.yml.
 */

import { pathToFileURL } from "node:url";
import { ghWithRetry } from "./lib/gh-api-retry.mjs";

/** The standing draft PR that the session subscribes to. A comment there reaches it as a message. */
export const ALARM_PR = 10177;
/** A check that flips with every other merge raises one alarm, not one per flip. */
const QUIET_HOURS = 3;
/** How many earlier runs are searched for the last time that a failed job ran. */
const HISTORY = 100;
const RED = new Set(["failure", "timed_out", "startup_failure"]);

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

/**
 * The green run that each failed job of `run` ended, for the jobs that just turned red, as `[job name, green run]`.
 * A run counts by the job, not as a whole: a merge that skips the job is green, but says nothing about it. The green
 * run is null for a job that never ran before. Without failed jobs, the run counts as a whole.
 * `jobsOf(run)` lists the jobs of a run.
 */
export function newlyRed(run, runs, jobsOf) {
  const failed = jobsOf(run).filter(isRed);
  if (failed.length === 0) {
    const green = greenBefore(run, runs);
    return green ? [["the run as a whole", green]] : [];
  }
  const earlier = runs.filter(
    (other) => other.id !== run.id && finished(other) <= finished(run) && (isGreen(other) || isRed(other)),
  );
  const judged = earlier.map((other) => [other, jobsOf(other)]);
  return failed.flatMap(({ name }) => {
    const history = judged.flatMap(([other, jobs]) => {
      const job = jobs.find((candidate) => candidate.name === name);
      return job && (isGreen(job) || isRed(job)) ? [{ ...other, conclusion: job.conclusion }] : [];
    });
    const green = greenBefore(run, history);
    return green || history.length === 0 ? [[name, green]] : [];
  });
}

/** The comment. No commit or PR text: anybody can write those, and the session reads this as its assignment. */
export function message(run, turned, repo) {
  const jobs = turned.map(([name, green]) => {
    const compare = `https://github.com/${repo}/compare/${green?.head_sha}...${run.head_sha}`;
    return `- ${name}: ${green ? `last green in ${green.html_url}, since then ${compare}` : "the last green run is not known"}`;
  });
  return [
    `**${run.name} turned red on main:** ${run.html_url}`,
    "",
    ...jobs,
    `- Commit: ${run.head_sha}`,
    "",
    'For the subscribed session: see that somebody fixes it. How is in `docs/ci-policy.md`, "When main turns red".',
  ].join("\n");
}

function main({ GITHUB_REPOSITORY: repo, RUN_ID, FORCE }) {
  const api = (path) => JSON.parse(ghWithRetry(["api", `repos/${repo}/actions/${path}`]));
  const jobsOf = ({ id }) => api(`runs/${id}/jobs?per_page=100`).jobs;
  const run = api(`runs/${RUN_ID}`);
  if (!isRed(run) || run.head_branch !== "main") throw new Error(`run ${RUN_ID} is not a red run on main`);

  const history = api(`workflows/${run.workflow_id}/runs?branch=main&status=completed&per_page=${HISTORY}`);
  const turned = newlyRed(run, history.workflow_runs, jobsOf);
  if (turned.length === 0 && FORCE !== "true") {
    console.log(`No alarm for ${run.html_url}: no job of it just turned red.`);
    return;
  }
  const unknown = jobsOf(run)
    .filter(isRed)
    .map((job) => [job.name, null]);
  const text = message(run, turned.length > 0 ? turned : unknown, repo);
  ghWithRetry(["api", `repos/${repo}/issues/${ALARM_PR}/comments`, "-f", `body=${text}`]);
  console.log(text);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.env);
