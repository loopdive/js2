#!/usr/bin/env node
// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10787) Writes the compile time report on the PR of a merge queue entry. A PR has one such comment, which a later
// round of the queue replaces.
//
//   node scripts/comment-compile-time.mjs <report.md>      (GITHUB_REPOSITORY, GITHUB_REF_NAME, GH_TOKEN)
import { readFileSync } from "node:fs";

import { prNumberFromQueueBranch } from "./auto-park-merge-group-failure.mjs";
import { ghWithRetry } from "./lib/gh-api-retry.mjs";

const MARKER = "<!-- compile-time-report -->";

/** Only a comment of the workflow's own account counts: anybody can write the marker. */
export function writeReport(gh, repo, pr, text) {
  const ownComment = `.[] | select(.user.login == "github-actions[bot]" and (.body | startswith("${MARKER}"))) | .id`;
  const comments = `repos/${repo}/issues/${pr}/comments`;
  const [id] = gh(["api", "--paginate", `${comments}?per_page=100`, "--jq", ownComment]).split("\n");
  const target = id ? ["-X", "PATCH", `repos/${repo}/issues/comments/${id}`] : ["-X", "POST", comments];
  gh(["api", ...target, "-f", `body=${MARKER}\n${text}`]);
}

if (import.meta.main) {
  const { GITHUB_REPOSITORY, GITHUB_REF_NAME } = process.env;
  const pr = prNumberFromQueueBranch(GITHUB_REF_NAME);
  if (pr === null) throw new Error(`not a branch of the merge queue: ${GITHUB_REF_NAME}`);
  writeReport(ghWithRetry, GITHUB_REPOSITORY, pr, readFileSync(process.argv[2], "utf8"));
}
