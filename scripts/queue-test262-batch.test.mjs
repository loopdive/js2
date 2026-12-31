// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { commitToResume, planStep, queueChain, runState } from "./lib/queue-share.mjs";
import { coordinate } from "./queue-test262-batch.mjs";

const [main, a, b, c, d] = ["1", "a", "b", "c", "d"].map((digit) => digit.repeat(40));
const minute = 60000;
const entry = (position, oid, parent) => ({
  position,
  state: "AWAITING_CHECKS",
  headCommit: { oid, parents: { nodes: [{ oid: parent }] } },
});
/** A queue that builds four entries, holding `commits` stacked on `tip` of main. */
const queue = (commits, tip = main) => ({
  defaultBranchRef: { name: "main", target: { oid: tip } },
  mergeQueue: {
    configuration: {
      mergingStrategy: "HEADGREEN",
      maximumEntriesToBuild: 4,
      maximumEntriesToMerge: 5,
      checkResponseTimeout: 7200,
    },
    entries: { nodes: commits.map((oid, i) => entry(i + 1, oid, commits[i - 1] ?? tip)) },
  },
});
const pair = queue([a, b]);
const states = (table) => (commit) => table[commit] ?? "absent";
const plan = (repo, own, table, options = {}) =>
  planStep(repo, own, { waiting: false, expired: false, freeFor: () => 0, state: states(table), ...options });
const resume = (repo, table, deferredFor = 1, live = []) =>
  commitToResume(repo, {
    state: states(table),
    live: (commit) => live.includes(commit),
    deferredAt: () => 0,
    now: deferredFor,
  });

const rule = {
  type: "merge_queue",
  parameters: {
    grouping_strategy: "HEADGREEN",
    max_entries_to_build: 4,
    max_entries_to_merge: 5,
    check_response_timeout_minutes: 120,
  },
};
const env = {
  GITHUB_SHA: a,
  GITHUB_EVENT_NAME: "merge_group",
  GITHUB_RUN_ATTEMPT: "1",
  GITHUB_RUN_ID: "1",
  GITHUB_REPOSITORY: "example/repo",
};
const run = {
  id: 1,
  path: ".github/workflows/test262-sharded.yml",
  event: "merge_group",
  head_sha: a,
  head_branch: "gh-readonly-queue/main/pr-1-" + main,
  run_attempt: 1,
  status: "in_progress",
  conclusion: null,
};
const shard = { name: "test262 IR standalone measurement shard 7", conclusion: null };
const deferral = { name: "merge shard reports deferred to " + b, conclusion: "success", completed_at: "1970-01-01" };

test("a chain ends at the first entry the queue does not prove", () => {
  assert.equal(queueChain(queue([a, b, c, d])).length, 4);
  for (const [length, patch] of [
    [1, (r) => (r.mergeQueue.entries.nodes[1].headCommit = null)],
    [1, (r) => (r.mergeQueue.entries.nodes[1].headCommit.parents.nodes[0].oid = main)],
    [1, (r) => (r.mergeQueue.entries.nodes[1].state = "UNMERGEABLE")],
    [2, (r) => (r.mergeQueue.configuration.maximumEntriesToMerge = 2)],
    // The first of three has finished its checks, so the queue built one more than two.
    [3, (r) => (r.mergeQueue.configuration.maximumEntriesToBuild = 2)],
    // An entry ahead has left the queue.
    [3, (r) => r.mergeQueue.entries.nodes.forEach((e) => e.position++)],
    [0, (r) => (r.defaultBranchRef.target.oid = b)],
    [0, (r) => (r.mergeQueue.configuration = undefined)],
    [0, (r) => (r.mergeQueue.configuration.mergingStrategy = "ALLGREEN")],
    [0, (r) => (r.mergeQueue.configuration.maximumEntriesToBuild = 1)],
    [0, (r) => (r.mergeQueue.configuration.checkResponseTimeout = 300)],
  ]) {
    const repo = queue([a, b, c]);
    patch(repo);
    assert.equal(queueChain(repo).length, length, String(patch));
  }
});

