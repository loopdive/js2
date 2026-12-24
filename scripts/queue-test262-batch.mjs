// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// One test262 run for several merge-queue entries. The rules are in
// lib/queue-share.mjs; this reads the queue and its runs, and acts.
//   plan     (test262-sharded.yml)      whether this entry measures, defers, waits or skips
//   recover  (merge-group-sweeper.yml)  measures a deferred entry whose covering run is gone
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

import { MAX_ENTRIES, commitToResume, deferralOf, planStep, runState } from "./lib/queue-share.mjs";

const sha = /^[a-f0-9]{40}$/;
const minute = 60 * 1000;
const maxWait = 20 * minute;
// Every waiting entry polls on the repository's one API budget.
const pollInterval = minute;

function gh(...args) {
  return execFileSync("gh", ["api", ...args], { encoding: "utf8", timeout: 60000, maxBuffer: 8 * 1024 * 1024 });
}
function snapshot(api, repository) {
  const [owner, name] = repository.split("/");
  const fields = "position state headCommit{oid parents(first:1){nodes{oid}}}";
  function read(selection, cursor) {
    const query = `query($owner:String!,$name:String!${cursor ? ",$cursor:String!" : ""}){
      repository(owner:$owner,name:$name){defaultBranchRef{name target{oid}} ${selection}}
    }`;
    const args = ["graphql", "-f", "query=" + query, "-f", "owner=" + owner, "-f", "name=" + name];
    if (cursor) args.push("-f", "cursor=" + cursor);
    const result = JSON.parse(api(...args));
    if (result.errors?.length) throw Error(result.errors[0].message);
    return result.data.repository;
  }

  // Some installation tokens can read PRs but not Repository.mergeQueue.
  let repo;
  try {
    repo = read(`mergeQueue(branch:"main"){entries(first:${2 * MAX_ENTRIES}){nodes{${fields}}}}`);
  } catch (error) {
    if (!/Resource not accessible by integration/.test(error.message)) throw error;
  }
  if (!repo?.mergeQueue) {
    const nodes = [];
    let cursor;
    do {
      const page = read(
        `pullRequests(first:100,states:OPEN,baseRefName:"main"${cursor ? ",after:$cursor" : ""}){
        nodes{mergeQueueEntry{${fields}}} pageInfo{hasNextPage endCursor}}`,
        cursor,
      );
      if (repo && repo.defaultBranchRef.target.oid !== page.defaultBranchRef.target.oid)
        throw Error("main moved during queue lookup");
      repo = page;
      for (const { mergeQueueEntry: entry } of page.pullRequests.nodes) {
        if (!entry) continue;
        if (nodes.some(({ position }) => position === entry.position)) throw Error("ambiguous queue position");
        nodes.push(entry);
      }
      const { hasNextPage, endCursor } = page.pullRequests.pageInfo;
      if (!hasNextPage) break;
      if (!endCursor || endCursor === cursor) throw Error("invalid PR cursor");
      cursor = endCursor;
    } while (true);
    nodes.sort((x, y) => x.position - y.position);
    repo.mergeQueue = { entries: { nodes } };
  }
  // (#9070) A failed entry stays listed for a while, but the queue builds the next one without it.
  const { entries } = repo.mergeQueue;
  entries.nodes = entries.nodes.filter((entry) => entry.state !== "UNMERGEABLE").slice(0, MAX_ENTRIES);

  // The GraphQL configuration field can require elevated permissions.
  const rules = JSON.parse(api("repos/" + repository + "/rules/branches/main")).filter((r) => r.type === "merge_queue");
  const config = rules.length === 1 && rules[0].parameters;
  if (Number.isSafeInteger(config?.check_response_timeout_minutes) && Number.isSafeInteger(config.max_entries_to_merge))
    repo.mergeQueue.configuration = {
      mergingStrategy: config.grouping_strategy,
      maximumEntriesToBuild: config.max_entries_to_build,
      maximumEntriesToMerge: config.max_entries_to_merge,
      checkResponseTimeout: config.check_response_timeout_minutes * 60,
    };
  return repo;
}
function readJobs(api, root, runId) {
  return api(
    root + "/actions/runs/" + runId + "/jobs?per_page=100",
    "--paginate",
    "--jq",
    ".jobs[] | {name, conclusion, completed_at}",
  )
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}
/** One line for the job's log: without it, nobody can tell why an entry measured on its own. */
function describeQueue(repo) {
  const entries = repo.mergeQueue.entries.nodes.map(
    ({ position, state, headCommit }) =>
      `${position} ${state} ${headCommit?.oid.slice(0, 9)} on ${headCommit?.parents.nodes[0]?.oid.slice(0, 9)}`,
  );
  return `main ${repo.defaultBranchRef.target.oid.slice(0, 9)}; queue: ${entries.join(", ")}`;
}
function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** The test262 run of a commit, and what it means for the queue. */
function runReader(api, root) {
  // A covering run does not stop covering before it completes, and a deferral is final.
  const known = new Map();
  /** The commit's one queue run; undefined when there is none, or more than one. */
  function run(commit) {
    const { workflow_runs: runs } = JSON.parse(
      api(root + "/actions/workflows/test262-sharded.yml/runs?event=merge_group&head_sha=" + commit + "&per_page=100"),
    );
    const exact = runs.filter(
      (r) =>
        r.event === "merge_group" &&
        r.head_sha === commit &&
        /^gh-readonly-queue\/main\/pr-\d+-[a-f0-9]+$/.test(r.head_branch) &&
        r.path === ".github/workflows/test262-sharded.yml" &&
        Number.isSafeInteger(r.id),
    );
    return exact.length === 1 ? exact[0] : undefined;
  }
  const jobs = (commit) => readJobs(api, root, run(commit).id);
  function state(commit) {
    if (known.get(commit) === "deferred") return "deferred";
    const current = run(commit);
    if (known.get(commit) === "covers" && current?.status !== "completed") return "covers";
    const result = runState(current, current ? readJobs(api, root, current.id) : []);
    known.set(commit, result);
    return result;
  }
  return { run, jobs, state };
}

