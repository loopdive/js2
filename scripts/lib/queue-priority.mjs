// The `priority` label (#9498): while an open PR carries it, the auto-enqueue leaves other PRs that change the same
// files out of the merge queue, so they cannot land first and put the labelled PR into conflict.

import { findPathOverlaps } from "./open-pr-files.mjs";

export const PRIORITY_LABEL = "priority";

export const hasPriority = (pr) =>
  (pr.labels ?? []).some((label) => String(label?.name ?? label).toLowerCase() === PRIORITY_LABEL);

/** Labelled PRs first, so one sweep puts them ahead of the others. Otherwise the order stays. */
export const priorityFirst = (prs) => [...prs.filter(hasPriority), ...prs.filter((pr) => !hasPriority(pr))];

/** A PR's changed paths. A rename's old path counts too: editing it conflicts just the same. */
export function changedPaths(run, repo, number) {
  return run([
    "api",
    "--paginate",
    `repos/${repo}/pulls/${number}/files?per_page=100`,
    "--jq",
    ".[] | .filename, (.previous_filename // empty)",
  ])
    .split("\n")
    .filter(Boolean);
}

/**
 * Asks for one PR at a time whether it has to wait: answers the reason, or null. A labelled PR counts while it is open,
 * also as a draft or on hold, because that is when others overtake it. Labelled PRs do not wait for each other.
 * File lists are read only when needed, and an unreadable one makes the PR wait for the next sweep.
 */
export function priorityGate(prs, pathsOf) {
  let ahead;
  return (pr) => {
    if (hasPriority(pr)) return null;
    try {
      ahead ??= prs
        .filter(hasPriority)
        .map((p) => ({ number: p.number, branch: p.headRefName, files: pathsOf(p.number) }));
      if (ahead.length === 0) return null;
      const [first] = findPathOverlaps(pathsOf(pr.number), ahead);
      return first
        ? `waits-for-priority:#${first.number} (${first.paths.length} shared files, such as ${first.paths[0]})`
        : null;
    } catch (error) {
      return `priority-files-unreadable: ${String(error?.stderr || error?.message || error).split("\n")[0]}`;
    }
  };
}
