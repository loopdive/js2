// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// What the test frameworks here share: comparing values, matching errors, and a test that remembers its failures.
import { matcher, same, text } from "./registry.ts";

export { matcher, same, text };

export function fail(message) {
  throw new Error(message);
}

export function check(holds, message, fallback) {
  if (!holds) fail(message === undefined ? fallback : message instanceof Error ? message.message : String(message));
}

export const isPromise = (value) => value !== null && typeof value === "object" && typeof value.then === "function";

export const mismatch = (actual, expected) => "got " + text(actual) + ", expected " + text(expected);

const isPlain = (value) => {
  const prototype = Object.getPrototypeOf(value);
  return prototype === null || prototype === Object.prototype || Array.isArray(value);
};

const isOfClass = (value, type) => value !== null && value !== undefined && Object(value) instanceof type;

/**
 * Does `value` look like `pattern`: some properties of an object, a regular expression for a text, or the value itself?
 * As tap has it, a text also looks like a part of it, a value like its class, and a missing property like `undefined`.
 */
export function looksLike(value, pattern, asInTap = false) {
  if (pattern instanceof RegExp) return pattern.test(String(value));
  if (asInTap && typeof pattern === "function" && value !== pattern) return isOfClass(value, pattern);
  if (asInTap && typeof pattern === "string") return typeof value === "string" && value.includes(pattern);
  if (pattern === null || typeof pattern !== "object" || !isPlain(pattern)) return same(value, pattern);
  if (value === null || (typeof value !== "object" && typeof value !== "function")) return false;
  if (Array.isArray(pattern) && !(Array.isArray(value) && value.length === pattern.length)) return false;
  return Object.keys(pattern).every((key) => (asInTap || key in value) && looksLike(value[key], pattern[key], asInTap));
}

/** Does a thrown value fit what a test expects of it: a class, a message, a pattern, a function or some properties? */
export function isExpectedError(error, expected) {
  if (expected === undefined || expected === null) return true;
  const message = error !== null && typeof error === "object" && "message" in error ? error.message : String(error);
  if (typeof expected === "string") return message.includes(expected);
  if (expected instanceof RegExp) return expected.test(String(error)) || expected.test(message);
  if (typeof expected === "function") {
    if (expected === Error || expected.prototype instanceof Error) return error instanceof expected;
    return expected.prototype !== undefined && error instanceof expected ? true : Boolean(expected(error));
  }
  if (expected instanceof Error) return message === expected.message;
  return looksLike(error, expected);
}

const NOTHING = {};

/** What a call throws, or `undefined` with a failure where it throws nothing or something else. */
export function thrownBy(call, expected, message) {
  let error = NOTHING;
  try {
    call();
  } catch (thrown) {
    error = thrown;
  }
  check(error !== NOTHING, message, "expected an error, and nothing was thrown");
  check(isExpectedError(error, expected), message, "another error than expected: " + text(error && error.message));
  return error;
}

export async function rejectionOf(work, expected, message) {
  let error = NOTHING;
  try {
    await (typeof work === "function" ? work() : work);
  } catch (thrown) {
    error = thrown;
  }
  check(error !== NOTHING, message, "expected a rejection, and there was none");
  check(isExpectedError(error, expected), message, "another rejection than expected: " + text(error && error.message));
  return error;
}

const then = (value, next) => (isPromise(value) ? value.then(next) : next());

/** What a test function was called with, in any order: a name, options and the body. */
export function readArguments(args) {
  const body = args.find((value) => typeof value === "function");
  const name = typeof args[0] === "string" ? args[0] : body ? body.name : "";
  const options = args.find((value) => value !== null && typeof value === "object") ?? {};
  return { name, body: options.skip || options.todo ? undefined : body, options };
}

let running;
export const runningTest = () => running;

/**
 * One run of a test, for every framework: it remembers each failure, counts assertions, waits for the work that the
 * test started, and cleans up whatever happens. It answers a promise only where something has to be waited for.
 */
export class TestRun {
  constructor(name) {
    this.name = name;
    this.failures = [];
    this.asserted = 0;
    this.planned = undefined;
    this.work = undefined;
    this.cleanups = [];
  }
  remember(error) {
    this.failures.push(error ?? new Error("thrown: " + String(error)));
  }
  plan(count) {
    this.planned = count;
  }
  cleanup(hook) {
    this.cleanups.push(hook);
  }

