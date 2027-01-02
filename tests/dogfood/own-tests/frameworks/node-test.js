// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// The part of Node's `node:test` that the packages' own tests use.
import { Mocks, TestRun, readArguments, runTest } from "./checks.js";
import * as registry from "./registry.ts";
import assert from "./assert-strict.js";

export const mock = new Mocks();

class TestContext extends TestRun {
  constructor(name) {
    super(name);
    this.mock = new Mocks();
    this.cleanup(() => this.mock.restoreAll());
    this.hooksBefore = [];
    this.hooksAfter = [];
  }
  diagnostic() {}
  skip() {}
  todo() {}
  /** The assertions that a plan counts. */
  get assert() {
    const counted = Object.keys(assert).map((name) => [
      name,
      (...args) => {
        this.asserted++;
        return assert[name](...args);
      },
    ]);
    return Object.fromEntries(counted);
  }
  beforeEach(hook) {
    this.hooksBefore.push(hook);
  }
  afterEach(hook) {
    this.hooksAfter.push(hook);
  }
  after(hook) {
    this.cleanup(hook);
  }
  test(...args) {
    const { name, body } = readArguments(args);
    if (!body) return Promise.resolve();
    return this.runWithin(new TestContext(name), async (inner) => {
      for (const hook of this.hooksAfter) inner.cleanup(hook);
      for (const hook of this.hooksBefore) await hook();
      await call(body, inner);
    });
  }
}

/** A body with a second parameter calls it when it is done. */
const call = (body, context) =>
  body.length > 1
    ? new Promise((resolve, reject) => body(context, (error) => (error ? reject(error) : resolve())))
    : body(context);

/** What the hooks around a test get. What they mock lasts as long as the test. */
const ofHooks = new TestContext("hook");
const hook = (add) => (body) => add(() => body(ofHooks));
export const before = hook(registry.beforeAll);
export const after = hook(registry.afterAll);
export const beforeEach = hook(registry.beforeEach);
export const afterEach = hook(registry.afterEach);

export function test(...args) {
  const { name, body } = readArguments(args);
  if (!body) return Promise.resolve();
  registry.register(name, () => {
    const context = new TestContext(name);
    context.cleanup(() => ofHooks.mock.restoreAll());
    return runTest(context, () => call(body, context));
  });
  return Promise.resolve();
}

export function describe(...args) {
  const { name, body } = readArguments(args);
  if (body) registry.group(name, body);
  return Promise.resolve();
}

const nothing = () => undefined;
test.skip = test.todo = describe.skip = describe.todo = nothing;
test.only = test.test = test.it = test;
describe.only = test.describe = test.suite = describe;
test.mock = mock;
test.before = before;
test.after = after;
test.beforeEach = beforeEach;
test.afterEach = afterEach;

export const it = test;
export const suite = describe;
export default test;
