// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// The part of ubqtest's API that the packages' own tests use.
import {
  Mocks,
  TestRun,
  check,
  fail,
  looksLike,
  matcher,
  mismatch,
  rejectionOf,
  runningTest,
  runTest,
  same,
  text,
  thrownBy,
} from "./checks.js";
import { makeDirectory } from "./directories.js";
import { afterFile, fileName, group, register } from "./registry.ts";
import { Snapshots } from "./snapshots.js";
export { afterAll, afterEach, beforeAll, beforeEach } from "./registry.ts";

const mocks = new Mocks();
/** Clean-up that hooks asked for, before the test that it belongs to began. */
let beforeTest = [];
/** Of the last test that began, whose hooks may still compare something after its end. */
let snapshots;

// A test that skips itself does not count: it fails in Node too.
const context = { skip: (reason) => fail("skipped: " + reason) };
const bodyOf = (args) => args.find((value) => typeof value === "function");
export function test(name, ...args) {
  const body = bodyOf(args);
  const file = fileName();
  const fullName = register(name, () => {
    const run = new TestRun(name);
    snapshots = new Snapshots(file, fullName);
    run.cleanup(() => mocks.restoreAll());
    for (const hook of beforeTest) run.cleanup(hook);
    beforeTest = [];
    return runTest(run, () => body(context));
  });
}
export function describe(name, ...args) {
  group(name, bodyOf(args));
}
test.skip = describe.skip = test.todo = () => undefined;
// prettier-ignore
test.each = (cases) => (name, body) => cases.forEach((row) => test(String(name), () => body(row)));

export const cleanup = (hook) => void (runningTest() ? runningTest().cleanup(hook) : beforeTest.push(hook));
export const stub = (object, key, value) => mocks.value(object, key, value);
export function env(values) {
  for (const key of Object.keys(values)) mocks.value(process.env, key, values[key]);
}
const settled = async () => {
  for (let turn = 0; turn < 20; turn++) await undefined;
};

/** A clock that stands still, its timers too, until the test moves it. */
export function fakeClock(options = {}) {
  const clock = new Mocks();
  let now = options.now ?? Date.now();
  let timers = [];
  const start =
    (repeats) =>
    (body, delay, ...args) => {
      const timer = {
        at: now + Math.max(1, delay || 1),
        delay: Math.max(1, delay || 1),
        repeats,
        run: () => body(...args),
      };
      timer.ref = timer.unref = () => timer;
      timers.push(timer);
      return timer;
    };
  const stop = (timer) => void (timers = timers.filter((other) => other !== timer));
  clock.value(Date, "now", () => now);
  clock.value(performance, "now", () => now);
  clock.value(globalThis, "setTimeout", start(false));
  clock.value(globalThis, "setInterval", start(true));
  clock.value(globalThis, "clearTimeout", stop);
  clock.value(globalThis, "clearInterval", stop);
  /** Runs the first timer that is due by then. */
  const step = (end) => {
    const next = timers.reduce(
      (first, timer) => (timer.at <= end && !(first?.at <= timer.at) ? timer : first),
      undefined,
    );
    now = next === undefined ? end : Math.max(now, next.at);
    if (next === undefined) return false;
    if (next.repeats) next.at += next.delay;
    else stop(next);
    next.run();
    return true;
  };
  const advance = (ms) => {
    const end = now + ms;
    while (step(end));
  };
  /** Lets promises settle around each timer. */
  const tick = async (ms) => {
    const end = now + ms;
    await settled();
    while (step(end)) await settled();
  };
  const runAll = async () => {
    await settled();
    while (timers.length > 0) await tick(Math.min(...timers.map(({ at }) => at)) - now);
  };
  const restore = () => clock.restoreAll();
  cleanup(restore);
  return {
    advance,
    tick,
    runAll,
    restore,
    set: (time) => advance(time - now),
    get now() {
      return now;
    },
  };
}

/** With mocks, `mocks.mjs` put a function that takes them in the place of the import. */
export const mockImport = async (subject, mocks) => subject(mocks.map(([, exports]) => exports));
/** One outside of any test lasts as long as its file. */
export const testdir = (entries) => makeDirectory(runningTest() ?? { cleanup: afterFile }, entries);

export const any = {
  number: matcher((value) => typeof value === "number"),
  string: matcher((value) => typeof value === "string"),
  symbol: matcher((value) => typeof value === "symbol"),
  boolean: matcher((value) => typeof value === "boolean"),
  function: matcher((value) => typeof value === "function"),
  instanceOf: (kind) => matcher((value) => value instanceof kind),
};

export function assert(value, message) {
  check(value, message, "expected a true value, got " + text(value));
}
Object.assign(assert, {
  equal: (actual, expected, message) => check(Object.is(actual, expected), message, mismatch(actual, expected)),
  notEqual: (actual, expected, message) => check(!Object.is(actual, expected), message, "both are " + text(actual)),
  deepEqual: (actual, expected, message) => check(same(actual, expected), message, mismatch(actual, expected)),
  notDeepEqual: (actual, expected, message) => check(!same(actual, expected), message, "both are alike"),
  match: (value, pattern, message) => check(looksLike(value, pattern), message, text(value) + " does not match"),
  throws: (call, expected) => thrownBy(call, expected),
  rejects: (work, expected) => rejectionOf(work, expected),
  snapshot: (value, message) => snapshots.check(value, message),
});