  /** Does this after what is still going on in the test. */
  queue(next) {
    const work = this.work === undefined ? next() : this.work.then(next);
    this.work = isPromise(work) ? work.then(undefined, (error) => this.remember(error)) : undefined;
    return this.work ?? Promise.resolve();
  }
  /** Runs an assertion. Where it fails, the test fails, even one that catches the error. */
  attempt(assertion, isThrown = false) {
    this.asserted++;
    const failed = (error) => {
      this.remember(error);
      if (isThrown) throw error;
      return this.onAssertion(false);
    };
    let value;
    try {
      value = assertion();
    } catch (error) {
      return failed(error);
    }
    if (!isPromise(value)) return this.onAssertion(value === undefined ? true : value);
    const settled = value.then((result) => this.onAssertion(result), failed);
    this.queue(() => settled);
    return settled;
  }
  onAssertion(value) {
    return value;
  }
  /** A test within this one counts as an assertion of it. */
  runWithin(inner, body) {
    this.asserted++;
    return this.queue(() =>
      then(inner.start(body), () => {
        for (const error of inner.failures) this.remember(error);
        this.onAssertion(true);
      }),
    );
  }

  /** Runs the whole test and remembers what fails. */
  start(body) {
    const outer = running;
    running = this;
    let result;
    try {
      result = body(this);
    } catch (error) {
      this.remember(error);
    }
    if (isPromise(result)) result = result.then(undefined, (error) => this.remember(error));
    const steps = [() => this.settle(), () => this.untilOver(), () => this.cleanUp()];
    const step = () => (steps.length > 0 ? then(steps.shift()(), step) : this.finish(outer));
    return then(result, step);
  }
  settle() {
    const { work } = this;
    return work?.then(() => (this.work === work ? undefined : this.settle()));
  }
  /** Waits for the end that a test announces itself, in the frameworks that have that. */
  untilOver() {}
  cleanUp() {
    while (this.cleanups.length > 0) {
      try {
        const result = this.cleanups.pop()();
        if (!isPromise(result)) continue;
        return result.then(undefined, (error) => this.remember(error)).then(() => this.cleanUp());
      } catch (error) {
        this.remember(error);
      }
    }
  }
  finish(outer) {
    running = outer;
    if (this.failures.length === 0) this.judge();
  }
  judge() {
    if (this.planned !== undefined && this.asserted !== this.planned)
      this.remember(new Error("planned " + this.planned + " assertions, ran " + this.asserted));
  }
  report() {
    if (this.failures.length > 0) throw this.failures[0];
  }
}

/** Runs it as a test of the program, which fails by throwing. */
export const runTest = (run, body) => then(run.start(body), () => run.report());

/** A function that remembers how it was called, in the shape of node:test's `mock.fn`. */
export function mockFunction(original = () => undefined, implementation = original) {
  const calls = [];
  let current = implementation;
  function mocked(...args) {
    const call = { arguments: args, this: this, result: undefined, error: undefined, target: new.target };
    calls.push(call);
    try {
      call.result = current.apply(this, args);
      return call.result;
    } catch (error) {
      call.error = error;
      throw error;
    }
  }
  mocked.mock = {
    calls,
    callCount: () => calls.length,
    resetCalls: () => void (calls.length = 0),
    mockImplementation: (next) => void (current = next),
    restore: () => void (current = original),
  };
  return mocked;
}

/** Mocks that are all undone at once. */
export class Mocks {
  constructor() {
    this.undo = [];
  }
  fn(original, implementation) {
    return mockFunction(original, implementation);
  }
  method(object, key, implementation) {
    const own = Object.getOwnPropertyDescriptor(object, key);
    const mocked = mockFunction(object[key], typeof implementation === "function" ? implementation : object[key]);
    const restore = () => (own ? Object.defineProperty(object, key, own) : delete object[key]);
    mocked.mock.restore = restore;
    this.undo.push(restore);
    Object.defineProperty(object, key, { configurable: true, enumerable: true, writable: true, value: mocked });
    return mocked;
  }
  /** Sets a property for as long as the mocks last. */
  value(object, key, value) {
    const own = Object.getOwnPropertyDescriptor(object, key);
    this.undo.push(() => (own ? Object.defineProperty(object, key, own) : delete object[key]));
    Object.defineProperty(object, key, { configurable: true, enumerable: true, writable: true, value });
  }
  restoreAll() {
    while (this.undo.length > 0) this.undo.pop()();
  }
  reset() {
    this.restoreAll();
  }
}
