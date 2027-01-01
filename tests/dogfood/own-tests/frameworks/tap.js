// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// The part of tap's and tape's API that the packages' own tests use. A test runs on after a failed assertion, as
// there, and fails at its end.
import {
  TestRun,
  check,
  looksLike,
  mismatch,
  readArguments,
  rejectionOf,
  runningTest,
  runTest,
  same,
  text,
  thrownBy,
} from "./checks.js";
import { fixture, makeDirectory } from "./directories.js";
import { afterAll, fileName, register } from "./registry.ts";

class Test extends TestRun {
  constructor(name) {
    super(name);
    this.ended = false;
    this.hooksBefore = [];
    this.hooksAfter = [];
    this.onProgress = undefined;
  }
  comment() {}
  diagnostic() {}
  setTimeout() {}
  jobs() {}
  /** `mocks.mjs` put a maker of new instances in the place of the module's name. */
  mock(subject, mocks) {
    return subject.instance(mocks);
  }
  async mockImport(subject, mocks) {
    return subject.instance(mocks);
  }

  onAssertion(value) {
    if (this.onProgress && this.isOver()) this.onProgress();
    return value;
  }
  isOver() {
    return this.ended || (this.planned !== undefined && this.asserted >= this.planned);
  }
  end(error) {
    if (error) this.remember(error);
    this.ended = true;
    this.onAssertion();
  }
  teardown(hook) {
    this.cleanup(hook);
  }
  testdir(entries) {
    return makeDirectory(this, entries);
  }
  fixture(type, content) {
    return fixture(type, content);
  }
  beforeEach(hook) {
    this.hooksBefore.push(hook);
  }
  afterEach(hook) {
    this.hooksAfter.push(hook);
  }

  /** The body of a test that gets this one's hooks. */
  withHooks(body) {
    return (inner) => {
      for (const hook of this.hooksAfter) inner.cleanup(() => hook(inner));
      for (const hook of this.hooksBefore) hook(inner);
      const result = body(inner);
      // One that answers a promise is over with it, and one without a parameter when it returns.
      inner.ended ||= result instanceof Promise || (inner.planned === undefined && body.length === 0);
      return result;
    };
  }
  test(...args) {
    const { name, body } = readArguments(args);
    return body ? this.runWithin(new Test(name), this.withHooks(body)) : Promise.resolve();
  }
  untilOver() {
    if (this.isOver() || this.failures.length > 0) return undefined;
    return new Promise((resolve) => (this.onProgress = resolve)).then(() => this.settle());
  }
}

const assertions = {
  ok: (value, message) => check(value, message, "expected a true value, got " + text(value)),
  notOk: (value, message) => check(!value, message, "expected a false value, got " + text(value)),
  equal: (actual, expected, message) => check(Object.is(actual, expected), message, mismatch(actual, expected)),
  not: (actual, expected, message) => check(!Object.is(actual, expected), message, "both are " + text(actual)),
  same: (actual, expected, message) => check(same(actual, expected), message, mismatch(actual, expected)),
  notSame: (actual, expected, message) => check(!same(actual, expected), message, "both are alike"),
  match: (value, pattern, message) => check(looksLike(value, pattern, true), message, text(value) + " does not match"),
  notMatch: (value, pattern, message) => check(!looksLike(value, pattern, true), message, text(value) + " matches"),
  throws(call, expected, message) {
    const isMessage = typeof expected === "string";
    thrownBy(
      call,
      isMessage ? undefined : expected,
      isMessage ? expected : typeof message === "string" ? message : undefined,
    );
  },
  doesNotThrow: (call) => void call(),
  rejects: (work, expected) => rejectionOf(work, typeof expected === "string" ? undefined : expected),
  resolves: (work) => (typeof work === "function" ? work() : work),
  pass: () => undefined,
  fail: (message) => check(false, message, "failed"),
  error: (error, message) => check(!error, message, String(error)),
  type: (value, type) =>
    check(typeof type === "string" ? typeof value === type : value instanceof type, undefined, "another type"),
};
const names = {
  ...assertions,
  true: assertions.ok,
  assert: assertions.ok,
  false: assertions.notOk,
  strictEqual: assertions.equal,
  notEqual: assertions.not,
  strictSame: assertions.same,
  deepEqual: assertions.same,
  strictDeepEqual: assertions.same,
  notDeepEqual: assertions.notSame,
  has: assertions.match,
  ifError: assertions.error,
};
for (const name of Object.keys(names)) {
  const assertion = names[name];
  Test.prototype[name] = function (...args) {
    return this.attempt(() => assertion(...args));
  };
}

/** The test that a file is itself: what it asserts outside of any other test counts as one. */
class FileTest extends Test {
  constructor() {
    super("");
    this.ended = true;
    this.isRegistered = false;
  }
  /** After the last test of the file. */
  cleanup(hook) {
    afterAll(hook);
  }
  attempt(assertion, isThrown) {
    if (!this.isRegistered) {
      this.isRegistered = true;
      register("(outside of a test)", () => runTest(this, () => undefined));
    }
    return super.attempt(assertion, isThrown);
  }
  test(...args) {
    const { name, body } = readArguments(args);
    this.asserted++;
    if (body) register(name, () => runTest(new Test(name), this.withHooks(body)));
    return Promise.resolve();
  }
}

const files = new Map();
/** The test that a call of the module's own functions belongs to. */
function current() {
  const test = runningTest();
  if (test !== undefined) return test;
  const file = fileName();
  if (!files.has(file)) files.set(file, new FileTest());
  return files.get(file);
}

// Each of them is also a function of its own: const { test } = require("tap").
const t = (...args) => current().test(...args);
const methods = [
  "test",
  "plan",
  "end",
  "teardown",
  "beforeEach",
  "afterEach",
  "comment",
  "testdir",
  "fixture",
  "mock",
  "mockImport",
];
for (const name of [...Object.keys(names), ...methods]) t[name] = (...args) => current()[name](...args);
t.test.skip = t.test.todo = t.skip = t.todo = () => undefined;
t.test.only = t.only = t;

export const { test, equal, ok, throws, beforeEach, afterEach, teardown } = t;
const sameValue = t.same;
export { sameValue as same };
export default t;
