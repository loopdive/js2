// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The groups of realm intrinsics that a projection treats alike. */
import { LISTS_GLOBAL_KEYS } from "../../../ir/program/native-realm-requirements.js";
import {
  DISTINCT_RECORD_INITIALIZER,
  SHARED_RECORD_INITIALIZER,
} from "../../../shared/contracts/ordinary-record-layout.js";

/** What the own-key functions of a realm must hold, each with the intrinsics that need it. */
const OWN_KEY_FLAGS = {
  completeOwnNames: ["js.object.own-names"],
  completeOwnKeys: [
    "js.object.set-integrity",
    "js.object.test-integrity",
    "js.object.own-symbols",
    "js.object.own-keys",
  ],
  nonExtensibleObjects: ["js.object.prevent-extensions", "js.object.set-integrity", "js.object.create-raw-json"],
  forInKeys: ["js.object.for-in-keys"],
  listsGlobalKeys: LISTS_GLOBAL_KEYS,
} as const satisfies Record<string, readonly string[]>;

/** The {@link OWN_KEY_FLAGS} a program that uses `features` needs. */
export const ownKeyFlags = (features: readonly string[]): { [F in keyof typeof OWN_KEY_FLAGS]?: true } =>
  Object.fromEntries(
    Object.entries(OWN_KEY_FLAGS)
      .filter(([, needing]) => features.some((feature) => (needing as readonly string[]).includes(feature)))
      .map(([flag]) => [flag, true]),
  );

/** The scanner steps over a string cursor. */
export const stringCursorFeatures = new Set<string>([
  "js.object.try-ascii-token-region",
  "js.object.try-cursor-slice-advance",
  "js.object.scan-ascii-terminator",
  "js.object.advance-ascii-prefix",
  "js.object.ascii-switch-exit",
  "js.object.scan-proven-trivia",
  "js.object.scan-ascii-word",
  "js.object.try-ascii-word-entry",
  "js.object.try-scanner-lookahead",
  "js.object.try-ascii-radix-reduction",
]);

/** The intrinsics whose receiver guards the layout projection specializes. */
export const cursorFeatures = new Set<string>([
  "js.object.try-array-tail-read",
  "js.object.try-array-backward-mask-scan",
  "js.object.try-scope-scan-guard",
  "js.object.try-element-field-read",
  ...stringCursorFeatures,
]);

export const recordInitializers = new Set<string>([SHARED_RECORD_INITIALIZER, DISTINCT_RECORD_INITIALIZER]);

/** The initializers of a source function's bag: of its own properties, and (#8327) of its text too. */
export const functionInitializers = new Set<string>(["js.object.init-function", "js.object.init-source-function"]);

/** (#8327) The intrinsics that write or read the text a source function keeps in its bag. */
export const sourceTextFeatures = new Set<string>([
  "js.object.init-source-function",
  "js.object.source-text",
  "js.object.has-source-text",
]);

/** The intrinsics whose method lookup starts at a remembered slot. */
export const hintedLookupFeatures = new Set<string>([
  "js.object.try-regexp-test",
  "js.object.regexp-start",
  "js.object.try-regexp-line-terminator-range",
]);

/** The intrinsics of the methods that `specializeArrayMethodReads` reads from Array.prototype. */
export const arrayMethodFeatures = new Set<string>(["js.object.try-array-push-one", "js.object.try-array-pop"]);
