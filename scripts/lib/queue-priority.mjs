// The `priority` label (#9498): while an open PR carries it, the auto-enqueue leaves PRs that conflict with it out
// of the merge queue, so they cannot land first.

import { firstConflict, sharedFiles } from "./queue-conflicts.mjs";

export const PRIORITY_LABEL = "priority";

export const hasPriority = (pr) =>
  (pr.labels ?? []).some((label) => String(label?.name ?? label).toLowerCase() === PRIORITY_LABEL);

/** Labelled PRs first, so one sweep puts them ahead of the others. Otherwise the order stays. */
export const priorityFirst = (prs) => [...prs.filter(hasPriority), ...prs.filter((pr) => !hasPriority(pr))];

/**
 * Asks for one PR at a time whether it has to wait: answers the reason, or null. A labelled PR counts while it is open,
 * also as a draft or on hold, because that is when others overtake it. Labelled PRs do not wait for each other.
 * Only a real conflict holds a PR back (#9579). What cannot be read makes the PR wait for the next sweep.
 */
export function priorityGate(prs, access) {
  const ahead = prs.filter(hasPriority);
  return (pr) => {
    if (hasPriority(pr)) return null;
    try {
      const found = firstConflict(pr, ahead, access);
      return found ? `waits-for-priority:#${found.number} (they conflict; shared: ${sharedFiles(found)})` : null;
    } catch (error) {
      return `priority-unreadable: ${String(error?.stderr || error?.message || error).split("\n")[0]}`;
    }
  };
}
