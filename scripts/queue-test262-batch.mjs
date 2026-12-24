// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Two-entry HEADGREEN batches. Never publish a verdict on an unmeasured prefix.
// Only the first two entries can share a run, however many the queue builds
// (#8819): a tip that deferred in turn would leave the head without a verdict.
// An entry that starts while the one ahead is already measuring waits for it to
// land instead of measuring beside it (#8956). It holds one runner, not the
// whole matrix, and then shares the run of the entry that starts next.
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const sha = /^[a-f0-9]{40}$/;
const path = ".github/workflows/test262-sharded.yml";
const marker = /^merge shard reports deferred to ([0-9a-f]{40})$/;
const irShard = /^test262 IR standalone measurement shard \d+$/;
const minute = 60 * 1000;
const ttl = 30 * minute;
const maxWait = 20 * minute;
// The time GitHub gets to start the next group once this one leads the queue.
const successorGrace = 3 * minute;
const pollInterval = minute / 2;

export function successor(repo, head) {
  const queue = repo?.mergeQueue;
  const config = queue?.configuration;
  const [a, b] = queue?.entries?.nodes ?? [];
  if (
    config?.mergingStrategy !== "HEADGREEN" ||
    !(config.maximumEntriesToBuild >= 2) ||
    !(config.maximumEntriesToMerge >= 2) ||
    !(config.checkResponseTimeout >= 5400) ||
    !sha.test(head) ||
    a?.position !== 1 ||
    b?.position !== 2 ||
    a.state !== "AWAITING_CHECKS" ||
    b.state !== "AWAITING_CHECKS" ||
    a.headCommit?.oid !== head ||
    !sha.test(repo.defaultBranchRef?.target?.oid) ||
    repo.defaultBranchRef.name !== "main" ||
    a.headCommit.parents?.nodes?.[0]?.oid !== repo.defaultBranchRef.target.oid ||
    b.headCommit?.parents?.nodes?.[0]?.oid !== head ||
    !sha.test(b.headCommit?.oid) ||
    b.headCommit.oid === head
  )
    return null;
  return b.headCommit.oid;
}

function exact(run, head) {
  return (
    run.event === "merge_group" &&
    run.head_sha === head &&
    /^gh-readonly-queue\/main\/pr-\d+-[a-f0-9]+$/.test(run.head_branch) &&
    run.path === path &&
    Number.isSafeInteger(run.id)
  );
}

export function selectTip(repo, env, runs) {
  if (env.GITHUB_EVENT_NAME !== "merge_group" || env.GITHUB_RUN_ATTEMPT !== "1" || env.BATCH_DISABLED === "true")
    return null;
  const tip = successor(repo, env.GITHUB_SHA);
  if (!tip) return null;
  const candidates = runs.filter((r) => exact(r, tip));
  return candidates.length === 1 &&
    candidates[0].head_branch.endsWith("-" + env.GITHUB_SHA) &&
    candidates[0].run_attempt === 1 &&
    ["queued", "in_progress", "waiting", "pending", "requested"].includes(candidates[0].status)
    ? tip
    : null;
}

// What an entry does about test262: measure, wait for the entry ahead, defer to
// the next one, or skip because all it is stacked on has landed and its own
// change cannot move test262. Every state this does not recognise measures.
export function planStep(repo, env, { waiting, leadingFor, tipRuns, aheadIsMeasuring }) {
  const { nodes } = repo.mergeQueue.entries;
  const own = nodes.find((entry) => entry?.headCommit?.oid === env.GITHUB_SHA);
  if (!own) return { action: "measure" };
  const parent = own.headCommit.parents?.nodes?.[0]?.oid;
  const ownChangeIsNeutral = env.OWN_SHARDS === "false";
  if (own.position === 1 && parent === repo.defaultBranchRef.target.oid) {
    if (ownChangeIsNeutral) return { action: "skip" };
    const tip = selectTip(repo, env, tipRuns(successor(repo, env.GITHUB_SHA)));
    if (tip) return { action: "defer", tip };
    return { action: waiting && nodes[1] && leadingFor < successorGrace ? "wait" : "measure" };
  }
  // Main and the queue positions do not move in one step, so a wait goes on.
  if (waiting) return { action: "wait" };
  const worthWaiting = ownChangeIsNeutral || Boolean(nodes[2]);
  return {
    action:
      own.position === 2 && parent === nodes[0]?.headCommit?.oid && worthWaiting && aheadIsMeasuring(parent)
        ? "wait"
        : "measure",
  };
}