test("what a run means for the entries it contains", () => {
  const completed = (conclusion) => ({ ...run, status: "completed", conclusion });
  const verdict = (conclusion) => ({ name: "merge shard reports", conclusion });
  for (const [state, r, jobs] of [
    ["absent", undefined, []],
    ["undecided", run, []],
    ["undecided", run, [{ name: "test262 IR standalone measurement shard ${{ matrix.chunk }}" }, verdict(null)]],
    ["covers", run, [shard]],
    ["covers", run, [verdict("success")]],
    ["red", run, [shard, verdict("failure")]],
    ["deferred", run, [deferral]],
    ["undecided", run, [{ ...deferral, conclusion: null }]],
    ["covers", completed("success"), [verdict("success")]],
    ["deferred", completed("success"), [deferral]],
    ["red", completed("cancelled"), [shard]],
    ["covers", { ...run, run_attempt: 2 }, []],
    ["red", { ...completed("failure"), run_attempt: 2 }, []],
  ])
    assert.equal(runState(r, jobs), state);
});

test("of the entries nobody covers, the last one measures for all", () => {
  const repo = queue([a, b, c, d]);
  const fresh = { [a]: "undecided", [b]: "undecided", [c]: "undecided", [d]: "undecided" };
  for (const own of [a, b, c]) assert.deepEqual(plan(repo, own, fresh), { action: "defer", tip: d });
  assert.deepEqual(plan(repo, d, fresh), { action: "measure" });
  // An entry without a live run is no tip, and neither is one that has deferred to a dead one.
  assert.deepEqual(plan(repo, a, { ...fresh, [d]: "red" }), { action: "defer", tip: c });
  assert.deepEqual(plan(repo, b, { [a]: "deferred", [c]: "deferred", [d]: "absent" }), { action: "measure" });
});

test("behind a covering run, an entry waits and then shares the next one", () => {
  const measuring = { [a]: "covers", [b]: "undecided", [c]: "undecided" };
  const repo = queue([a, b, c]);
  for (const own of [b, c]) assert.equal(plan(repo, own, measuring).action, "wait");
  // Nobody to share with later: waiting would only add time.
  assert.equal(plan(pair, b, measuring).action, "measure");
  // The wait has used up its time.
  assert.equal(plan(repo, c, measuring, { waiting: true, expired: true }).action, "measure");
  // The queue rebuilt this entry, or main and the queue do not agree yet.
  assert.equal(plan(repo, d, measuring, { waiting: true }).action, "measure");
  const moving = queue([b, c], main);
  moving.defaultBranchRef.target.oid = a;
  assert.equal(plan(moving, b, {}, { waiting: true }).action, "wait");
  assert.equal(plan(moving, b, {}, { waiting: false }).action, "measure");
  // The entries behind are still being built.
  const landed = queue([b, c], a);
  assert.equal(plan(landed, b, {}, { waiting: true }).action, "wait");
  assert.equal(plan(landed, b, {}, { waiting: true, freeFor: () => 3 * minute }).action, "measure");
  assert.deepEqual(plan(landed, b, { [c]: "undecided" }, { waiting: true }), { action: "defer", tip: c });
});

test("behind a failed entry nobody measures, and nobody in front of it counts on a run behind it", () => {
  const repo = queue([a, b, c, d]);
  const failed = { [a]: "undecided", [b]: "red", [c]: "covers", [d]: "undecided" };
  for (const own of [c, d]) assert.equal(plan(repo, own, failed).action, "wait");
  assert.equal(plan(repo, d, failed, { expired: true }).action, "measure");
  assert.equal(plan(repo, a, failed).action, "measure");
  assert.equal(resume(repo, { ...failed, [a]: "deferred" }), a);
  // The queue itself says so before the test262 run shows it.
  const refused = queue([a, b, c]);
  refused.mergeQueue.entries.nodes[1].state = "UNMERGEABLE";
  assert.equal(plan(refused, c, {}).action, "wait");
  assert.equal(plan(refused, b, {}).action, "measure");
});

