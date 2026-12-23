// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { coordinate, selectTip, shouldResume } from "./queue-test262-batch.mjs";

const main = "1".repeat(40),
  a = "a".repeat(40),
  b = "b".repeat(40);
const entry = (position, oid, parent) => ({
  position,
  state: "AWAITING_CHECKS",
  headCommit: { oid, parents: { nodes: [{ oid: parent }] } },
});
const repo = {
  defaultBranchRef: { name: "main", target: { oid: main } },
  mergeQueue: {
    configuration: {
      mergingStrategy: "HEADGREEN",
      maximumEntriesToBuild: 2,
      maximumEntriesToMerge: 5,
      checkResponseTimeout: 7200,
    },
    entries: { nodes: [entry(1, a, main), entry(2, b, a)] },
  },
};
const rule = {
  type: "merge_queue",
  parameters: {
    grouping_strategy: "HEADGREEN",
    max_entries_to_build: 2,
    max_entries_to_merge: 5,
    check_response_timeout_minutes: 120,
  },
};
const env = { GITHUB_SHA: a, GITHUB_EVENT_NAME: "merge_group", GITHUB_RUN_ATTEMPT: "1" };
const run = {
  id: 1,
  path: ".github/workflows/test262-sharded.yml",
  event: "merge_group",
  head_sha: a,
  head_branch: "gh-readonly-queue/main/pr-1-" + main,
  run_attempt: 1,
  status: "completed",
  conclusion: "success",
  created_at: new Date(0).toISOString(),
};
const tip = {
  ...run,
  id: 2,
  head_branch: "gh-readonly-queue/main/pr-2-" + a,
  head_sha: b,
  status: "queued",
  conclusion: null,
};
const jobs = [{ name: "merge shard reports deferred to " + b, conclusion: "success" }];