// A green tip may merge the pair. A red, missing or rebuilt one needs an
// independent prefix verdict. The existing sweeper also bounds a lost event
// or a queue implementation that waits for the prefix despite HEADGREEN.
export function shouldResume(repo, run, jobs, tipRuns, now) {
  const first = repo?.mergeQueue?.entries?.nodes?.[0];
  const head = first?.headCommit?.oid;
  if (
    !sha.test(head) ||
    first.position !== 1 ||
    first.state !== "AWAITING_CHECKS" ||
    !exact(run, head) ||
    run.run_attempt !== 1 ||
    run.status !== "completed" ||
    run.conclusion !== "success" ||
    jobs.some((j) => j.name === "merge shard reports")
  )
    return false;
  const deferred = jobs.filter((j) => marker.test(j.name) && j.conclusion === "success");
  if (deferred.length !== 1) return false;
  const tip = marker.exec(deferred[0].name)[1];
  const deferredAt = Date.parse(deferred[0].completed_at);
  if (!Number.isFinite(deferredAt) || now - deferredAt >= ttl) return true;
  const second = repo.mergeQueue.entries.nodes[1];
  if (second?.headCommit?.oid === tip && ["MERGEABLE", "LOCKED"].includes(second.state)) return false;
  if (tip !== successor(repo, head)) return true;
  const matches = tipRuns.filter((r) => exact(r, tip));
  return matches.length !== 1 || (matches[0].status === "completed" && matches[0].conclusion !== "success");
}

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
    repo = read(`mergeQueue(branch:"main"){entries(first:3){nodes{${fields}}}}`);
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
        if (!entry || entry.position > 3) continue;
        if (nodes[entry.position - 1]) throw Error("ambiguous queue position");
        nodes[entry.position - 1] = entry;
      }
      const { hasNextPage, endCursor } = page.pullRequests.pageInfo;
      if (!hasNextPage) break;
      if (!endCursor || endCursor === cursor) throw Error("invalid PR cursor");
      cursor = endCursor;
    } while (true);
    repo.mergeQueue = { entries: { nodes } };
  }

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
function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** Polls until the entry stops waiting; a wait that runs out measures. */
function awaitStep(env, api, runs, root, { sleep, now }) {
  const started = now();
  let waiting = false;
  let leadingSince;
  while (now() - started < maxWait) {
    const repo = snapshot(api, env.GITHUB_REPOSITORY);
    if (repo.mergeQueue.entries.nodes[0]?.headCommit?.oid === env.GITHUB_SHA) leadingSince ??= now();
    const step = planStep(repo, env, {
      waiting,
      leadingFor: now() - leadingSince,
      tipRuns: (tip) => (tip ? runs(tip) : []),
      aheadIsMeasuring(head) {
        const [run, ...others] = runs(head).filter((r) => exact(r, head));
        return Boolean(run) && others.length === 0 && readJobs(api, root, run.id).some((job) => irShard.test(job.name));
      },
    });
    if (step.action !== "wait") return { ...step, repo };
    if (!waiting) console.log("Waiting for the entry ahead to land before measuring.");
    waiting = true;
    sleep(pollInterval);
  }
  return { action: "measure" };
}

export function coordinate(
  mode,
  env,
  api,
  writeOutput = appendFileSync,
  clock = { sleep: sleepSync, now: () => Date.now() },
) {
  const root = "repos/" + env.GITHUB_REPOSITORY;
  const runs = (head) =>
    JSON.parse(
      api(root + "/actions/workflows/test262-sharded.yml/runs?event=merge_group&head_sha=" + head + "&per_page=100"),
    ).workflow_runs;
  if (mode === "plan") {
    const { action, tip, repo } = awaitStep(env, api, runs, root, clock);
    if (action === "skip") {
      console.log("Everything below this entry has landed and its own change cannot move Test262.");
      writeOutput(env.GITHUB_OUTPUT, "neutral=true\n");
    }
    if (action !== "defer") return;
    // Recovery must be able to resolve this exact run unambiguously.
    const own = runs(env.GITHUB_SHA).filter((r) => exact(r, env.GITHUB_SHA));
    if (own.length !== 1 || String(own[0].id) !== env.GITHUB_RUN_ID) return;
    // Do not defer the PR installing recovery before it reaches main.
    const installed = api(
      root + "/contents/scripts/queue-test262-batch.mjs?ref=" + repo.defaultBranchRef.target.oid,
      "--jq",
      ".sha",
    );
    if (!sha.test(installed.trim())) return;
    console.log("Deferring prefix " + env.GITHUB_SHA + " to combined Test262 run " + tip);
    writeOutput(env.GITHUB_OUTPUT, "deferred=" + tip + "\n");
    return;
  }
  if (mode !== "recover") throw new Error("expected plan or recover");
  const repo = snapshot(api, env.GITHUB_REPOSITORY);
  const head = repo.mergeQueue?.entries?.nodes?.[0]?.headCommit?.oid;
  if (!sha.test(head)) return;
  const prefixRuns = runs(head).filter((r) => exact(r, head));
  if (prefixRuns.length !== 1) return;
  const [run] = prefixRuns;
  if (run.status !== "completed" || run.run_attempt !== 1 || run.conclusion !== "success") return;
  const jobs = readJobs(api, root, run.id);
  const tip = successor(repo, head);
  if (!shouldResume(repo, run, jobs, tip ? runs(tip) : [], Date.now())) return;
  // Rerun the immutable original event. Attempt two always measures on its own.
  console.log("Resuming Test262 on " + head + " via run " + run.id);
  if (env.DRY_RUN !== "1") api("-X", "POST", root + "/actions/runs/" + run.id + "/rerun");
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    coordinate(process.argv[2], process.env, gh);
  } catch (error) {
    if (process.argv[2] !== "plan") throw error;
    console.warn("::warning::Batch proof unavailable. Run this group independently.", error.message);
  }
}
