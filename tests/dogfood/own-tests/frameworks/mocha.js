// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Mocha's functions. Its tests find them in the global scope, so each test file gets an import of them.
import { afterAll, afterEach, beforeAll, beforeEach, group, register, tableTests } from "./registry.ts";

/** What `this` is in a test. */
const context = () => ({ timeout() {}, slow() {}, retries() {}, skip() {} });
const nothing = () => undefined;

/** A function with a parameter calls it when it is done. */
const runner = (body) => () =>
  body.length === 0
    ? body.call(context())
    : new Promise((resolve, reject) => body.call(context(), (error) => (error ? reject(error) : resolve())));

const bodyOf = (args) => args.find((value) => typeof value === "function");

/** A framework's `it` and `describe`. `run` makes of a test's body the function that the registry calls. */
export function testFunctions(run) {
  function it(name, ...args) {
    const body = bodyOf(args);
    if (body) register(name, run(body));
    return context();
  }
  function describe(name, ...args) {
    const body = bodyOf(args);
    if (body) group(name, () => void body.call(context()));
  }
  for (const add of [it, describe]) {
    add.skip = add.todo = nothing;
    // The tests run one after another, whatever they allow.
    add.only = add.concurrent = add.sequential = add;
    add.each = (cases, ...values) => tableTests(add, cases, ...values);
    add.runIf = (condition) => (condition ? add : nothing);
    add.skipIf = (condition) => (condition ? nothing : add);
  }
  return { it, describe };
}
export const { it, describe } = testFunctions(runner);

const hook =
  (add) =>
  (...args) =>
    add(runner(bodyOf(args)));
export const before = hook(beforeAll);
export const after = hook(afterAll);
const beforeEachTest = hook(beforeEach);
const afterEachTest = hook(afterEach);
export { afterEachTest as afterEach, beforeEachTest as beforeEach };
export { describe as context, it as specify, it as test };
