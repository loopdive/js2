// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Mocha's functions. Its tests find them in the global scope, so each test file gets an import of them.
import { afterAll, afterEach, beforeAll, beforeEach, group, register, tableTests } from "./registry.ts";

/** What `this` is in a test. */
const context = () => ({ timeout() {}, slow() {}, retries() {}, skip() {} });
/** A test or suite that the package itself leaves out. */
const skipped = () => undefined;
skipped.each = skipped.for = skipped.runIf = skipped.skipIf = () => skipped;
const atOnce = (add) => add;

/** A function with a parameter calls it when it is done. */
export const runner = (body) => () =>
  body.length === 0
    ? body.call(context())
    : new Promise((resolve, reject) => body.call(context(), (error) => (error ? reject(error) : resolve())));

const bodyOf = (args) => args.find((value) => typeof value === "function");

/** `add` with what the frameworks have on it. `when` makes of a function one that adds what it is given at its time. */
function withModifiers(base, when) {
  const add = when(base);
  add.skip = add.todo = skipped;
  // The tests run one after another, whatever they allow.
  add.only = add.concurrent = add.sequential = add;
  add.each = (cases, ...values) => when(tableTests(base, cases, ...values));
  add.for =
    (rows) =>
    (name, ...rest) => {
      const body = bodyOf(rest);
      for (const row of rows) add(name, (context) => body(row, context));
    };
  add.runIf = (condition) => (condition ? add : skipped);
  add.skipIf = (condition) => (condition ? skipped : add);
  return add;
}

/** A framework's `it` and `describe`. `run` makes of a test's body the function that the registry calls. */
export function testFunctions(run, when = atOnce) {
  function it(name, ...args) {
    const body = bodyOf(args);
    if (body) register(name, run(body));
    return context();
  }
  function describe(name, ...args) {
    const body = bodyOf(args);
    if (body)
      group(name, () => {
        // What it adds later would be in no list.
        if (body.call(context()) instanceof Promise) throw new Error("this setup does not wait for a suite's body");
      });
  }
  return { it: withModifiers(it, when), describe: withModifiers(describe, when) };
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
