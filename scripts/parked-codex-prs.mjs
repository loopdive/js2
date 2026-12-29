#!/usr/bin/env node
/**
 * Report the Codex PRs that failed in the merge queue to the subscribed Claude session (#10395).
 *
 *   GITHUB_REPOSITORY=loopdive/js2 node scripts/parked-codex-prs.mjs [--dry-run]
 *
 * A Codex session cannot subscribe to its PR and may be out of budget, so it gets a week to come back before another
 * agent takes the PR over. Run daily by .github/workflows/parked-codex-prs.yml.
 */

import { pathToFileURL } from "node:url";
import { MARKER } from "./auto-park-merge-group-failure.mjs";
import { ghWithRetry } from "./lib/gh-api-retry.mjs";
import { ALARM_PR } from "./main-red-alarm.mjs";

const DAY = 24 * 3600_000;
const GRACE_DAYS = 7;

/** When the queue last parked the PR, or null when its `hold` has another reason. */
export function parkedAt(comments) {
  const parks = comments.filter((c) => c.user.login === "github-actions[bot]" && c.body.startsWith(MARKER));
  return parks.length > 0 ? Math.max(...parks.map((c) => Date.parse(c.created_at))) : null;
}

/** The comment for `parked`, a list of `{number, since}`, or null when there is nothing to report. */
export function report(parked, now, repo) {
  if (parked.length === 0) return null;
  const isDue = ({ since }) => now - since >= GRACE_DAYS * DAY;
  const lines = (prs) =>
    prs.map(
      ({ number, since }) =>
        `- https://github.com/${repo}/pull/${number}, waiting since ${new Date(since).toISOString().slice(0, 10)}`,
    );
  const section = (title, prs) => (prs.length > 0 ? ["", title, "", ...lines(prs)] : []);
  return [
    "**Codex PRs that failed in the merge queue**",
    ...section(`**Take over:** no push for ${GRACE_DAYS} days.`, parked.filter(isDue)),
    ...section(
      "**Only wait:** the Codex session may still come back.",
      parked.filter((pr) => !isDue(pr)),
    ),
    "",
    'For the subscribed session: what to do is in `docs/ci-policy.md`, "Codex PRs that failed in the queue".',
  ].join("\n");
}

function main(repo, dryRun) {
  const api = (path) => JSON.parse(ghWithRetry(["api", `repos/${repo}/${path}`]));
  const all = (path) => {
    const items = [];
    for (let page = 1; items.length === (page - 1) * 100; page++)
      items.push(...api(`${path}per_page=100&page=${page}`));
    return items;
  };
  const parked = all("pulls?state=open&")
    .filter((pr) => pr.head.ref.startsWith("codex/") && pr.labels.some((label) => label.name === "hold"))
    .flatMap(({ number, head }) => {
      const parkTime = parkedAt(all(`issues/${number}/comments?`));
      if (parkTime === null) return [];
      const pushTime = Date.parse(api(`commits/${head.sha}`).commit.committer.date);
      return [{ number, since: Math.max(parkTime, pushTime) }];
    });
  const text = report(parked, Date.now(), repo);
  console.log(text ?? "No Codex PR is parked.");
  if (text && !dryRun) ghWithRetry(["api", `repos/${repo}/issues/${ALARM_PR}/comments`, "-f", `body=${text}`]);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.env.GITHUB_REPOSITORY, process.argv.includes("--dry-run"));
}
