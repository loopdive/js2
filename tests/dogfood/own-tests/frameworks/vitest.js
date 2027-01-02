// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Vitest: the suites' shared `expect`, and Chai's `assert`.
import { runTest, TestRun } from "./checks.js";
import { collected } from "./collector.js";
import { inlineMismatch } from "./inline-snapshots.js";
import { testFunctions } from "./mocha.js";
import { compareInlineSnapshotsWith, expect, expectTypeOf } from "./registry.ts";
import { vi } from "./vi.js";

export { assert } from "./chai-assert.js";
export { afterAll, afterEach, beforeAll, beforeEach } from "./registry.ts";
export { expect, expectTypeOf, vi, vi as vitest };
export const bench = () => undefined;
compareInlineSnapshotsWith(inlineMismatch);

/** The test that runs now: one runs after another. */
let current;
export const onTestFinished = (hook) => current.cleanup(hook);

/** What a test gets as its argument. */
const contextOf = (run) => ({
  expect,
  task: { name: run.name },
  signal: new AbortController().signal,
  onTestFinished: (hook) => run.cleanup(hook),
  onTestFailed() {},
  // A test that this machine cannot run says nothing, as one that fails in Node.
  skip(condition) {
    if (condition !== false) throw new Error("skipped");
  },
});
const { it, describe } = testFunctions(
  (body) => () => {
    current = new TestRun(body.name);
    return runTest(current, (run) => body(contextOf(run)));
  },
  collected,
);
export { describe, it, it as test };

/** Asks for the value again until it is as expected. */
expect.poll = (read, options) => {
  const attempt =
    (isNot, name) =>
    (...expected) =>
      vi.waitFor(async () => {
        const assertion = expect(await read());
        return (isNot ? assertion.not : assertion)[name](...expected);
      }, options);
  const all = (isNot) =>
    Object.fromEntries(Object.keys(expect(undefined).not).map((name) => [name, attempt(isNot, name)]));
  return { ...all(false), not: all(true) };
};
