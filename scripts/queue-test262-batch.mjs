// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Two-entry HEADGREEN batches. Never publish a verdict on an unmeasured prefix.
// Only the first two entries can share a run, however many the queue builds
// (#8819): a tip that deferred in turn would leave the head without a verdict.
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const sha = /^[a-f0-9]{40}$/;
const path = ".github/workflows/test262-sharded.yml";
const marker = /^merge shard reports deferred to ([0-9a-f]{40})$/;
const ttl = 30 * 60 * 1000;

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
  if (!Number.isFinite(Date.parse(run.created_at)) || now - Date.parse(run.created_at) >= ttl) return true;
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
    repo = read(`mergeQueue(branch:"main"){entries(first:2){nodes{${fields}}}}`);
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
        if (entry?.position !== 1 && entry?.position !== 2) continue;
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
export function coordinate(mode, env, api, writeOutput = appendFileSync) {
  const root = "repos/" + env.GITHUB_REPOSITORY;
  const repo = snapshot(api, env.GITHUB_REPOSITORY);
  const runs = (head) =>
    JSON.parse(
      api(root + "/actions/workflows/test262-sharded.yml/runs?event=merge_group&head_sha=" + head + "&per_page=100"),
    ).workflow_runs;
  if (mode === "plan") {
    const tip = successor(repo, env.GITHUB_SHA);
    if (!tip || !selectTip(repo, env, runs(tip))) return;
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
  const head = repo.mergeQueue?.entries?.nodes?.[0]?.headCommit?.oid;
  if (!sha.test(head)) return;
  const prefixRuns = runs(head).filter((r) => exact(r, head));
  if (prefixRuns.length !== 1) return;
  const [run] = prefixRuns;
  if (run.status !== "completed" || run.run_attempt !== 1 || run.conclusion !== "success") return;
  const jobs = api(
    root + "/actions/runs/" + run.id + "/jobs?per_page=30",
    "--paginate",
    "--jq",
    ".jobs[] | {name, conclusion}",
  )
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line));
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
