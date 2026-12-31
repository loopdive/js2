// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The groups of realm intrinsics that a projection treats alike. */
import { NATIVE_ARRAY_PROTOTYPE_ALGORITHMS, realmMethodId } from "../../../runtime/contracts/native-realm-catalog.js";
import {
  DISTINCT_RECORD_INITIALIZER,
  SHARED_RECORD_INITIALIZER,
} from "../../../shared/contracts/ordinary-record-layout.js";
import { REGEXP_TEST_PROBES } from "../../../shared/contracts/regexp-test-probes.js";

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
  ...REGEXP_TEST_PROBES,
  "js.object.regexp-start",
  "js.object.try-regexp-line-terminator-range",
]);

/** The intrinsics of the methods that `specializeArrayReads` reads from Array.prototype. */
export const arrayMethodFeatures = new Set<string>([
  "js.object.try-array-push-one",
  "js.object.try-array-pop",
  "js.object.try-array-unshift-one",
]);

/** Methods can reach ordinary Get even when no dedicated array intrinsic survived. */
export const arrayMethodNames: ReadonlySet<string> = new Set(NATIVE_ARRAY_PROTOTYPE_ALGORITHMS);
const methodIds = new Set<string>(
  NATIVE_ARRAY_PROTOTYPE_ALGORITHMS.map((name) => realmMethodId("Array.prototype", name)),
);
export const isArrayMethod = (id: string) => methodIds.has(id);
