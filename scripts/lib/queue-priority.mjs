// The `priority` label (#9498): while an open PR carries it, the auto-enqueue leaves PRs that conflict with it out
// of the merge queue, so they cannot land first.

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
 * Whether two PRs conflict: merges their heads as GitHub would. The merge base comes from the API, so the shallow
 * checkout of the sweep is enough, and git reads only the files it has to merge.
 */
export function conflictChecker({ gh, git, repo }) {
  return (one, other) => {
    const base = gh([
      "api",
      `repos/${repo}/compare/${one}...${other}?per_page=1`,
      "--jq",
      ".merge_base_commit.sha",
    ]).trim();
    git(["fetch", "--quiet", "--no-tags", "--depth=1", "--filter=blob:none", "origin", base, one, other]);
    try {
      git(["merge-tree", "--write-tree", "--name-only", `--merge-base=${base}`, one, other]);
      return false;
    } catch (error) {
      if (error.status === 1) return true; // git's answer for a conflict; any other failure is none
      throw error;
    }
  };
}

/**
 * Asks for one PR at a time whether it has to wait: answers the reason, or null. A labelled PR counts while it is open,
 * also as a draft or on hold, because that is when others overtake it. Labelled PRs do not wait for each other.
 * Only a real conflict holds a PR back (#9579): `conflicts` gets the two heads, and is asked when the PRs share a file.
 * Everything is read only when needed, and what cannot be read makes the PR wait for the next sweep.
 */
export function priorityGate(prs, { pathsOf, conflicts }) {
  let ahead;
  const labelled = () =>
    prs
      .filter(hasPriority)
      .map((p) => ({ number: p.number, branch: p.headRefName, files: pathsOf(p.number), head: p.headRefOid }));
  return (pr) => {
    if (hasPriority(pr)) return null;
    try {
      ahead ??= labelled();
      if (ahead.length === 0) return null;
      const first = findPathOverlaps(pathsOf(pr.number), ahead).find((p) => conflicts(pr.headRefOid, p.head));
      return first
        ? `waits-for-priority:#${first.number} (they conflict; shared: ${first.paths.slice(0, 3).join(", ")})`
        : null;
    } catch (error) {
      return `priority-unreadable: ${String(error?.stderr || error?.message || error).split("\n")[0]}`;
    }
  };
}
