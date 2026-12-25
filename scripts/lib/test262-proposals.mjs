// The test262 feature tags of proposals that are in no published ECMAScript
// edition, so far as they decide a test's scope. The runner
// (tests/test262-runner.ts) and the edition classifier
// (scripts/generate-editions.ts) both ask here, so they cannot disagree.
//
// A tag belongs here while tc39/proposals lists the feature below stage 4 and
// `test262/features.txt` keeps it above "Standard language features".
// `Temporal` and `upsert` left the list when ES2026 published them.

/** Feature tag -> the reason shown for a test it puts out of the official scope. */
export const PROPOSAL_FEATURES = new Map([
  ["import-defer", "proposal feature: import defer"],
  ["source-phase-imports", "proposal feature: source phase imports"],
  // Stage 2.7 (tc39/proposals, checked 2026-12-25).
  ["ShadowRealm", "proposal feature: ShadowRealm"],
]);

/**
 * Why `features` make a test a proposal test, or undefined when they do not.
 *
 * @param {readonly string[] | undefined} features
 * @returns {string | undefined}
 */
export function proposalReason(features) {
  const tag = features?.find((feature) => PROPOSAL_FEATURES.has(feature));
  return tag === undefined ? undefined : PROPOSAL_FEATURES.get(tag);
}
