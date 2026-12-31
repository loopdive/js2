// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9698) The runtime functions that answer for `test` without a call: of any receiver, and of a RegExp that is known to
 * have the realm's protocol.
 */
export const REGEXP_TEST_PROBES: ReadonlySet<string> = new Set([
  "js.object.try-regexp-test",
  "js.object.plain-regexp-test",
]);