test("an entry with a conflict does not part the entries around it", () => {
  // As on 2026-12-24, 16:06Z: the queue builds c on b, past the entry between them.
  const repo = queue([a, b, c, d]);
  const { nodes } = repo.mergeQueue.entries;
  nodes.splice(2, 0, { position: 3, state: "UNMERGEABLE", headCommit: null });
  nodes.push({ position: 6, state: "UNMERGEABLE", headCommit: null });
  assert.equal(queueChain(repo).length, 4);
  assert.deepEqual(plan(repo, a, { [b]: "undecided", [c]: "undecided", [d]: "undecided" }), {
    action: "defer",
    tip: d,
  });
  assert.equal(plan(repo, d, { [a]: "deferred" }).action, "measure");
  assert.equal(plan(repo, d, { [c]: "covers" }).action, "wait");
});

test("an entry that cannot move test262 skips only once everything below it has landed", () => {
  const neutral = { ownChangeIsNeutral: true };
  assert.equal(plan(pair, b, { [a]: "covers" }, neutral).action, "wait");
  assert.equal(plan(pair, b, { [a]: "undecided" }, neutral).action, "measure");
  assert.equal(plan(queue([b], a), b, {}, neutral).action, "skip");
  assert.equal(plan(queue([b], a), b, {}).action, "measure");
});

test("the last deferred entry measures when no run covers it any more", () => {
  const repo = queue([a, b, c, d]);
  const deferred = { [a]: "deferred", [b]: "deferred", [c]: "deferred" };
  assert.equal(resume(repo, { ...deferred, [d]: "red" }), c);
  assert.equal(resume(queue([a, b]), deferred), b);
  // A live run, or one that is about to start, covers them.
  for (const state of ["covers", "undecided", "absent"]) assert.equal(resume(repo, { ...deferred, [d]: state }), null);
  // GitHub did not land them with a green run, or an event was lost.
  assert.equal(resume(repo, { ...deferred, [d]: "covers" }, 30 * minute), a);
  // A run that is slow beside a full one still covers them (#9712).
  for (const state of ["covers", "undecided"])
    assert.equal(resume(repo, { ...deferred, [d]: state }, 30 * minute, [d]), null);
  // The run of an entry ahead covers none behind it (#9712).
  assert.equal(resume(repo, { [a]: "covers", [b]: "deferred", [c]: "deferred", [d]: "red" }, 1, [a]), c);
  assert.equal(resume(repo, { [a]: "covers" }), null);
  assert.equal(resume(queue([a, b], c), {}), null);
});

/**
 * Plays the queue minute by minute: groups of `depth`, a 15-minute run, and
 * GitHub's rules (HEADGREEN lands everything up to a green run, a red entry
 * leaves, and the entries behind it are rebuilt). `guilty` names PRs that lose a
 * test; auto-park holds the first one that a red run contains (#8967). `broken`
 * names PRs that fail another check after five minutes, with every group that
 * contains them, and leave the queue once they are at its head.
 */
