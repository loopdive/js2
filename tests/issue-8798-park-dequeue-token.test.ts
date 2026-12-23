// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#8798) GITHUB_TOKEN may not remove a merge-queue entry, so the park job uses the App token for that call only.
import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const BASE = "a".repeat(40);
const HEAD = "b".repeat(40);

/** A `gh` that logs `<token> <call>` and answers like GitHub for one red PR at the head of the queue. */
const FAKE_GH = `#!/usr/bin/env node
const { appendFileSync, existsSync, writeFileSync } = require("node:fs");
const args = process.argv.slice(2).join(" ");
const dequeued = __dirname + "/dequeued";
const calls = [
  ["dequeue", /dequeuePullRequest/, () => (writeFileSync(dequeued, ""), { data: { dequeuePullRequest: { clientMutationId: null } } })],
  ["read", /CurrentQueueHold/, () => ({ data: { node: {
    id: "PR_7", state: "OPEN", isDraft: false, autoMergeRequest: null,
    labels: { nodes: [{ name: "hold" }], pageInfo: { hasNextPage: false } },
    mergeQueueEntry: existsSync(dequeued) ? null : { id: "MQE_7" } } } })],
  ["comment", /^pr comment/, () => ""],
  ["label", /-X POST .*labels/, () => []],
  ["", /actions\\/runs\\/1\\/jobs/, () => ({ name: "quality", conclusion: "failure", steps: [{ name: "Typecheck", conclusion: "failure" }] })],
  ["", /actions\\/runs\\/1 /, () => ({ head_branch: "gh-readonly-queue/main/pr-7-${BASE}", head_sha: "${HEAD}", event: "merge_group", conclusion: "failure", name: "CI" })],
  ["", /\\.status/, () => "identical"],
  ["", /compare/, () => "Merge pull request #7 from loopdive/x"],
  ["", /pulls\\/7/, () => ({ number: 7, node_id: "PR_7" })],
  ["", /./, () => ""],
];
const [name, , answer] = calls.find(([, pattern]) => pattern.test(args));
if (name) appendFileSync(__dirname + "/log", process.env.GH_TOKEN + " " + name + "\\n");
const out = answer();
console.log(typeof out === "string" ? out : JSON.stringify(out));
`;

describe("#8798 the park job removes a red entry from the queue", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "park-"));
    writeFileSync(join(dir, "gh"), FAKE_GH);
    chmodSync(join(dir, "gh"), 0o755);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("labels and comments with GITHUB_TOKEN, then dequeues with the App token", () => {
    execFileSync("node", ["scripts/auto-park-merge-group-failure.mjs", "1"], {
      env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, GH_TOKEN: "github", QUEUE_TOKEN: "app" },
    });
    expect(readFileSync(join(dir, "log"), "utf8").trim().split("\n")).toEqual([
      "github label",
      "github comment",
      "app read",
      "app dequeue",
      "app read",
    ]);
  });

  it("the workflow passes the App token to the park step", () => {
    const workflow = readFileSync(".github/workflows/auto-park-merge-group-failures.yml", "utf8");
    expect(workflow).toContain("QUEUE_TOKEN: ${{ steps.app-token.outputs.token }}");
  });
});
