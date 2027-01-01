// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// The part of AVA's API that the packages' own tests use.
import { TestRun, check, looksLike, mismatch, rejectionOf, runTest, same, text, thrownBy } from "./checks.js";
import { afterAll, afterEach, beforeAll, beforeEach, register } from "./registry.ts";

const expectation = (expected) => {
  if (expected === undefined || expected === null) return undefined;
  const { message, instanceOf, name, code, is } = expected;
  return (error) => {
    if (instanceOf !== undefined) check(error instanceof instanceOf, undefined, "another kind of error");
    if (is !== undefined) check(error === is, undefined, "another error");
    if (name !== undefined) check(error.name === name, undefined, mismatch(error.name, name));
    if (code !== undefined) check(error.code === code, undefined, mismatch(error.code, code));
    if (message instanceof RegExp)
      check(message.test(error.message), undefined, mismatch(error.message, String(message)));
    else if (typeof message === "function") check(message(error.message), undefined, "another message");
    else if (message !== undefined) check(error.message === message, undefined, mismatch(error.message, message));
    return true;
  };
};

class ExecutionContext extends TestRun {
  constructor(title, context) {
    super(title);
    this.title = title;
    this.context = context;
  }
  timeout() {}
  log() {}
  teardown(hook) {
    this.cleanup(hook);
  }
}

class Test extends ExecutionContext {
  judge() {
    super.judge();
    if (this.asserted === 0) this.remember(new Error("the test finished without an assertion"));
  }
}

/** One that has to fail. */
class FailingTest extends Test {
  report() {
    check(this.failures.length > 0, undefined, "expected to fail, and passed");
  }
}

const assertions = {
  pass: () => undefined,
  fail: (message) => check(false, message, "failed"),
  assert: (value, message) => check(value, message, "expected a true value, got " + text(value)),
  truthy: (value, message) => check(value, message, "expected a true value, got " + text(value)),
  falsy: (value, message) => check(!value, message, "expected a false value, got " + text(value)),
  true: (value, message) => check(value === true, message, "expected true, got " + text(value)),
  false: (value, message) => check(value === false, message, "expected false, got " + text(value)),
  is: (actual, expected, message) => check(Object.is(actual, expected), message, mismatch(actual, expected)),
  not: (actual, expected, message) => check(!Object.is(actual, expected), message, "both are " + text(actual)),
  deepEqual: (actual, expected, message) => check(same(actual, expected), message, mismatch(actual, expected)),
  notDeepEqual: (actual, expected, message) => check(!same(actual, expected), message, "both are alike"),
  like: (value, pattern, message) => check(looksLike(value, pattern), message, "it does not look like the pattern"),
  regex: (value, pattern, message) => check(pattern.test(value), message, text(value) + " does not match"),
  notRegex: (value, pattern, message) => check(!pattern.test(value), message, text(value) + " matches"),
  throws: (call, expected, message) => thrownBy(call, expectation(expected), message),
  notThrows: (call) => void call(),
  throwsAsync: (work, expected, message) => rejectionOf(work, expectation(expected), message),
  notThrowsAsync: (work) => (typeof work === "function" ? work() : work),
};
for (const name of Object.keys(assertions)) {
  const assertion = assertions[name];
  ExecutionContext.prototype[name] = function (...args) {
    return this.attempt(() => assertion(...args), true);
  };
}

let shared = {};

function define(Kind) {
  return (...args) => {
    const title = typeof args[0] === "string" ? args.shift() : "";
    const body = args.shift();
    const implementation = typeof body === "function" ? body : body.exec;
    const name = typeof body.title === "function" ? body.title(title, ...args) : title;
    register(name, () => runTest(new Kind(name, shared), (t) => implementation(t, ...args)));
  };
}

const test = define(Test);
const hook =
  (add) =>
  (...args) => {
    const body = args.find((value) => typeof value === "function");
    add(() => runTest(new ExecutionContext("hook", shared), body));
  };
test.serial = test.only = test;
test.failing = define(FailingTest);
test.skip = test.todo = () => undefined;
test.before = hook(beforeAll);
test.after = hook(afterAll);
test.beforeEach = hook((body) =>
  beforeEach(() => {
    shared = {};
    return body();
  }),
);
test.afterEach = hook(afterEach);
for (const at of [test.before, test.after, test.beforeEach, test.afterEach]) at.always = at;

export default test;