/** Polls until the entry stops waiting. */
function awaitStep(env, api, state, { sleep, now }) {
  const started = now();
  const plan = { ownChangeIsNeutral: env.OWN_SHARDS === "false", waiting: false };
  let freeSince;
  while (true) {
    const repo = snapshot(api, env.GITHUB_REPOSITORY);
    let asked = false;
    const step = planStep(repo, env.GITHUB_SHA, {
      ...plan,
      state,
      expired: now() - started >= maxWait,
      freeFor() {
        asked = true;
        return now() - (freeSince ??= now());
      },
    });
    if (step.action !== "wait") return { ...step, repo };
    if (!asked) freeSince = undefined;
    if (!plan.waiting) console.log("Waiting for the test262 run ahead to land before measuring.");
    plan.waiting = true;
    sleep(pollInterval);
  }
}

function plan(env, api, root, writeOutput, clock) {
  // The workflow asks only then; a retry always measures.
  if (env.GITHUB_EVENT_NAME !== "merge_group" || env.GITHUB_RUN_ATTEMPT !== "1") return;
  const runs = runReader(api, root);
  const { action, tip, repo } = awaitStep(env, api, runs.state, clock);
  console.log("Step: " + action + "; " + describeQueue(repo));
  if (action === "skip") {
    console.log("Everything below this entry has landed and its own change cannot move Test262.");
    writeOutput(env.GITHUB_OUTPUT, "neutral=true\n");
  }
  if (action !== "defer") return;
  // Recovery must be able to resolve this exact run unambiguously.
  if (String(runs.run(env.GITHUB_SHA)?.id) !== env.GITHUB_RUN_ID) return;
  // Do not defer the PR installing recovery before it reaches main.
  const installed = api(
    root + "/contents/scripts/lib/queue-share.mjs?ref=" + repo.defaultBranchRef.target.oid,
    "--jq",
    ".sha",
  );
  if (!sha.test(installed.trim())) return;
  console.log("Deferring entry " + env.GITHUB_SHA + " to the shared Test262 run on " + tip);
  writeOutput(env.GITHUB_OUTPUT, "deferred=" + tip + "\n");
}

function recover(env, api, root) {
  const { run, jobs, state } = runReader(api, root);
  const commit = commitToResume(snapshot(api, env.GITHUB_REPOSITORY), {
    state,
    deferredAt: (deferred) => Date.parse(deferralOf(jobs(deferred)).completed_at),
    now: Date.now(),
  });
  const deferred = commit && run(commit);
  // GitHub reruns only a completed run; its completion triggers the next sweep.
  if (deferred?.status !== "completed") return;
  // Rerun the immutable original event. Attempt two always measures on its own.
  console.log("Resuming Test262 on " + commit + " via run " + deferred.id);
  if (env.DRY_RUN !== "1") api("-X", "POST", root + "/actions/runs/" + deferred.id + "/rerun");
}

export function coordinate(
  mode,
  env,
  api,
  writeOutput = appendFileSync,
  clock = { sleep: sleepSync, now: () => Date.now() },
) {
  const root = "repos/" + env.GITHUB_REPOSITORY;
  if (mode === "plan") plan(env, api, root, writeOutput, clock);
  else if (mode === "recover") recover(env, api, root);
  else throw new Error("expected plan or recover");
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    coordinate(process.argv[2], process.env, gh);
  } catch (error) {
    if (process.argv[2] !== "plan") throw error;
    console.warn("::warning::Batch proof unavailable. Run this group independently.", error.message);
  }
}