test("only the first attempt of the immediate prefix can defer", () => {
  assert.equal(selectTip(repo, env, [tip]), b);
  for (const change of [
    { GITHUB_SHA: b },
    { GITHUB_EVENT_NAME: "push" },
    { GITHUB_RUN_ATTEMPT: "2" },
    { BATCH_DISABLED: "true" },
  ])
    assert.equal(selectTip(repo, { ...env, ...change }, [tip]), null);
  for (const runs of [
    [],
    [tip, tip],
    [{ ...tip, status: "completed" }],
    [{ ...tip, event: "push" }],
    [{ ...tip, path: "other" }],
    [{ ...tip, head_sha: a }],
  ])
    assert.equal(selectTip(repo, env, runs), null);
});
test("incomplete or ambiguous queue proofs run independently", () => {
  for (const patch of [
    (r) => r.mergeQueue.entries.nodes.pop(),
    (r) => (r.mergeQueue.entries.nodes[1].headCommit = null),
    (r) => (r.mergeQueue.entries.nodes[1].headCommit.parents.nodes[0].oid = main),
    (r) => (r.defaultBranchRef.target.oid = b),
    (r) => (r.mergeQueue.entries.nodes[0].state = "UNMERGEABLE"),
    (r) => (r.mergeQueue.configuration.mergingStrategy = "ALLGREEN"),
    (r) => (r.mergeQueue.configuration.maximumEntriesToBuild = 1),
    (r) => (r.mergeQueue.configuration.checkResponseTimeout = 300),
  ]) {
    const copy = structuredClone(repo);
    patch(copy);
    assert.equal(selectTip(copy, env, [tip]), null);
  }
});
test("with three entries building, only the head shares, and it recovers from a red tip", () => {
  const c = "c".repeat(40);
  const three = structuredClone(repo);
  three.mergeQueue.configuration.maximumEntriesToBuild = 3;
  three.mergeQueue.entries.nodes.push(entry(3, c, b));
  const last = { ...tip, id: 3, head_branch: "gh-readonly-queue/main/pr-3-" + b, head_sha: c };
  assert.equal(selectTip(three, env, [tip]), b);
  for (const GITHUB_SHA of [b, c]) assert.equal(selectTip(three, { ...env, GITHUB_SHA }, [tip, last]), null);
  assert.equal(shouldResume(three, run, jobs, [tip], 1), false);
  assert.equal(shouldResume(three, run, jobs, [{ ...tip, status: "completed", conclusion: "failure" }], 1), true);
});
test("recover on failed, cancelled or vanished tip, or bounded fallback", () => {
  assert.equal(shouldResume(repo, run, jobs, [tip], 1), false);
  for (const conclusion of ["failure", "cancelled", "timed_out", "success"])
    assert.equal(
      shouldResume(repo, run, jobs, [{ ...tip, status: "completed", conclusion }], 1),
      conclusion !== "success",
    );
  assert.equal(shouldResume(repo, run, jobs, [], 1), true);
  assert.equal(shouldResume(repo, run, jobs, [tip], 1800000), true);
  const alone = structuredClone(repo);
  alone.mergeQueue.entries.nodes.pop();
  assert.equal(shouldResume(alone, run, jobs, [], 1), true);
});
test("no replay of an unrelated, replaced, already measured or retried prefix", () => {
  for (const change of [
    { run_attempt: 2 },
    { head_sha: b },
    { event: "push" },
    { status: "queued" },
    { conclusion: "failure" },
  ])
    assert.equal(shouldResume(repo, { ...run, ...change }, jobs, [], 1), false);
  for (const list of [[], [...jobs, { name: "merge shard reports" }], [{ ...jobs[0], conclusion: "skipped" }]])
    assert.equal(shouldResume(repo, run, list, [], 1), false);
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

test("do not race GitHub as a passing pair lands", () => {
  const copy = structuredClone(repo);
  copy.mergeQueue.entries.nodes[1].state = "MERGEABLE";
  assert.equal(shouldResume(copy, run, jobs, [], 100), false);
  assert.equal(shouldResume(copy, run, jobs, [], 1800000), true);
});

test("one live pair, one deferred marker and one isolated retry after failure", () => {
  const attempts = [],
    outputs = [];
  const context = { ...env, GITHUB_REPOSITORY: "example/repo", GITHUB_OUTPUT: "result", GITHUB_RUN_ID: "1" };
  const prefix = { ...run, created_at: new Date().toISOString() };
  const child = { ...tip };
  const api = (endpoint, ...args) => {
    if (endpoint === "repos/example/repo/rules/branches/main") return JSON.stringify([rule]);
    if (endpoint === "graphql") {
      assert.doesNotMatch(args[1], /configuration/);
      return JSON.stringify({ data: { repository: { ...repo, mergeQueue: { entries: repo.mergeQueue.entries } } } });
    }
    if (endpoint.includes("/contents/scripts/")) return main;
    if (endpoint.includes("/jobs?")) return jobs.map((j) => JSON.stringify(j)).join("\n");
    if (endpoint.includes("head_sha="))
      return JSON.stringify({ workflow_runs: [endpoint.includes("head_sha=" + a) ? prefix : child] });
    if (endpoint === "-X") return attempts.push(args);
    throw Error(endpoint);
  };
  const output = (_, value) => outputs.push(value);
  coordinate("plan", { ...context, GITHUB_RUN_ID: "99" }, api, output);
  coordinate("plan", context, api, output);
  coordinate("plan", { ...context, GITHUB_SHA: b }, api, output);
  assert.deepEqual(outputs, ["deferred=" + b + "\n"]);
  coordinate("recover", context, api);
  child.status = "completed";
  child.conclusion = "success";
  coordinate("recover", context, api);
  assert.deepEqual(attempts, []);
  child.conclusion = "failure";
  coordinate("recover", context, api);
  prefix.run_attempt = 2;
  coordinate("plan", { ...context, GITHUB_RUN_ATTEMPT: "2" }, api, output);
  coordinate("recover", context, api);
  assert.deepEqual(attempts, [["POST", "repos/example/repo/actions/runs/1/rerun"]]);
  assert.equal(outputs.length, 1);
});

test("read-only PR fallback keeps exact positions and requires unambiguous active rules", () => {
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
        return JSON.stringify({ data: { repository: { defaultBranchRef: repo.defaultBranchRef, pullRequests } } });
      }
      if (endpoint.endsWith("/rules/branches/main")) return JSON.stringify(rules);
      if (endpoint.includes("/contents/")) return main;
      if (endpoint.includes("head_sha="))
        return JSON.stringify({ workflow_runs: [endpoint.includes("head_sha=" + a) ? run : tip] });
      throw Error(endpoint);
    };
    coordinate("plan", { ...env, GITHUB_REPOSITORY: "example/repo", GITHUB_RUN_ID: "1" }, api, (_, value) =>
      outputs.push(value),
    );
    return outputs;
  }
  assert.deepEqual(plan(2, [rule]), ["deferred=" + b + "\n"]);
  assert.deepEqual(plan(5, [rule]), []);
  for (const rules of [
    [],
    [rule, rule],
    [{ ...rule, parameters: { ...rule.parameters, check_response_timeout_minutes: 89 } }],
  ])
    assert.deepEqual(plan(2, rules), []);
});