function play(count, { depth = 4, guilty = [], broken = [], arrivals = () => 0 }) {
  let serial = 0;
  let base = main;
  let measured = 0;
  let mostAtOnce = 0;
  const landed = [];
  const held = [];
  const runs = new Map();
  let waitingPrs = Array.from({ length: count }, (_, i) => i + 1);
  let stack = [];
  const rebuild = (from) => stack.splice(from).map((e) => e.pr);
  const hold = (index) => {
    held.push(stack[index].pr);
    const [, ...behind] = rebuild(index);
    waitingPrs = [...behind, ...waitingPrs];
  };
  const measure = (run, now) => {
    measured++;
    Object.assign(run, { state: "covers", until: now + 15 });
  };
  for (let now = 0; landed.length + held.length < count; now++) {
    assert.ok(now < 2000, "the queue stands still");
    const arrived = waitingPrs.filter((pr) => arrivals(pr) <= now);
    while (stack.length < depth && arrived.length > 0) {
      const pr = arrived.shift();
      waitingPrs = waitingPrs.filter((other) => other !== pr);
      const oid = String(++serial).padStart(40, "0");
      stack.push({ pr, oid });
      runs.set(oid, { state: "undecided", since: now });
    }
    const first = stack.findIndex((e) => broken.includes(e.pr));
    for (const { oid } of first < 0 ? [] : stack.slice(first))
      if (now - runs.get(oid).since >= 5) Object.assign(runs.get(oid), { state: "red", until: undefined });
    if (first === 0 && runs.get(stack[0].oid).state === "red") {
      hold(0);
      continue;
    }
    const repo = queue(
      stack.map((e) => e.oid),
      base,
    );
    Object.assign(repo.mergeQueue.configuration, { maximumEntriesToBuild: depth, maximumEntriesToMerge: depth + 1 });
    repo.mergeQueue.entries.nodes.push(
      ...arrived.map((_, i) => ({ position: stack.length + i + 1, headCommit: null })),
    );
    const state = (oid) => runs.get(oid)?.state ?? "absent";
    for (const { oid } of stack) {
      const own = runs.get(oid);
      if (own.state !== "undecided") continue;
      const step = planStep(repo, oid, {
        waiting: Boolean(own.waiting),
        expired: now - own.since >= 20,
        freeFor: () => (now - (own.free ??= now)) * minute,
        state,
      });
      if (step.action === "wait") own.waiting = true;
      else if (step.action === "defer") Object.assign(own, { state: "deferred", deferredAt: now });
      else measure(own, now);
    }
    const again = commitToResume(repo, {
      state,
      live: (oid) => ["undecided", "covers"].includes(state(oid)),
      deferredAt: (oid) => runs.get(oid).deferredAt * minute,
      now: now * minute,
    });
    if (again) measure(runs.get(again), now);
    mostAtOnce = Math.max(mostAtOnce, stack.filter((e) => runs.get(e.oid).until > now).length);
    const done = stack.findIndex((e) => runs.get(e.oid).until <= now);
    if (done < 0) continue;
    const culprit = stack.slice(0, done + 1).findIndex((e) => guilty.includes(e.pr));
    if (culprit < 0) {
      base = stack[done].oid;
      landed.push(...stack.splice(0, done + 1).map((e) => e.pr));
      continue;
    }
    runs.get(stack[done].oid).state = "red";
    hold(culprit);
  }
  return { landed: landed.sort((x, y) => x - y), held, measured, mostAtOnce };
}

test("a full queue lands four PRs per run", () => {
  assert.deepEqual(play(8, {}), { landed: [1, 2, 3, 4, 5, 6, 7, 8], held: [], measured: 2, mostAtOnce: 1 });
  assert.equal(play(8, { depth: 2 }).measured, 4);
});

test("the queue's own limit sets how many entries share a run", () => {
  assert.deepEqual(play(16, { depth: 8 }), {
    landed: Array.from({ length: 16 }, (_, i) => i + 1),
    held: [],
    measured: 2,
    mostAtOnce: 1,
  });
});

test("a guilty PR leaves the queue, and every other one lands", () => {
  for (const guilty of [1, 2, 3, 4]) {
    const { landed, held, measured } = play(8, { guilty: [guilty] });
    assert.deepEqual(held, [guilty]);
    assert.equal(landed.length, 7);
    assert.ok(measured <= 4, `PR ${guilty}: ${measured} runs`);
  }
  assert.deepEqual(play(12, { guilty: [2, 3, 9] }).held, [2, 3, 9]);
});

test("a PR that fails another check costs no test262 run behind it", () => {
  for (const pr of [1, 2, 3, 4]) {
    const { landed, held, measured, mostAtOnce } = play(12, { broken: [pr], arrivals: (n) => n * 2 });
    assert.deepEqual(held, [pr]);
    assert.equal(landed.length, 11);
    assert.ok(measured <= 5 && mostAtOnce <= 2, `PR ${pr}: ${measured} runs, ${mostAtOnce} at once`);
  }
});

