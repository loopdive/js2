// What puts a test262 test outside the ECMA-262 editions: its folder, or the
// feature tag of a proposal that is in no published edition. The runner
// (tests/test262-runner.ts) and the edition classifier
// (scripts/generate-editions.ts) both ask here, so they cannot disagree.

/** Folder of `test262/test` -> the scope its tests are counted in (#9306), and the reason shown. */
export const FOLDER_SCOPES = new Map([
  ["staging", { scope: "staging", reason: "test262 staging" }],
  ["intl402", { scope: "intl", reason: "ECMA-402 (Intl)" }],
]);

/**
 * The scope the folder of `path` decides, or undefined for one of ECMA-262.
 *
 * @param {string} path a test's path, absolute or relative to the checkout or its `test` folder
 */
export function folderScope(path) {
  const folder = /^(?:(?:.*\/)?test\/)?(staging|intl402)\//.exec(path)?.[1];
  return folder === undefined ? undefined : FOLDER_SCOPES.get(folder);
}

// A tag belongs in PROPOSAL_FEATURES while tc39/proposals lists the feature below stage 4 and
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
