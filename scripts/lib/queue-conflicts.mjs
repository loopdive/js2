// Finds out before the merge queue does that a PR conflicts with one that lands first (#9579, #9584). In the queue such
// a PR keeps its place, unbuilt and with a locked branch, until the other one lands and GitHub drops it.

import { findPathOverlaps } from "./open-pr-files.mjs";

/** A PR's changed paths, read once. A rename's old path counts too: editing it conflicts just the same. */
export function changedPaths(gh, repo) {
  const known = new Map();
  const read = (number) =>
    gh([
      "api",
      "--paginate",
      `repos/${repo}/pulls/${number}/files?per_page=100`,
      "--jq",
      ".[] | .filename, (.previous_filename // empty)",
    ])
      .split("\n")
      .filter(Boolean);
  return (number) => {
    if (!known.has(number)) known.set(number, read(number));
    return known.get(number);
  };
}

/**
 * Whether two heads conflict: merges them as GitHub would, from the one merge base its API names, also where several
 * exist and git, which combines them, would find no conflict (#9907). So the shallow checkout of the sweep is enough,
 * and git reads only the files it has to merge.
 */
export function conflictChecker({ gh, git, repo }) {
  const fetched = new Set();
  return (one, other) => {
    const base = gh(["api", `repos/${repo}/compare/${one}...${other}?per_page=1`, "--jq", ".merge_base_commit.sha"]);
    const commits = [base.trim(), one, other];
    const missing = commits.filter((commit) => !fetched.has(commit));
    if (missing.length > 0)
      git(["fetch", "--quiet", "--no-tags", "--depth=1", "--filter=blob:none", "origin", ...missing]);
    for (const commit of missing) fetched.add(commit);
    try {
      git(["merge-tree", "--write-tree", "--name-only", `--merge-base=${commits[0]}`, one, other]);
      return false;
    } catch (error) {
      if (error.status === 1) return true; // git's answer for a conflict; any other failure is none
      throw error;
    }
  };
}

/**
 * The first of the PRs `ahead` that `pr` conflicts with, as `{ number, paths }` with the files both change, or
 * undefined. Only pairs that share a file are merged, and with nothing ahead nothing is read. A PR ahead for which
 * `leavesQueue(head)` holds counts for none: GitHub drops it before it could land (#9934).
 */
export function firstConflict(pr, ahead, { pathsOf, conflicts, leavesQueue = () => false }) {
  if (ahead.length === 0) return undefined;
  const listed = ahead.map((p) => ({
    number: p.number,
    branch: p.headRefName,
    files: pathsOf(p.number),
    head: p.headRefOid,
  }));
  return findPathOverlaps(pathsOf(pr.number), listed).find(
    ({ head }) => conflicts(pr.headRefOid, head) && !leavesQueue(head),
  );
}

/** The shared files of a conflict, short enough for a log line. */
export const sharedFiles = ({ paths }) => paths.slice(0, 3).join(", ") + (paths.length > 3 ? ", …" : "");

/**
 * Tells a PR's owner about a conflict, once for each head of the PR. `queued` is the PR ahead in the queue, or
 * undefined when the conflict is with main. GitHub itself reports neither.
 */
export function reportConflict({ gh, repo }, pr, queued) {
  const marker = `<!-- queue-conflict ${pr.headRefOid} ${queued?.number ?? "main"} -->`;
  const path = `repos/${repo}/issues/${pr.number}/comments`;
  if (gh(["api", "--paginate", `${path}?per_page=100`, "--jq", ".[].body"]).includes(marker)) return;
  const text = queued
    ? `This PR conflicts with #${queued.number}, which is ahead of it in the merge queue, so it is not queued yet. ` +
      `Both change ${sharedFiles(queued)}.\n\nWait until #${queued.number} has landed, then merge \`main\` once, ` +
      `resolve and push. Do not merge #${queued.number} itself: GitHub merges from a single common ancestor, so with ` +
      `two of them this PR conflicts again although git reports none.`
    : "This PR conflicts with `main`, so it cannot be queued. Merge `main` into it, resolve and push.";
  gh(["api", path, "-f", `body=${marker}\n${text}`]);
}
