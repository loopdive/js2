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

export function it(name, ...args) {
  const body = args.find((value) => typeof value === "function");
  if (body) register(name, runner(body));
  return context();
}
export function describe(name, ...args) {
  const body = args.find((value) => typeof value === "function");
  if (body) group(name, () => void body.call(context()));
}
it.skip = it.todo = describe.skip = describe.todo = nothing;
it.only = it;
describe.only = describe;
it.each = (cases, ...values) => tableTests(it, cases, ...values);
describe.each = (cases, ...values) => tableTests(describe, cases, ...values);
it.runIf = (condition) => (condition ? it : nothing);
it.skipIf = (condition) => (condition ? nothing : it);

const hook =
  (add) =>
  (...args) =>
    add(runner(args.find((value) => typeof value === "function")));
export const before = hook(beforeAll);
export const after = hook(afterAll);
const beforeEachTest = hook(beforeEach);
const afterEachTest = hook(afterEach);
export { afterEachTest as afterEach, beforeEachTest as beforeEach };
export { describe as context, it as specify, it as test };
