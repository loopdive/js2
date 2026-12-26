// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Which merge-queue entry measures test262 (#8474, #8956, #8975). Pure: the
// GitHub calls are in ../queue-test262-batch.mjs.
//
// An entry contains every entry ahead of it, so one run on the last entry
// covers them all, and HEADGREEN lands them together once it is green. So of the
// entries nobody covers yet, the last one measures and the others defer to it.
// An entry behind a covering run waits, on one runner instead of a whole
// matrix, and shares the next run. Never publish a verdict on an unmeasured
// entry: a deferred one keeps its required check outstanding.

const minute = 60 * 1000;
/** After this long a deferred head is measured if no run behind it is going on, though one seems to cover it. */
const DEFERRAL_TTL = 30 * minute;
/** The time GitHub gets to build the next entries once a run ahead has landed. */
const BUILD_GRACE = 3 * minute;

const SHA = /^[a-f0-9]{40}$/;
const DEFERRED_JOB = /^merge shard reports deferred to [0-9a-f]{40}$/;
const SHARD_JOB = /^test262 IR standalone measurement shard \d+$/;
const VERDICT_JOB = "merge shard reports";
const LIVE = new Set(["AWAITING_CHECKS", "MERGEABLE", "LOCKED"]);

const commitOf = (entry) => entry?.headCommit?.oid;

/** The queue's entries without those that conflict: GitHub leaves them in place, but builds the next one past them. */
const queuedEntries = (repo) =>
  repo.mergeQueue.entries.nodes.filter((entry) => entry && (entry.state !== "UNMERGEABLE" || commitOf(entry)));

/**
 * The entries stacked on main without a gap, as far as the queue merges them at
 * once; empty when sharing is off. The commits prove the order: positions may
 * start above one after an entry has left, and a group whose checks are done
 * makes room for one more, so the chain can be longer than the build limit.
 */
export function queueChain(repo) {
  const config = repo.mergeQueue.configuration;
  const main = repo.defaultBranchRef;
  if (config?.mergingStrategy !== "HEADGREEN" || !(config.checkResponseTimeout >= 5400) || main?.name !== "main")
    return [];
  if (!(config.maximumEntriesToBuild >= 2)) return [];
  const chain = [];
  let parent = main.target?.oid;
  for (const entry of queuedEntries(repo).slice(0, config.maximumEntriesToMerge)) {
    const stacked = SHA.test(parent) && entry?.headCommit?.parents?.nodes?.[0]?.oid === parent;
    if (!stacked || !LIVE.has(entry.state) || !SHA.test(commitOf(entry))) break;
    chain.push(entry);
    parent = commitOf(entry);
  }
  return chain;
}

/**
 * The commits of `chain` in front of the first one that failed: only they can
 * land. A failed entry keeps its place until everything ahead of it has landed;
 * then the queue drops it and rebuilds the entries behind it.
 */
function beforeFailure(chain, state) {
  const commits = chain.map(commitOf);
  const failed = commits.findIndex((commit) => state(commit) === "red");
  return failed < 0 ? commits : commits.slice(0, failed);
}

/**
 * What an entry's test262 run means for the entries it contains:
 * `covers` (measuring, or measured green), `undecided` (still in its plan step),
 * `deferred`, `red`, or `absent`. Only a first attempt can defer.
 */
export function runState(run, jobs) {
  if (!run) return "absent";
  const completed = run.status === "completed";
  if (completed && run.conclusion !== "success") return "red";
  if (completed && run.run_attempt === 1 && deferralOf(jobs)) return "deferred";
  if (completed || run.run_attempt > 1) return "covers";
  if (deferralOf(jobs)) return "deferred";
  const verdict = jobs.find((job) => job.name === VERDICT_JOB)?.conclusion;
  if (verdict === "failure") return "red";
  return verdict === "success" || jobs.some((job) => SHARD_JOB.test(job.name)) ? "covers" : "undecided";
}

/** The successful job by which a run deferred, if it did. */
export function deferralOf(jobs) {
  return jobs.find((job) => DEFERRED_JOB.test(job.name) && job.conclusion === "success");
}

/**
 * What the entry `own` does now: `skip` (all it is stacked on has landed and its
 * own change cannot move test262), `wait`, `defer` to `tip`, or `measure`.
 * Every state this does not recognise measures.
 *
 * `state(commit)` is that commit's run state, `freeFor(ms)` tells how long no run
 * ahead has covered this entry, `expired` that the wait has used up its time.
 */
export function planStep(repo, own, { ownChangeIsNeutral, waiting, freeFor, expired, state }) {
  const entries = queuedEntries(repo);
  const position = entries.findIndex((entry) => commitOf(entry) === own);
  if (position < 0) return { action: "measure" };
  const chain = queueChain(repo);
  const mayWait = !expired;
  const ahead = beforeFailure(chain.slice(0, position), state);
  // Behind a failed entry a run is wasted, because this entry gets rebuilt (#9068).
  if (ahead.length < position && (ahead.length < chain.length || entries[chain.length].state === "UNMERGEABLE"))
    return { action: mayWait ? "wait" : "measure" };
  // Main and the queue positions do not move in one step, so a wait goes on.
  if (position >= chain.length) return { action: waiting && mayWait ? "wait" : "measure" };
  if (position === 0 && ownChangeIsNeutral) return { action: "skip" };
  if (mayWait && ahead.some((commit) => state(commit) === "covers")) {
    // The second of only two entries has nobody to share with later: waiting would only add time.
    const worthWaiting = waiting || ownChangeIsNeutral || position > 1 || entries.length > 2;
    return { action: worthWaiting ? "wait" : "measure" };
  }
  // The last undecided entry finds no such entry behind it, so it measures.
  const tip = beforeFailure(chain.slice(position + 1), state).findLast((commit) =>
    ["covers", "undecided"].includes(state(commit)),
  );
  if (tip) return { action: "defer", tip };
  const nextIsComing = waiting && entries.length > position + 1 && freeFor() < BUILD_GRACE;
  return { action: nextIsComing && mayWait ? "wait" : "measure" };
}

/**
 * The commit whose deferred run must measure after all, or null. The last
 * deferred entry is enough: it contains the ones ahead. Only an entry behind it
 * can cover it (#9712); one whose run has not started yet may still do so, and
 * `deferredAt(commit)` bounds that. `live(commit)`: its run is not completed.
 */
export function commitToResume(repo, { state, live, deferredAt, now }) {
  const chain = beforeFailure(queueChain(repo), state);
  const last = chain.findLastIndex((commit) => state(commit) === "deferred");
  if (last < 0) return null;
  // In front of a failure, what is behind the last deferred entry covers it or is about to.
  const behind = chain.slice(last + 1);
  if (behind.length === 0) return chain[last];
  if (behind.some(live)) return null;
  const [head] = chain;
  // A lost event, or a queue that waits for the head's own check despite HEADGREEN.
  return state(head) === "deferred" && !(now - deferredAt(head) < DEFERRAL_TTL) ? head : null;
}