test("PRs that arrive one by one never stand still or fill the runners", () => {
  for (const depth of [2, 3, 4, 8])
    for (const gap of [1, 2, 4, 7, 11, 16]) {
      const { landed, mostAtOnce } = play(20, { depth, guilty: [7], arrivals: (pr) => pr * gap });
      assert.equal(landed.length, 19);
      assert.ok(mostAtOnce <= 2, `depth ${depth}, one PR every ${gap} minutes: ${mostAtOnce} runs at once`);
    }
});

test("a deferred run never emits the required name or claims a shard verdict", () => {
  const yaml = readFileSync(new URL("../.github/workflows/test262-sharded.yml", import.meta.url), "utf8");
  assert.ok(
    yaml.includes(
      "name: merge shard reports${{ needs.compiler-path-measurement-plan.outputs.deferred && format(' deferred to {0}', needs.compiler-path-measurement-plan.outputs.deferred) || '' }}",
    ),
  );
  assert.match(yaml, /needs\.compiler-path-measurement-plan\.outputs\.deferred == '' &&/);
  assert.match(
    yaml,
    /IR current-edition gate \(#7551\)[\s\S]*?if: github.event_name == 'merge_group' && needs.compiler-path-measurement-plan.outputs.deferred == ''/,
  );
});

test("a neutral entry starts no shards, and the gate reads the same verdict", () => {
  const yaml = readFileSync(new URL("../.github/workflows/test262-sharded.yml", import.meta.url), "utf8");
  for (const outputs of ["steps.batch", "needs.compiler-path-measurement-plan"])
    assert.ok(
      yaml.includes(
        `RUN_SHARDS: \${{ ${outputs}.outputs.neutral == 'true' && 'false' || needs.changes.outputs.run_shards }}`,
      ),
    );
});

/** GitHub's answers for a queue: `runsOf(sha)` and `jobsOf(run id)`. */
function github(repo, runsOf, jobsOf, rerun) {
  return (endpoint, ...args) => {
    if (endpoint === "graphql") {
      assert.doesNotMatch(args[1], /configuration/);
      const { entries } = repo().mergeQueue;
      return JSON.stringify({ data: { repository: { ...repo(), mergeQueue: { entries } } } });
    }
    if (endpoint.endsWith("/rules/branches/main")) return JSON.stringify([rule]);
    if (endpoint.includes("/contents/scripts/")) return main;
    if (endpoint.includes("/jobs?"))
      return jobsOf(Number(/runs\/(\d+)/.exec(endpoint)[1]))
        .map((job) => JSON.stringify(job))
        .join("\n");
    if (endpoint.includes("head_sha="))
      return JSON.stringify({ workflow_runs: runsOf(/head_sha=(\w+)/.exec(endpoint)[1]) });
    if (endpoint === "-X") return rerun(args);
    throw Error(endpoint);
  };
}

test("a wait polls until main moves, and gives up after 20 minutes", () => {
  function waitFor(landsAt) {
    let time = 0;
    const outputs = [];
    const api = github(
      () => (time >= landsAt ? queue([b], a) : pair),
      (commit) => [{ ...run, head_sha: commit }],
      () => [shard],
    );
    const clock = { now: () => time, sleep: (ms) => (time += ms) };
    const context = { ...env, GITHUB_SHA: b, OWN_SHARDS: "false" };
    coordinate("plan", context, api, (_, value) => outputs.push(value), clock);
    return { outputs, minutes: time / minute };
  }
  assert.deepEqual(waitFor(5 * minute), { outputs: ["neutral=true\n"], minutes: 5 });
  assert.deepEqual(waitFor(Infinity), { outputs: [], minutes: 20 });
});

test("a commit that the queue built twice counts by its newest run (#9662)", () => {
  const outputs = [];
  const cancelled = (id, head_sha) => ({ ...run, id, head_sha, status: "completed", conclusion: "cancelled" });
  const api = github(
    () => pair,
    (commit) =>
      commit === a ? [cancelled(1, a), { ...run, id: 3 }] : [cancelled(2, b), { ...run, id: 4, head_sha: b }],
    () => [],
  );
  coordinate("plan", { ...env, GITHUB_RUN_ID: "3" }, api, (_, value) => outputs.push(value));
  assert.deepEqual(outputs, ["deferred=" + b + "\n"]);
});

test("one deferral, and one retry after the shared run failed", () => {
  const outputs = [];
  const reruns = [];
  const runs = { [a]: [{ ...run }], [b]: [{ ...run, id: 2, head_sha: b }] };
  const jobs = { 1: [], 2: [] };
  const api = github(
    () => pair,
    (commit) => runs[commit],
    (id) => jobs[id],
    (args) => reruns.push(args),
  );
  const act = (mode, change) => coordinate(mode, { ...env, ...change }, api, (_, value) => outputs.push(value));
  act("plan", { GITHUB_RUN_ID: "99" });
  act("plan", { GITHUB_RUN_ATTEMPT: "2" });
  act("plan", { GITHUB_EVENT_NAME: "push" });
  act("plan", { GITHUB_SHA: b, GITHUB_RUN_ID: "2" });
  assert.deepEqual(outputs, []);
  act("plan");
  assert.deepEqual(outputs, ["deferred=" + b + "\n"]);

  jobs[1] = [{ ...deferral, completed_at: new Date().toISOString() }];
  runs[a][0] = { ...run, status: "completed", conclusion: "success" };
  jobs[2] = [shard];
  act("recover");
  assert.deepEqual(reruns, []);
  runs[b][0] = { ...runs[b][0], status: "completed", conclusion: "failure" };
  act("recover");
  runs[a][0] = { ...run, run_attempt: 2 };
  act("recover");
  assert.deepEqual(reruns, [["POST", "repos/example/repo/actions/runs/1/rerun"]]);
});

test("read-only PR fallback keeps the queue's order and requires unambiguous active rules", () => {
  function plan(position, rules) {
    const outputs = [];
    const api = (endpoint, ...args) => {
      if (endpoint === "graphql") {
        if (args[1].includes("mergeQueue(")) throw Error("Resource not accessible by integration");
        assert.match(args[1], /mergeQueueEntry/);
        const second = args.includes("cursor=next");
        const pullRequests = {
          nodes: [{ mergeQueueEntry: null }, { mergeQueueEntry: second ? entry(1, a, main) : entry(position, b, a) }],
          pageInfo: { hasNextPage: !second, endCursor: "next" },
        };
        return JSON.stringify({ data: { repository: { defaultBranchRef: pair.defaultBranchRef, pullRequests } } });
      }
      if (endpoint.endsWith("/rules/branches/main")) return JSON.stringify(rules);
      if (endpoint.includes("/contents/")) return main;
      if (endpoint.includes("/jobs?")) return "";
      if (endpoint.includes("head_sha="))
        return JSON.stringify({ workflow_runs: [{ ...run, head_sha: /head_sha=(\w+)/.exec(endpoint)[1] }] });
      throw Error(endpoint);
    };
    coordinate("plan", env, api, (_, value) => outputs.push(value));
    return outputs;
  }
  assert.deepEqual(plan(2, [rule]), ["deferred=" + b + "\n"]);
  // A gap where an entry has left; two entries on one position prove nothing.
  assert.deepEqual(plan(5, [rule]), ["deferred=" + b + "\n"]);
  assert.throws(() => plan(1, [rule]), /ambiguous queue position/);
  for (const rules of [
    [],
    [rule, rule],
    [{ ...rule, parameters: { ...rule.parameters, check_response_timeout_minutes: 89 } }],
  ])
    assert.deepEqual(plan(2, rules), []);
});
