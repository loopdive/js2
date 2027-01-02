import { mkdirSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { dirname, extname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { performance } from "node:perf_hooks";
import * as ts from "typescript";
import {
  readWorkerCompileDuration,
  stripWorkerProtocol,
  withUpstreamTestTimeout,
} from "./upstream-suite-worker-protocol.mjs";
import { standaloneTestModuleSource, assertStandaloneUpstreamLane } from "./upstream-standalone-lane.mjs";
import {
  attributeRejections,
  createUnhandledRejectionSink,
  moduleRejectionText,
} from "./upstream-unhandled-rejections.mjs";

// The assertions are intentionally small, deterministic JavaScript. They are
// runner infrastructure; the registered callback bodies remain the exact
// upstream source. Both Node and Wasm execute this same shim.
export const UPSTREAM_TEST_SHIM = String.raw`
// Node exposes the process-wide host as the global binding; browser-oriented upstream
// suites (including Redux's warning tests) use that spelling directly. Keep
// the alias explicit in both the native and Wasm lanes instead of treating a
// missing Node compatibility global as a package failure.
var global = globalThis;
// Some original Jest units pass the timer globals as bare identifiers. Keep
// those names live through globalThis so fake-timer installation and spy
// replacement update the same host function in both Node and Wasm lanes.
function setTimeout(callback, delay) {
  if (__upstreamFakeTimers !== null) {
    __upstreamRecordTimerSpy("setTimeout", [callback, delay]);
    return __upstreamFakeTimers.fakeSetTimeout(callback, delay);
  }
  return globalThis.setTimeout(callback, delay);
}
function clearTimeout(timer) {
  if (__upstreamFakeTimers !== null) {
    __upstreamRecordTimerSpy("clearTimeout", [timer]);
    return __upstreamFakeTimers.fakeClearTimeout(timer);
  }
  return globalThis.clearTimeout(timer);
}
const __upstreamBareTimerAliases = { setTimeout, clearTimeout };
const __upstreamTests = [];
const __upstreamErrors = [];
let __upstreamSnapshotMatcher = null;
let __upstreamSnapshotEntries = null;
let __upstreamSnapshotUsed = null;
let __upstreamCurrentTestName = "";
let __upstreamAssertion = 0;
function __upstreamFail(message) { throw new Error(String(message || "Assertion failed")); }
function __upstreamValue(value) {
  const kind = typeof value;
  if (value === null || kind === "undefined" || kind === "string" || kind === "number" || kind === "boolean") {
    return kind + ":" + String(value);
  }
  return kind;
}
/** Stands in an expected value for every value that it matches, as Jest's expect.any(Number) does. */
class __UpstreamMatcher {
  constructor(matches) { this.matches = matches; }
}
/** 'keysOf': which properties of an object count. */
function __upstreamSame(a, b, keysOf = Object.keys) {
  if (Object.is(a, b)) return true;
  if (b instanceof __UpstreamMatcher) return b.matches(a);
  if (a == null || b == null || typeof a !== typeof b) return false;
  if (typeof a !== "object") return false;
  if (a instanceof Date || b instanceof Date) return a instanceof Date && b instanceof Date && +a === +b;
  if (a instanceof RegExp || b instanceof RegExp) return a instanceof RegExp && b instanceof RegExp && String(a) === String(b);
  if (a instanceof Error || b instanceof Error) {
    if (!(a instanceof Error && b instanceof Error) || a.name !== b.name || a.message !== b.message) return false;
  }
  const aIsArray = Array.isArray(a);
  const bIsArray = Array.isArray(b);
  if (aIsArray || bIsArray) {
    if (!aIsArray || !bIsArray || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!__upstreamSame(a[i], b[i], keysOf)) return false;
    return true;
  }
  const aIsSet = a instanceof Set;
  const bIsSet = b instanceof Set;
  if (aIsSet || bIsSet) {
    if (!aIsSet || !bIsSet || a.size !== b.size) return false;
    const unmatched = Array.from(b);
    for (const value of a) {
      const index = unmatched.findIndex((candidate) => __upstreamSame(value, candidate, keysOf));
      if (index < 0) return false;
      unmatched.splice(index, 1);
    }
    return true;
  }
  const aIsMap = a instanceof Map;
  const bIsMap = b instanceof Map;
  if (aIsMap || bIsMap) {
    if (!aIsMap || !bIsMap || a.size !== b.size) return false;
    const unmatched = Array.from(b);
    for (const [key, value] of a) {
      const index = unmatched.findIndex(
        (candidate) => __upstreamSame(key, candidate[0], keysOf) && __upstreamSame(value, candidate[1], keysOf),
      );
      if (index < 0) return false;
      unmatched.splice(index, 1);
    }
    return true;
  }
  if (typeof a.length === "number" || typeof b.length === "number") {
    if (typeof a.length !== "number" || typeof b.length !== "number" || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!__upstreamSame(a[i], b[i], keysOf)) return false;
    return true;
  }
  const ak = keysOf(a), bk = keysOf(b);
  if (ak.length !== bk.length) return false;
  for (let i = 0; i < ak.length; i++) {
    const key = ak[i];
    if (!Object.prototype.hasOwnProperty.call(b, key) || !__upstreamSame(a[key], b[key], keysOf)) return false;
  }
  return true;
}
/** Jest's toEqual takes a property that is undefined for none. */
const __upstreamDefinedKeys = (value) => Object.keys(value).filter((key) => value[key] !== undefined);
function __upstreamSubset(actual, expected) {
  if (Object.is(actual, expected)) return true;
  if (actual == null || expected == null || typeof expected !== "object") return false;
  if (Array.isArray(actual) || Array.isArray(expected)) {
    if (!Array.isArray(actual) || !Array.isArray(expected) || actual.length !== expected.length) return false;
    for (let index = 0; index < expected.length; index++) {
      if (!__upstreamSubset(actual[index], expected[index])) return false;
    }
    return true;
  }
  const keys = Object.keys(expected);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    if (!(key in Object(actual)) || !__upstreamSubset(actual[key], expected[key])) return false;
  }
  return true;
}
function __upstreamThrown(value) {
  try { value(); } catch (error) { return error; }
  return null;
}
function __upstreamThrownMatches(error, expected) {
  if (error === null) return false;
  if (expected === undefined) return true;
  const message = error && error.message !== undefined ? String(error.message) : String(error);
  if (expected instanceof RegExp) return expected.test(message);
  if (typeof expected === "string") return message.includes(expected);
  if (typeof expected === "function") return error instanceof expected || error.name === expected.name;
  if (expected instanceof Error) return message === expected.message;
  return true;
}
function __upstreamNormalizeAnsi(value) {
  return String(value)
    .replace(/\u001b\[2m/g, "<dim>")
    .replace(/\u001b\[22m/g, "</intensity>")
    .replace(/\u001b\[0m/g, "</>");
}
function __upstreamInstallSnapshotMatcher(entries) {
  __upstreamSnapshotEntries = entries;
  __upstreamSnapshotUsed = [];
}
function __upstreamSnapshotMatches(actual) {
  if (__upstreamSnapshotEntries === null || __upstreamSnapshotUsed === null) return false;
  const current = String(__upstreamCurrentTestName);
  const serialized = __upstreamNormalizeAnsi(
    typeof __upstreamPrettyFormat === "function"
      ? __upstreamPrettyFormat(actual, {escapeString: false})
      : String(actual),
  );
  const candidates = [];
  for (let index = 0; index < __upstreamSnapshotEntries.length; index++) {
    const name = String(__upstreamSnapshotEntries[index][0]);
    if (__upstreamSnapshotUsed[index] || (name !== current && !name.endsWith(" " + current))) continue;
    const expected = String(__upstreamSnapshotEntries[index][1]);
    candidates.push(expected);
    const stringSnapshotMatches = typeof actual === "string" && serialized === '"' + expected + '"';
    if (serialized === expected || stringSnapshotMatches) {
      __upstreamSnapshotUsed[index] = true;
      return true;
    }
  }
  if (candidates.length > 0) __upstreamFail("snapshot mismatch: " + serialized + " != " + candidates.join(" || "));
  return false;
}
/** How a promise, or the one that a function returns, ends. */
function __upstreamSettled(actual) {
  // Attach the handlers now: a promise that the test awaits later must not count as an unhandled rejection.
  return Promise.resolve(typeof actual === "function" ? __upstreamCall(actual) : actual).then(
    function(value) { return { value, isRejected: false }; },
    function(value) { return { value, isRejected: true }; },
  );
}
/** Every matcher for what a settled promise resolved to or was rejected with. */
function __upstreamSettledMatchers(settled, names, isRejected, isNot) {
  const matchers = {};
  const label = (isRejected ? "rejects." : "resolves.") + (isNot ? "not." : "");
  for (const name of names)
    matchers[name] = async function(...expected) {
      const outcome = await settled;
      const value = outcome.value;
      if (outcome.isRejected !== isRejected)
        __upstreamFail(label + name + (isRejected ? " expected a rejected promise" : " received an unexpected rejection: " + (value && value.message !== undefined ? value.message : String(value))));
      // Jest asks what a promise resolved to whether it throws, and takes what it was rejected with as thrown.
      const isThrow = name.startsWith("toThrow") && (isRejected || typeof value !== "function");
      const assertion = __upstreamExpect(isThrow ? function() { if (isRejected) throw value; return value; } : value);
      return (isNot ? assertion.not : assertion)[name](...expected);
    };
  return matchers;
}
function __upstreamCall(body) {
  try { return body(); } catch (error) { return Promise.reject(error); }
}
function __upstreamNormalizeInlineSnapshot(value) {
  return String(value)
    .trim()
    .split("\n")
    .map((line) => line.trim())
    .join("\n")
    .replace(/,\n([}\]])/g, "\n$1");
}
function __upstreamInlineSnapshotValue(value) {
  if (typeof value === "string") return JSON.stringify(value);
  if (value === undefined) return "undefined";
  try {
    const serialized = JSON.stringify(value, null, 2);
    return serialized === undefined ? String(value) : serialized;
  } catch {
    return String(value);
  }
}
/** What a framework has to say about a value and its inline snapshot, where it compares them itself. */
let __upstreamInlineMismatch;
function __upstreamInline(value, args, isError) {
  const problem = __upstreamInlineMismatch(value, args, isError);
  if (problem !== undefined) __upstreamFail("assertion " + __upstreamAssertion + " " + problem);
}
/** What Jest and Vitest write for an error: its message in quotes, and the error in brackets. */
function __upstreamErrorSnapshots(error) {
  if (error === null) return [];
  const message = error && error.message !== undefined ? String(error.message) : String(error);
  return ['"' + message + '"', "[" + ((error && error.name) || "Error") + (message && ": " + message) + "]"].map(__upstreamNormalizeInlineSnapshot);
}
/** Each matcher the other way round. */
function __upstreamNot(actual, positive, names) {
  const negative = {};
  for (const name of names)
    negative[name] = function(...expected) {
      if (name.startsWith("toThrow") && typeof actual !== "function") __upstreamFail("not." + name + ": not callable");
      if (__upstreamInlineMismatch && name.endsWith("InlineSnapshot")) __upstreamFail("not." + name + ": not allowed");
      let isMet = true;
      try { positive[name](...expected); } catch { isMet = false; }
      if (isMet) __upstreamFail("assertion " + __upstreamAssertion + " unexpectedly met: not." + name);
    };
  return negative;
}
function __upstreamExpect(actual) {
  const positive = {
    toBe(expected) { const n = ++__upstreamAssertion; if (!Object.is(actual, expected)) __upstreamFail("assertion " + n + " toBe: " + __upstreamValue(actual) + " != " + __upstreamValue(expected)); },
    toEqual(expected) { const n = ++__upstreamAssertion; if (!__upstreamSame(actual, expected, __upstreamDefinedKeys)) __upstreamFail("assertion " + n + " toEqual mismatch: " + __upstreamValue(actual) + " != " + __upstreamValue(expected)); },
    toStrictEqual(expected) { const n = ++__upstreamAssertion; if (!__upstreamSame(actual, expected)) __upstreamFail("assertion " + n + " toStrictEqual mismatch"); },
    toBeUndefined() { const n = ++__upstreamAssertion; if (actual !== undefined) __upstreamFail("assertion " + n + " expected undefined, got " + __upstreamValue(actual)); },
    toBeDefined() { const n = ++__upstreamAssertion; if (actual === undefined) __upstreamFail("assertion " + n + " expected defined value"); },
    toBeNull() { const n = ++__upstreamAssertion; if (actual !== null) __upstreamFail("assertion " + n + " expected null, got " + __upstreamValue(actual)); },
    toBeTruthy() { const n = ++__upstreamAssertion; if (!actual) __upstreamFail("assertion " + n + " expected truthy value"); },
    toBeFalsy() { const n = ++__upstreamAssertion; if (actual) __upstreamFail("assertion " + n + " expected falsey value"); },
    toHaveLength(expected) { const n = ++__upstreamAssertion; if (actual == null || actual.length !== expected) __upstreamFail("assertion " + n + " length mismatch"); },
    toContain(expected) { const n = ++__upstreamAssertion; if (actual == null || typeof actual.includes !== "function" || !actual.includes(expected)) __upstreamFail("assertion " + n + " expected contained value"); },
    toHaveProperty(expected, ...value) { const n = ++__upstreamAssertion; if (actual == null || !(expected in Object(actual))) __upstreamFail("assertion " + n + " missing property " + String(expected)); if (value.length > 0 && !__upstreamSame(actual[expected], value[0])) __upstreamFail("assertion " + n + " another value of property " + String(expected)); },
    toMatchObject(expected) { const n = ++__upstreamAssertion; if (!__upstreamSubset(actual, expected)) __upstreamFail("assertion " + n + " object subset mismatch"); },
    toMatch(expected) { const n = ++__upstreamAssertion; const value = String(actual); if (expected instanceof RegExp ? !expected.test(value) : !value.includes(String(expected))) __upstreamFail("assertion " + n + " pattern mismatch"); },
    toMatchInlineSnapshot(...args) { const n = ++__upstreamAssertion; if (__upstreamInlineMismatch) return __upstreamInline(actual, args, false); const [expected] = args; const value = __upstreamNormalizeInlineSnapshot(__upstreamInlineSnapshotValue(actual)); const snapshot = __upstreamNormalizeInlineSnapshot(expected); if (value !== snapshot) __upstreamFail("assertion " + n + " inline snapshot mismatch: " + value + " != " + snapshot); },
    toBeGreaterThan(expected) { const n = ++__upstreamAssertion; if (!(actual > expected)) __upstreamFail("assertion " + n + " expected greater value"); },
    toHaveBeenCalled() { const n = ++__upstreamAssertion; const calls = __upstreamMockCalls(actual); if (!calls || calls.length === 0) __upstreamFail("assertion " + n + " expected spy to be called"); },
    toHaveBeenCalledWith(...expected) { const n = ++__upstreamAssertion; const calls = __upstreamMockCalls(actual); if (!calls || !Array.from(calls).some((call) => __upstreamSame(call, expected))) __upstreamFail("assertion " + n + " expected matching spy call"); },
    toHaveBeenLastCalledWith(...expected) { const n = ++__upstreamAssertion; const calls = __upstreamMockCalls(actual); if (!calls || !__upstreamSame(calls[calls.length - 1], expected)) __upstreamFail("assertion " + n + " expected matching last spy call"); },
    toHaveBeenNthCalledWith(index, ...expected) { const n = ++__upstreamAssertion; const calls = __upstreamMockCalls(actual); if (!calls || !__upstreamSame(calls[index - 1], expected)) __upstreamFail("assertion " + n + " expected matching spy call"); },
    toHaveBeenCalledTimes(expected) { const n = ++__upstreamAssertion; const calls = __upstreamMockCalls(actual); if (!calls || calls.length !== expected) __upstreamFail("assertion " + n + " spy call count mismatch: " + (calls ? calls.length : "no spy") + " != " + expected + ""); },
    toBeGreaterThanOrEqual(expected) { const n = ++__upstreamAssertion; if (!(actual >= expected)) __upstreamFail("assertion " + n + " expected a value of at least " + __upstreamValue(expected)); },
    toBeLessThan(expected) { const n = ++__upstreamAssertion; if (!(actual < expected)) __upstreamFail("assertion " + n + " expected a smaller value"); },
    toBeLessThanOrEqual(expected) { const n = ++__upstreamAssertion; if (!(actual <= expected)) __upstreamFail("assertion " + n + " expected a value of at most " + __upstreamValue(expected)); },
    toHaveBeenCalledExactlyOnceWith(...expected) { positive.toHaveBeenCalledTimes(1); positive.toHaveBeenCalledWith(...expected); },
    toHaveBeenCalledOnce() { positive.toHaveBeenCalledTimes(1); },
    toBeCalled() { positive.toHaveBeenCalled(); },
    toBeCalledWith(...expected) { positive.toHaveBeenCalledWith(...expected); },
    toBeCalledTimes(expected) { positive.toHaveBeenCalledTimes(expected); },
    toBeCalledOnce() { positive.toHaveBeenCalledTimes(1); },
    toContainEqual(expected) { const n = ++__upstreamAssertion; if (!Array.from(actual).some((entry) => __upstreamSame(entry, expected))) __upstreamFail("assertion " + n + " expected contained equal value"); },
    toBeNaN() { const n = ++__upstreamAssertion; if (!Number.isNaN(actual)) __upstreamFail("assertion " + n + " expected NaN, got " + __upstreamValue(actual)); },
    toBeInstanceOf(expected) { const n = ++__upstreamAssertion; if (typeof expected !== "function" || !(actual instanceof expected)) __upstreamFail("assertion " + n + " instance mismatch"); },
    instanceOf(expected) { const n = ++__upstreamAssertion; if (typeof expected !== "function" || !(actual instanceof expected)) __upstreamFail("assertion " + n + " instance mismatch"); },
    toMatchSnapshot() {
      if (__upstreamSnapshotEntries === null && typeof __upstreamSnapshotMatcher !== "function") {
        __upstreamFail("snapshot assertion requires a package-specific snapshot adapter");
      }
      const n = ++__upstreamAssertion;
      const matched =
        __upstreamSnapshotEntries !== null ? __upstreamSnapshotMatches(actual) : __upstreamSnapshotMatcher(actual);
      if (!matched) __upstreamFail("snapshot mismatch at assertion " + n);
    },
    toThrow(expected) { const n = ++__upstreamAssertion; if (typeof actual !== "function" || !__upstreamThrownMatches(__upstreamThrown(actual), expected)) __upstreamFail("assertion " + n + " expected matching throw"); },
    toThrowErrorMatchingInlineSnapshot(...args) { const n = ++__upstreamAssertion; const error = typeof actual === "function" ? __upstreamThrown(actual) : null; if (__upstreamInlineMismatch) { if (error === null) __upstreamFail("assertion " + n + " expected an error"); return __upstreamInline(error, args, true); } const [expected] = args; const texts = __upstreamErrorSnapshots(error); if (!texts.includes(__upstreamNormalizeInlineSnapshot(expected))) __upstreamFail("assertion " + n + " error snapshot mismatch: " + texts.join(" or ") + " != " + expected); },
    toBeTypeOf(expected) { const n = ++__upstreamAssertion; if (typeof actual !== expected) __upstreamFail("assertion " + n + " toBeTypeOf: " + typeof actual + " != " + expected); },
    toSatisfy(expected) { const n = ++__upstreamAssertion; if (!expected(actual)) __upstreamFail("assertion " + n + " expected another value than " + __upstreamValue(actual)); },
    toThrowError(expected) { positive.toThrow(expected); },
  };
  const names = Object.keys(positive);
  Object.defineProperty(positive, "not", { get: () => __upstreamNot(actual, positive, names) });
  const endings = { resolves: false, rejects: true };
  for (const key of Object.keys(endings))
    Object.defineProperty(positive, key, {
      get() {
        const settled = __upstreamSettled(actual);
        const matchers = __upstreamSettledMatchers(settled, names, endings[key], false);
        matchers.not = __upstreamSettledMatchers(settled, names, endings[key], true);
        return matchers;
      },
    });
  return positive;
}
const expect = __upstreamExpect;
const __upstreamMatcher = (matches) => new __UpstreamMatcher(matches);
expect.any = (type) => __upstreamMatcher((value) => value != null && (value instanceof type || Object(value) instanceof type));
expect.anything = () => __upstreamMatcher((value) => value != null);
expect.objectContaining = (expected) => __upstreamMatcher((value) =>
  value != null && Object.keys(expected).every((key) => key in Object(value) && __upstreamSame(value[key], expected[key])));
expect.arrayContaining = (expected) => __upstreamMatcher((value) =>
  Array.isArray(value) && expected.every((entry) => value.some((of) => __upstreamSame(of, entry))));
expect.stringContaining = (expected) => __upstreamMatcher((value) => typeof value === "string" && value.includes(expected));
expect.stringMatching = (expected) => __upstreamMatcher((value) => typeof value === "string" && new RegExp(expected).test(value));
expect.unreachable = (message) => __upstreamFail(message || "reached what it must not reach");
expect.not = {};
for (const name of ["objectContaining", "arrayContaining", "stringContaining", "stringMatching"])
  expect.not[name] = (expected) => { const wanted = expect[name](expected); return __upstreamMatcher((value) => !wanted.matches(value)); };
const __upstreamGlobalStubs = [];
const __upstreamEnvStubs = [];
const __upstreamSpies = [];
const __upstreamTimerSpies = { setTimeout: null, clearTimeout: null };
let __upstreamSetTimeoutCallCount = 0;
let __upstreamClearTimeoutCallCount = 0;
function __upstreamMockCalls(actual) {
  if (actual === __upstreamBareTimerAliases.setTimeout) {
    return { length: __upstreamSetTimeoutCallCount };
  }
  if (actual === __upstreamBareTimerAliases.clearTimeout) {
    return { length: __upstreamClearTimeoutCallCount };
  }
  const directMock = actual && actual.mock;
  if (directMock && directMock.calls) return directMock.calls;
  return undefined;
}
function __upstreamRecordTimerSpy(key, args) {
  if (key === "setTimeout") __upstreamSetTimeoutCallCount++;
  else if (key === "clearTimeout") __upstreamClearTimeoutCallCount++;
}
const vi = {
  fn(implementation) {
    let once = [];
    const mock = { calls: [], results: [] };
    function spy(...args) {
      mock.calls.push(args);
      const next = once.length > 0 ? once.shift() : implementation;
      const result = { type: "incomplete", value: undefined };
      mock.results.push(result);
      try {
        result.value = typeof next === "function" ? next.apply(this, args) : undefined;
        result.type = "return";
      } catch (error) {
        result.type = "throw";
        result.value = error;
        throw error;
      }
      return result.value;
    }
    return Object.assign(spy, {
      mock,
      mockClear() { mock.calls = []; mock.results = []; return spy; },
      mockReset() { once = []; implementation = undefined; return spy.mockClear(); },
      getMockImplementation() { return implementation; },
      mockImplementation(next) { implementation = next; return spy; },
      mockImplementationOnce(next) { once.push(next); return spy; },
      mockReturnValue(value) { return spy.mockImplementation(() => value); },
      mockReturnValueOnce(value) { return spy.mockImplementationOnce(() => value); },
      mockResolvedValue(value) { return spy.mockImplementation(() => Promise.resolve(value)); },
      mockResolvedValueOnce(value) { return spy.mockImplementationOnce(() => Promise.resolve(value)); },
      mockRejectedValue(value) { return spy.mockImplementation(() => Promise.reject(value)); },
      mockRejectedValueOnce(value) { return spy.mockImplementationOnce(() => Promise.reject(value)); },
      mockRestore() {},
    });
  },
  spyOn(object, key) {
    const original = object[key];
    const spy = vi.fn(function() { return original.apply(this, arguments); });
    spy.mockRestore = function() {
      object[key] = original;
      if (__upstreamTimerSpies[key] === spy) __upstreamTimerSpies[key] = null;
    };
    const bareAlias = __upstreamBareTimerAliases[key];
    if (bareAlias !== undefined) {
      bareAlias.mock = spy.mock;
      bareAlias.mockClear = spy.mockClear;
      bareAlias.mockRestore = spy.mockRestore;
      __upstreamTimerSpies[key] = spy;
      if (key === "setTimeout") __upstreamSetTimeoutCallCount = 0;
      else if (key === "clearTimeout") __upstreamClearTimeoutCallCount = 0;
    }
    __upstreamSpies.push({ object, key, original, spy });
    object[key] = spy;
    return spy;
  },
  stubGlobal(key, value) {
    const name = String(key);
    const hadOwn = Object.prototype.hasOwnProperty.call(globalThis, name);
    __upstreamGlobalStubs.push({ name, hadOwn, previous: globalThis[name] });
    globalThis[name] = value;
  },
  unstubAllGlobals() {
    for (let index = __upstreamGlobalStubs.length - 1; index >= 0; index--) {
      const stub = __upstreamGlobalStubs[index];
      if (stub.hadOwn) globalThis[stub.name] = stub.previous;
      else delete globalThis[stub.name];
    }
    __upstreamGlobalStubs.length = 0;
  },
  stubEnv(key, value) {
    if (globalThis.process && globalThis.process.env) {
      const env = globalThis.process.env;
      const name = String(key);
      __upstreamEnvStubs.push({ env, name, hadOwn: Object.prototype.hasOwnProperty.call(env, name), previous: env[name] });
      env[name] = String(value);
    }
  },
  unstubAllEnvs() {
    for (let index = __upstreamEnvStubs.length - 1; index >= 0; index--) {
      const stub = __upstreamEnvStubs[index];
      if (stub.hadOwn) stub.env[stub.name] = stub.previous;
      else delete stub.env[stub.name];
    }
    __upstreamEnvStubs.length = 0;
  },
};
function __upstreamRestoreAllMocks() {
  for (let index = __upstreamSpies.length - 1; index >= 0; index--) {
    const spy = __upstreamSpies[index];
    spy.spy.mockRestore();
  }
  __upstreamSpies.length = 0;
  __upstreamTimerSpies.setTimeout = null;
  __upstreamTimerSpies.clearTimeout = null;
  __upstreamSetTimeoutCallCount = 0;
  __upstreamClearTimeoutCallCount = 0;
}
let __upstreamFakeTimers = null;
function __upstreamUseFakeTimers() {
  if (__upstreamFakeTimers !== null) return jest;
  const timers = new Map();
  let nextTimerId = 1;
  let now = 0;
  const fakeSetTimeout = function(callback, delay) {
    const id = nextTimerId++;
    const normalizedDelay = Math.max(0, Number(delay) || 0);
    timers.set(id, { callback, at: now + normalizedDelay });
    return id;
  };
  const fakeClearTimeout = function(id) {
    timers.delete(id);
  };
  __upstreamFakeTimers = { timers, fakeSetTimeout, fakeClearTimeout, get now() { return now; }, set now(value) { now = value; } };
  return jest;
}
function __upstreamNextTimer() {
  if (__upstreamFakeTimers === null || __upstreamFakeTimers.timers.size === 0) return null;
  let next = null;
  for (const [id, entry] of __upstreamFakeTimers.timers) {
    if (next === null || entry.at < next.entry.at || (entry.at === next.entry.at && id < next.id)) {
      next = { id, entry };
    }
  }
  return next;
}
function __upstreamRunTimer(next) {
  if (__upstreamFakeTimers === null || next === null) return;
  if (!__upstreamFakeTimers.timers.has(next.id)) return;
  __upstreamFakeTimers.timers.delete(next.id);
  __upstreamFakeTimers.now = Math.max(__upstreamFakeTimers.now, next.entry.at);
  next.entry.callback();
}
function __upstreamRunAllTimers() {
  if (__upstreamFakeTimers === null) return;
  let guard = 10000;
  while (__upstreamFakeTimers.timers.size > 0) {
    if (--guard < 0) throw new Error("fake timer queue exceeded 10000 callbacks");
    __upstreamRunTimer(__upstreamNextTimer());
  }
}
function __upstreamAdvanceTimersByTime(milliseconds) {
  if (__upstreamFakeTimers === null) return;
  const target = __upstreamFakeTimers.now + Math.max(0, Number(milliseconds) || 0);
  let guard = 10000;
  while (__upstreamFakeTimers.timers.size > 0) {
    if (--guard < 0) throw new Error("fake timer queue exceeded 10000 callbacks");
    const next = __upstreamNextTimer();
    if (next === null || next.entry.at > target) break;
    __upstreamRunTimer(next);
  }
  __upstreamFakeTimers.now = target;
}
function __upstreamRunOnlyPendingTimers() {
  if (__upstreamFakeTimers === null) return;
  const pending = Array.from(__upstreamFakeTimers.timers.keys());
  for (const id of pending) {
    const entry = __upstreamFakeTimers.timers.get(id);
    if (entry !== undefined) __upstreamRunTimer({ id, entry });
  }
}
function __upstreamClearAllTimers() {
  if (__upstreamFakeTimers !== null) __upstreamFakeTimers.timers.clear();
}
function __upstreamGetTimerCount() {
  return __upstreamFakeTimers === null ? 0 : __upstreamFakeTimers.timers.size;
}
function __upstreamRunAllTimersAsync() {
  __upstreamRunAllTimers();
  return Promise.resolve();
}
function __upstreamAdvanceTimersByTimeAsync(milliseconds) {
  __upstreamAdvanceTimersByTime(milliseconds);
  return Promise.resolve();
}
function __upstreamRunOnlyPendingTimersAsync() {
  __upstreamRunOnlyPendingTimers();
  return Promise.resolve();
}
function __upstreamUseRealTimers() {
  __upstreamRestoreAllMocks();
  if (__upstreamFakeTimers === null) return jest;
  __upstreamFakeTimers = null;
  return jest;
}
function __upstreamSetSystemTime(value) {
  if (__upstreamFakeTimers !== null) {
    const timestamp = value instanceof Date ? value.getTime() : Number(value);
    if (Number.isFinite(timestamp)) __upstreamFakeTimers.now = timestamp;
  }
}
function __upstreamNow() {
  return __upstreamFakeTimers === null ? Date.now() : __upstreamFakeTimers.now;
}
function __upstreamGetRealSystemTime() {
  return Date.now();
}
// A number of Jest-owned packages publish their original tests with the Jest
// global even when the selected unit only needs spies. Keep this small facade
// backed by the same deterministic implementation as vi; package adapters can
// add a package-specific module/mock registry when a test needs more than
// function spies.
const jest = {
  fn: vi.fn,
  spyOn: vi.spyOn,
  resetModules() {},
  doMock() {},
  // The selected original units use isolateModules to make a fresh require
  // boundary. Each compiled test file already runs in its own worker/module,
  // so invoke the callback directly while preserving the public Jest seam.
  isolateModules(callback) {
    return callback();
  },
  useFakeTimers: __upstreamUseFakeTimers,
  useRealTimers: __upstreamUseRealTimers,
  runAllTimers: __upstreamRunAllTimers,
  runAllTimersAsync: __upstreamRunAllTimersAsync,
  advanceTimersByTime: __upstreamAdvanceTimersByTime,
  advanceTimersByTimeAsync: __upstreamAdvanceTimersByTimeAsync,
  runOnlyPendingTimers: __upstreamRunOnlyPendingTimers,
  runOnlyPendingTimersAsync: __upstreamRunOnlyPendingTimersAsync,
  clearAllTimers: __upstreamClearAllTimers,
  getTimerCount: __upstreamGetTimerCount,
  setSystemTime: __upstreamSetSystemTime,
  now: __upstreamNow,
  getRealSystemTime: __upstreamGetRealSystemTime,
  restoreAllMocks: __upstreamRestoreAllMocks,
};
const __upstreamBeforeEach = [];
const __upstreamAfterEach = [];
const __upstreamBeforeAll = [];
const __upstreamAfterAll = [];
function describe(_name, body) {
  const hookCount = __upstreamBeforeEach.length;
  const afterHookCount = __upstreamAfterEach.length;
  const beforeAllCount = __upstreamBeforeAll.length;
  const afterAllCount = __upstreamAfterAll.length;
  body();
  __upstreamBeforeEach.length = hookCount;
  __upstreamAfterEach.length = afterHookCount;
  __upstreamBeforeAll.length = beforeAllCount;
  __upstreamAfterAll.length = afterAllCount;
}
function __upstreamIsThenable(value) { return Boolean(value) && typeof value.then === "function"; }
function __upstreamThen(value, next) { return __upstreamIsThenable(value) ? value.then(next) : next(); }
/** Runs the hooks one after another and waits for those that answer a promise. */
function __upstreamRunHooks(hooks, from) {
  for (let index = from; index < hooks.length; index++) {
    const result = hooks[index]();
    if (__upstreamIsThenable(result)) return result.then(function() { return __upstreamRunHooks(hooks, index + 1); });
  }
}
function __upstreamRegister(name, body) {
  const hooks = __upstreamBeforeEach.slice();
  const afterHooks = __upstreamAfterEach.slice().reverse();
  const beforeAllHooks = __upstreamBeforeAll.slice();
  const afterAllHooks = __upstreamAfterAll.slice();
  __upstreamTests.push({
    name: String(name),
    beforeAllHooks,
    afterAllHooks,
    body: function(assertion) {
      const end = function() { return __upstreamRunHooks(afterHooks, 0); };
      return __upstreamThen(__upstreamRunHooks(hooks, 0), function() {
        let result;
        try {
          result = body(assertion);
        } catch (error) {
          return __upstreamThen(end(), function() { throw error; });
        }
        if (!__upstreamIsThenable(result)) return __upstreamThen(end(), function() { return result; });
        return result.then(
          function(value) { return __upstreamThen(end(), function() { return value; }); },
          function(error) { return __upstreamThen(end(), function() { throw error; }); },
        );
      });
    },
  });
}
function __upstreamRegisterTest(name, body) {
  const validName = typeof name === "string" || typeof name === "number" || (typeof name === "function" && name.name);
  if (!validName) {
    const renderedName = typeof name === "function" && !name.name ? "() => {}" : String(name);
    throw new Error("Invalid first argument, " + renderedName + ". It must be a named class, named function, number, or string.");
  }
  if (typeof body === "undefined") {
    throw new Error(
      "Missing second argument. It must be a callback function. Perhaps you want to use " +
        String.fromCharCode(96) +
        "test.todo" +
        String.fromCharCode(96) +
        " for a test placeholder.",
    );
  }
  if (typeof body !== "function") {
    throw new Error("Invalid second argument, " + String(body) + ". It must be a callback function.");
  }
  __upstreamRegister(name, body);
}
function it(name, body) { __upstreamRegisterTest(name, body); }
function test(name, body) { __upstreamRegisterTest(name, body); }
function __upstreamSkip() {}
function __upstreamTodo(description) {
  if (arguments.length !== 1 || typeof description !== "string") {
    throw new Error("Todo must be called with only a description.");
  }
}
it.skip = __upstreamSkip;
it.todo = __upstreamTodo;
test.skip = __upstreamSkip;
test.todo = __upstreamTodo;
describe.skip = __upstreamSkip;
describe.todo = __upstreamSkip;
function __upstreamCheckHook(body) {
  if (typeof body !== "function") throw new Error("Invalid first argument. It must be a callback function.");
  return body;
}
function afterEach(body) { __upstreamAfterEach.push(__upstreamCheckHook(body)); }
function beforeEach(body) { __upstreamBeforeEach.push(__upstreamCheckHook(body)); }
// Suites may share a function, so whether a suite's hook ran belongs to the suite.
function beforeAll(body) { __upstreamBeforeAll.push({ body: __upstreamCheckHook(body), ran: false }); }
function afterAll(body) { __upstreamAfterAll.push({ body: __upstreamCheckHook(body), ran: false }); }
Object.defineProperty(globalThis, "beforeEach", { configurable: true, writable: true, value: beforeEach });
Object.defineProperty(globalThis, "beforeAll", { configurable: true, writable: true, value: beforeAll });
Object.defineProperty(globalThis, "afterEach", { configurable: true, writable: true, value: afterEach });
Object.defineProperty(globalThis, "afterAll", { configurable: true, writable: true, value: afterAll });
function __upstreamCallNamedHook(name, body) {
  if (name === "beforeEach") return beforeEach(body);
  if (name === "beforeAll") return beforeAll(body);
  if (name === "afterEach") return afterEach(body);
  if (name === "afterAll") return afterAll(body);
  throw new Error("Unknown hook: " + String(name));
}
function __upstreamTableRows(strings, values) {
  const markers = [];
  let source = "";
  for (let index = 0; index < strings.length; index++) {
    source += strings[index];
    if (index < values.length) {
      const marker = "__UPSTREAM_TABLE_VALUE_" + index + "__";
      markers.push(marker);
      source += marker;
    }
  }
  const lines = source.split(/\r?\n/).map(function(line) { return line.trim(); }).filter(Boolean);
  if (lines.length === 0) return [];
  const columns = lines.shift().split("|").map(function(column) { return column.trim(); });
  const rows = [];
  for (let index = 0; index < lines.length; index++) {
    if (/^[|\- ]+$/.test(lines[index])) continue;
    const cells = lines[index].split("|").map(function(cell) { return cell.trim(); });
    const row = {};
    for (let column = 0; column < columns.length; column++) {
      let value = cells[column] || "";
      for (let marker = 0; marker < markers.length; marker++) {
        if (value === markers[marker]) value = values[marker];
      }
      row[columns[column]] = value;
    }
    rows.push(row);
  }
  return rows;
}
function __upstreamEach(cases) {
  const values = Array.prototype.slice.call(arguments, 1);
  const tableRows = Array.isArray(cases) && cases.raw && values.length > 0 ? __upstreamTableRows(cases, values) : null;
  return function(name, body) {
    const sourceCases = tableRows || cases;
    let expandRows = sourceCases.length > 0;
    for (let caseIndex = 0; caseIndex < sourceCases.length; caseIndex++) {
      if (!Array.isArray(sourceCases[caseIndex])) { expandRows = false; break; }
    }
    for (let index = 0; index < sourceCases.length; index++) {
      const sourceRow = sourceCases[index];
      const row = expandRows ? sourceRow : [sourceRow];
      const displayName = String(name)
        .replace(/%s/g, function() { return String(row[0]); })
        .replace(/\$([A-Za-z_][A-Za-z0-9_]*)/g, function(_match, key) {
          return sourceRow && typeof sourceRow === "object" && !Array.isArray(sourceRow) && key in sourceRow ? String(sourceRow[key]) : _match;
        });
      it(displayName, function() {
        if (tableRows) return body(sourceRow);
        if (row.length === 0) return body();
        if (row.length === 1) return body(row[0]);
        if (row.length === 2) return body(row[0], row[1]);
        if (row.length === 3) return body(row[0], row[1], row[2]);
        return body(row[0], row[1], row[2], row[3]);
      });
    }
  };
}
function __upstreamEachDirect(cases, name, body) {
  let expandRows = cases.length > 0;
  for (let caseIndex = 0; caseIndex < cases.length; caseIndex++) {
    if (!Array.isArray(cases[caseIndex])) { expandRows = false; break; }
  }
  for (let index = 0; index < cases.length; index++) {
    const sourceRow = cases[index];
    const row = expandRows ? sourceRow : [sourceRow];
    const displayName = String(name).replace(/%s/g, function() { return String(row[0]); });
    it(displayName, function() {
      if (row.length === 0) return body();
      if (row.length === 1) return body(row[0]);
      if (row.length === 2) return body(row[0], row[1]);
      if (row.length === 3) return body(row[0], row[1], row[2]);
      return body(row[0], row[1], row[2], row[3]);
    });
  }
}
function __upstreamDescribeEachDirect(cases, name, body) {
  let expandRows = cases.length > 0;
  for (let caseIndex = 0; caseIndex < cases.length; caseIndex++) {
    if (!Array.isArray(cases[caseIndex])) { expandRows = false; break; }
  }
  for (let index = 0; index < cases.length; index++) {
    const sourceRow = cases[index];
    const row = expandRows ? sourceRow : [sourceRow];
    if (row.length === 0) body();
    else if (row.length === 1) body(row[0]);
    else if (row.length === 2) body(row[0], row[1]);
    else if (row.length === 3) body(row[0], row[1], row[2]);
    else body(row[0], row[1], row[2], row[3]);
  }
}
it.each = __upstreamEach;
test.each = __upstreamEach;
function __upstreamDescribeEach(cases) {
  return (name, body) => {
    let expandRows = cases.length > 0;
    for (let caseIndex = 0; caseIndex < cases.length; caseIndex++) {
      if (!Array.isArray(cases[caseIndex])) { expandRows = false; break; }
    }
    for (let index = 0; index < cases.length; index++) {
      const row = expandRows ? cases[index] : [cases[index]];
      const displayName = String(name).replace(/%s/g, function() { return String(row[0]); });
      if (row.length === 0) body();
      else if (row.length === 1) body(row[0]);
      else if (row.length === 2) body(row[0], row[1]);
      else if (row.length === 3) body(row[0], row[1], row[2]);
      else body(row[0], row[1], row[2], row[3]);
    }
  };
}
describe.each = __upstreamDescribeEach;
// Vitest's expectTypeOf is erased by TypeScript and only performs compile-time
// checks. Keep the original calls executable without turning type assertions
// into fake runtime coverage in either the Node or Wasm lane.
const __upstreamTypeExpectation = () => __upstreamTypeExpectation;
for (const name of ["toEqualTypeOf", "toMatchTypeOf", "toMatchObjectType", "toExtend", "toBeString", "toBeNumber",
  "toBeBoolean", "toBeBigInt", "toBeSymbol", "toBeArray", "toBeObject", "toBeFunction", "toBeUndefined", "toBeDefined",
  "toBeNull", "toBeNullable", "toBeVoid", "toBeAny", "toBeUnknown", "toBeNever", "toBeCallableWith", "toBeConstructibleWith",
  "toHaveProperty", "not", "returns", "parameter", "parameters", "constructorParameters", "instance", "items", "resolves",
  "guards", "asserts", "thisParameter", "branded", "extract", "exclude", "pick", "omit"])
  __upstreamTypeExpectation[name] = __upstreamTypeExpectation;
const expectTypeOf = __upstreamTypeExpectation;
const __qunitAssert = {
  expect(_count) {},
  ok(value, message) { const n = ++__upstreamAssertion; if (!value) __upstreamFail("assertion " + n + ": " + (message || "expected truthy value") + "; got " + __upstreamValue(value)); },
  notOk(value, message) { const n = ++__upstreamAssertion; if (value) __upstreamFail("assertion " + n + ": " + (message || "expected falsey value") + "; got " + __upstreamValue(value)); },
  isDefined(value, message) { const n = ++__upstreamAssertion; if (value === undefined) __upstreamFail("assertion " + n + ": " + (message || "expected defined value")); },
  equal(actual, expected, message) { const n = ++__upstreamAssertion; if (actual != expected) __upstreamFail("assertion " + n + ": " + (message || "equal mismatch") + "; " + __upstreamValue(actual) + " != " + __upstreamValue(expected)); },
  notEqual(actual, expected, message) { const n = ++__upstreamAssertion; if (actual == expected) __upstreamFail("assertion " + n + ": " + (message || "notEqual mismatch") + "; unexpected " + __upstreamValue(actual)); },
  strictEqual(actual, expected, message) { const n = ++__upstreamAssertion; if (actual !== expected) __upstreamFail("assertion " + n + ": " + (message || "strictEqual mismatch") + "; " + __upstreamValue(actual) + " !== " + __upstreamValue(expected)); },
  notStrictEqual(actual, expected, message) { const n = ++__upstreamAssertion; if (actual === expected) __upstreamFail("assertion " + n + ": " + (message || "notStrictEqual mismatch") + "; unexpected " + __upstreamValue(actual)); },
  deepEqual(actual, expected, message) { const n = ++__upstreamAssertion; if (!__upstreamSame(actual, expected)) __upstreamFail("assertion " + n + ": " + (message || "deepEqual mismatch") + "; " + __upstreamValue(actual) + " != " + __upstreamValue(expected)); },
  throws(fn, expected, message) { if (!__upstreamThrownMatches(__upstreamThrown(fn), expected)) __upstreamFail(message || "expected matching throw"); },
};
function suiteModule(_name, body) { if (typeof body === "function") body(); }
const QUnit = {
  module: suiteModule,
  test(name, body) { __upstreamRegister(name, body); },
};
`;

// CommonJS package graphs can execute imported modules before the generated
// entry module initializes a top-level `var global` alias. The Node platform
// already provides the binding through codegen, so Node-oriented adapters must
// omit this browser compatibility declaration rather than observing it as
// undefined during module initialization.
export const UPSTREAM_TEST_SHIM_NODE = UPSTREAM_TEST_SHIM.replace("var global = globalThis;\n", "");

export const UPSTREAM_TEST_EXPORTS = String.raw`
export function upstreamTestCount(): number { return __upstreamTests.length; }
export function upstreamTestNames(): string[] {
  const names: string[] = [];
  for (let i = 0; i < __upstreamTests.length; i++) names.push(__upstreamTests[i].name);
  return names;
}
/** Runs a suite's own hooks once each. One that fails is due again, so that it fails every test of its suite. */
async function __upstreamRunOnce(hooks: any[]): Promise<void> {
  for (const hook of hooks) {
    if (hook.ran) continue;
    const result = hook.body();
    if (__upstreamIsThenable(result)) await result;
    hook.ran = true;
  }
}
export async function runUpstreamTest(index: number): Promise<number> {
  const test = __upstreamTests[index];
  __upstreamAssertion = 0;
  __upstreamCurrentTestName = test.name;
  __upstreamErrors[index] = "";
  let passed = 1;
  try {
    await __upstreamRunOnce(test.beforeAllHooks);
    // Await the test promise directly. Returning an anonymous object from the
    // Promise.then callbacks makes the harness result depend on that object's
    // inferred Wasm struct identity. In a large package graph (Hono's
    // trailing-slash tests), an unrelated same-shape carrier can then make
    // outcome.passed read as false even though the original callback and all
    // assertions completed successfully.
    const result = test.body(__qunitAssert);
    if (__upstreamIsThenable(result)) await result;
  } catch (error) {
    passed = 0;
    __upstreamErrors[index] = error && error.message !== undefined ? String(error.message) : String(error);
  }
  // A suite ends where the next test does not belong to it.
  const next = index + 1 < __upstreamTests.length ? __upstreamTests[index + 1].afterAllHooks : [];
  await __upstreamRunOnce(test.afterAllHooks.filter(function(hook) { return !next.includes(hook); }).reverse());
  return passed;
}
export function upstreamTestErrors(): string[] { return __upstreamErrors; }
export function cleanupUpstreamTestEnvironment(): void {
  if (typeof jest.useRealTimers === "function") jest.useRealTimers();
  if (typeof jest.restoreAllMocks === "function") jest.restoreAllMocks();
}
`;

function errorText(error) {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

function nativePathFor(generatedPath) {
  const extension = extname(generatedPath);
  return `${generatedPath.slice(0, -extension.length)}.native.mjs`;
}

/**
 * A write path to the terminal that upstream test code cannot take away.
 *
 * The native oracle lane executes upstream test bodies IN THIS PROCESS, so any
 * global a test replaces stays replaced. `console.log` is the one that matters:
 * a harness whose own progress output goes through the same binding the guest
 * just hijacked reports nothing and looks finished.
 */
const HOST_STDOUT_WRITE = process.stdout.write.bind(process.stdout);
const HOST_STDERR_WRITE = process.stderr.write.bind(process.stderr);

/**
 * Console methods an upstream suite is likely to stub. Snapshotting the listed
 * methods is not enough on its own — a test can also *add* keys — so
 * `restoreHostConsole` diffs the key set as well.
 */
const CONSOLE_METHODS = ["log", "info", "warn", "error", "debug", "trace", "dir", "table", "group", "groupEnd"];

function snapshotHostConsole() {
  const methods = new Map();
  for (const name of CONSOLE_METHODS) {
    if (name in console) methods.set(name, console[name]);
  }
  return { methods, keys: new Set(Reflect.ownKeys(console)) };
}

function restoreHostConsole(snapshot) {
  const replaced = [];
  for (const [name, original] of snapshot.methods) {
    if (console[name] !== original) {
      replaced.push(name);
      try {
        console[name] = original;
      } catch {
        /* a frozen console is the host's business, not ours */
      }
    }
  }
  for (const key of Reflect.ownKeys(console)) {
    if (snapshot.keys.has(key)) continue;
    try {
      delete console[key];
    } catch {
      /* non-configurable additions are harmless */
    }
  }
  return replaced;
}

/**
 * Run `body` with the host console guaranteed to survive it.
 *
 * Hono's `showRoutes()` suite is the motivating case (#5326): its `beforeAll`
 * swaps `console.log` for a collector array and its `afterAll` puts the real
 * one back — but a file that fails or hangs before that suite ends leaves the
 * collector in place, which then swallows every later harness line, in this
 * process, for the rest of the run. The suite kept
 * working; only the reporting went dark. Containment belongs here rather than
 * in the shim because the hazard is structural: upstream tests are guests in
 * the harness process and any of them may stub a global. Same policy as
 * `installNativeLateErrorBoundary` above — record and keep going.
 */
export async function withHostConsole(body) {
  const snapshot = snapshotHostConsole();
  try {
    return await body();
  } finally {
    const replaced = restoreHostConsole(snapshot);
    if (replaced.length > 0) {
      HOST_STDERR_WRITE(
        `[dogfood] restored host console.${replaced.join(", console.")} left stubbed by upstream test code\n`,
      );
    }
  }
}

/**
 * Print through the write path captured at module load.
 *
 * Drivers used to build their logger as `(...v) => console.log(...v)`, which
 * re-reads the (mutable) global on every call. `createHarnessLogger` resolves
 * the write path once, at import time, so harness output is independent of
 * whatever the code under measurement does to `console`.
 */
export function createHarnessLogger({ quiet = false } = {}) {
  if (quiet) return () => {};
  return (...values) => {
    HOST_STDOUT_WRITE(`${values.map((value) => (typeof value === "string" ? value : String(value))).join(" ")}\n`);
  };
}

// (#4604 S7, generalized) Late host errors from NATIVE upstream test runs must
// cost a report entry, never the process. `runNative` imports the generated
// module IN-PROCESS and try/catches only the awaited test body — but upstream
// code schedules host-timer work that can throw AFTER its test resolved.
// npm-compat refresh run 32623956233 died exactly this way: hono's
// `concurrent.js` threw "interval violated" from a `setTimeout` callback ~2
// minutes into the measurement, the uncaughtException killed node, and ALL SIX
// packages of the `libraries` matrix row lost their measurement (the partial
// report is deliberately discarded on non-zero exit). Same policy as
// react-dom's `installNativeHostErrorBoundary`: record and keep going. Every
// capture is echoed to stderr so genuine harness bugs stay visible in CI logs,
// and drained into the next run's `native.lateHostErrors`.
//
// (#5369) Unhandled REJECTIONS are handled one level finer than that. They are
// the lane's own copy of the defect this boundary was written for, but a file-
// level note loses the only thing a reader needs: which test leaked it. They
// go to a sink instead, and `runNative` folds each drained reason into the
// test that was running — the same rule the Wasm worker applies, so a lane
// difference stays visible instead of both lanes reporting "somewhere in here".
const nativeLateHostErrors = [];
let nativeLateBoundaryInstalled = false;
let nativeLateCurrentFile = null;
let nativeRejections = null;
function installNativeLateErrorBoundary() {
  if (nativeLateBoundaryInstalled) return;
  nativeLateBoundaryInstalled = true;
  nativeRejections = createUnhandledRejectionSink({ label: "dogfood native" });
  const record = (kind) => (error) => {
    const entry = {
      kind,
      file: nativeLateCurrentFile,
      name: error?.name ?? "Error",
      message: error?.message ?? String(error),
    };
    nativeLateHostErrors.push(entry);
    process.stderr.write(`[dogfood] late native host error (${kind}) in ${entry.file ?? "?"}: ${entry.message}\n`);
  };
  process.on("uncaughtException", record("uncaughtException"));
}

/** A test that waits for what never comes costs this long, and not the whole program. */
const NATIVE_TEST_LIMIT_MS = 60_000;

/** Runs a program of `UPSTREAM_TEST_EXPORTS` in Node, which says what each test should do. */
export async function runNative(generatedPath, source) {
  installNativeLateErrorBoundary();
  nativeLateCurrentFile = generatedPath;
  const transpiled = ts.transpileModule(source, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ES2022,
      allowJs: true,
    },
    fileName: generatedPath,
    reportDiagnostics: true,
  });
  const nativePath = nativePathFor(generatedPath);
  writeFileSync(nativePath, transpiled.outputText);
  // Everything from the dynamic import onward is guest code: the module's
  // top-level `describe` bodies and then every registered test body.
  return withHostConsole(async () => {
    const module = await import(`${pathToFileURL(nativePath).href}?run=${Date.now()}-${Math.random()}`);
    // The dynamic import above executed the module's top-level `describe`
    // bodies; anything they leaked belongs to the module, not to a test.
    const moduleRejections = await nativeRejections.drain();
    const count = Number(module.upstreamTestCount());
    const statuses = [];
    const errors = [];
    for (let index = 0; index < count; index++) {
      let value;
      let thrown = null;
      try {
        value = await withUpstreamTestTimeout(() => module.runUpstreamTest(index), NATIVE_TEST_LIMIT_MS, "test");
      } catch (error) {
        thrown = error;
      }
      let passed = Number(value) === 1;
      let error = thrown ? errorText(thrown) : String(module.upstreamTestErrors()[index] ?? "");
      ({ passed, error } = attributeRejections({ reasons: await nativeRejections.drain(), passed, error }));
      statuses.push(passed);
      errors.push(error);
    }
    module.cleanupUpstreamTestEnvironment?.();
    const trailingRejections = await nativeRejections.drain();
    const last = statuses.length - 1;
    if (trailingRejections.length > 0 && last >= 0) {
      const applied = attributeRejections({
        reasons: trailingRejections,
        passed: statuses[last],
        error: errors[last],
        late: true,
      });
      statuses[last] = applied.passed;
      errors[last] = applied.error;
    } else if (trailingRejections.length > 0) {
      moduleRejections.push(...trailingRejections);
    }
    return {
      count,
      names: Array.from(module.upstreamTestNames(), String),
      statuses,
      errors,
      // Rejections owned by no test. Deliberately NOT `fatal`: that field marks
      // the whole file unmeasured, which is the cliff this change removes.
      unhandledRejections: moduleRejections,
      // Late async throws recorded (not fatal) since this file's native run
      // started — see installNativeLateErrorBoundary above. Drained per run so
      // one file's stray timers are not attributed to the next.
      lateHostErrors: nativeLateHostErrors.splice(0, nativeLateHostErrors.length),
    };
  });
}

/**
 * Compile and execute one upstream module in a child process.
 *
 * `compileProject` is intentionally synchronous from the event loop's point
 * of view.  A Promise.race timeout therefore cannot interrupt a pathological
 * module: the timer never gets a chance to fire while code generation is
 * running.  Keeping the compiler and Wasm instance in a short-lived child
 * gives the suite a real hard deadline and prevents one package from wedging
 * the npm-compat workflow.
 */
/** The parent's own limits, a test runner's above all, are too small for a package and its tests in one program. */
const WORKER_LIMITS = ["--max-old-space-size=6144", "--stack-size=4000"];

function runIsolatedCompile(generatedPath, timeoutMs, workerEnv = {}) {
  return new Promise((resolve) => {
    const workerPath = new URL("./upstream-suite-compile-worker.mjs", import.meta.url);
    const args = [...process.execArgv, ...WORKER_LIMITS, fileURLToPath(workerPath), generatedPath];
    const child = spawn(process.execPath, args, {
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, ...workerEnv },
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    let stage = "compile";
    let compileDurationMs = null;
    let timer;
    const started = performance.now();
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const armTimeout = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        child.kill("SIGTERM");
        const detail = stripWorkerProtocol(stderr);
        const timeoutLabel = stage === "compile" ? "compile" : "worker execution";
        finish({
          compile: {
            success: false,
            validates: false,
            durationMs: stage === "execution" && compileDurationMs !== null ? compileDurationMs : timeoutMs,
            workerDurationMs: Math.round(performance.now() - started),
            binaryBytes: 0,
            timedOut: true,
            timeoutStage: stage,
            errors: [{ message: `${timeoutLabel} timeout after ${timeoutMs}ms${detail ? `; worker: ${detail}` : ""}` }],
          },
          wasm: null,
        });
      }, timeoutMs);
      timer.unref?.();
    };
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
      if (stage === "compile") {
        const duration = readWorkerCompileDuration(stderr);
        if (duration !== null) {
          compileDurationMs = duration;
          stage = "execution";
          armTimeout();
        }
      }
    });
    child.on("error", (error) => {
      finish({
        compile: {
          success: false,
          validates: false,
          durationMs: Math.round(performance.now() - started),
          binaryBytes: 0,
          errors: [{ message: errorText(error) }],
        },
        wasm: null,
      });
    });
    child.on("exit", (code, signal) => {
      if (settled) return;
      try {
        const result = JSON.parse(stdout.trim());
        finish(result);
      } catch {
        const detail = stripWorkerProtocol(stderr) || stdout.trim();
        finish({
          compile: {
            success: false,
            validates: false,
            durationMs: Math.round(performance.now() - started),
            binaryBytes: 0,
            errors: [{ message: `worker exited with ${signal ?? `code ${code}`}${detail && `: ${detail}`}` }],
          },
          wasm: null,
        });
      }
    });
    armTimeout();
  });
}

export async function compileAndRunUpstreamModule({
  generatedPath,
  source,
  nativeSource = source,
  timeoutMs = 180_000,
  workerEnv,
}) {
  mkdirSync(dirname(generatedPath), { recursive: true });
  // (#7013) The standalone lane compiles the same module plus a numeric
  // test-only export boundary; the native oracle always runs the unmodified
  // source. A JS-host lane request is rejected here (#8057).
  assertStandaloneUpstreamLane();
  writeFileSync(generatedPath, standaloneTestModuleSource(source, generatedPath));

  let native;
  try {
    native = await runNative(generatedPath, nativeSource);
  } catch (error) {
    return { native: { fatal: errorText(error), count: 0, names: [], statuses: [] }, compile: null, wasm: null };
  }

  const isolated = await runIsolatedCompile(generatedPath, timeoutMs, workerEnv);
  return { native, ...isolated };
}

/** The selected files whose path contains the text in the environment variable `name`, or all of them without one. */
export function filteredUpstreamPaths(suite, name) {
  const filter = String(process.env[name] ?? "").trim();
  const paths = suite.selectedPaths.filter((path) => suite.relativePath(path).includes(filter));
  if (paths.length === 0) throw new Error(`[dogfood] no upstream file matches ${name}=${JSON.stringify(filter)}`);
  return paths;
}

/** Degenerate per-file result recorded when a file never produced one. */
function unmeasuredUpstreamResult(reason) {
  return {
    native: { fatal: reason, count: 0, names: [], statuses: [], errors: [] },
    compile: { success: false, validates: false, durationMs: 0, binaryBytes: 0, errors: [{ message: reason }] },
    wasm: null,
    harnessError: reason,
  };
}

/**
 * Run one upstream file so that the suite always survives it.
 *
 * The native oracle lane is in-process, so it has no hard deadline of its own:
 * a test body that awaits a promise nothing will ever settle simply parks the
 * driver's `await` forever. With nothing else pending, Node's event loop
 * drains and the process **exits 0** — a suite that measured a fraction of its
 * files is indistinguishable from one that finished. The watchdog below is
 * deliberately NOT `unref`'d for exactly that reason: a ref'd timer keeps the
 * loop alive while a file is in flight, so a wedged file becomes a recorded
 * timeout instead of a silent success.
 *
 * The wedged microtask itself cannot be reclaimed in-process; the file is
 * scored as unmeasured and the loop moves on.
 */
export async function runUpstreamFile(file, body, { timeoutMs = 600_000 } = {}) {
  let timer;
  const watchdog = new Promise((resolve) => {
    timer = setTimeout(
      () => resolve(unmeasuredUpstreamResult(`harness watchdog: no result after ${timeoutMs}ms`)),
      timeoutMs,
    );
  });
  try {
    const result = await Promise.race([
      Promise.resolve()
        .then(body)
        .catch((error) => unmeasuredUpstreamResult(`harness error: ${errorText(error)}`)),
      watchdog,
    ]);
    if (!result || typeof result !== "object" || !result.native) {
      return { file, result: unmeasuredUpstreamResult("harness error: runner returned no native result") };
    }
    return { file, result };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Why a run produced nothing measurable, or `null` when it did.
 *
 * A selected upstream file registering zero tests is degenerate by
 * construction — the file was chosen because it has tests — so it counts as
 * unmeasured rather than as an honest zero.
 */
export function unmeasuredUpstreamReason(run) {
  if (run?.result?.harnessError) return String(run.result.harnessError);
  if (run?.result?.native?.fatal) return `native lane failed: ${run.result.native.fatal}`;
  if (!(Number(run?.result?.native?.count) > 0)) return "no upstream tests registered";
  return null;
}

/** The `N of M files produced no result` line drivers print after the headline. */
export function unmeasuredFilesLine(report) {
  const missing = report.extraction?.filesWithoutResult ?? 0;
  const total = report.compile?.modules ?? 0;
  if (missing === 0) return `[dogfood] ${total} of ${total} selected files produced a result`;
  const detail = (report.extraction?.filesWithoutResultDetail ?? [])
    .map((entry) => `${entry.file} (${entry.reason})`)
    .join("; ");
  return `[dogfood] ${missing} of ${total} selected files produced NO result: ${detail}`;
}

/**
 * Compile a generated multi-file upstream project in an isolated worker.
 * Keeping the package implementation in imported files means a test entry
 * does not have to concatenate/recompile the same large CJS body once per
 * batch, while the worker still supplies a hard deadline for pathological
 * code generation.
 */
export async function compileProjectInWorker({
  generatedRoot,
  entryFile = "entry.ts",
  files,
  timeoutMs = 300_000,
  workerEnv,
}) {
  mkdirSync(generatedRoot, { recursive: true });
  for (const [relativePath, source] of Object.entries(files)) {
    const target = join(generatedRoot, relativePath);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, source);
  }
  return runIsolatedCompile(join(generatedRoot, entryFile), timeoutMs, workerEnv);
}

/** `programs`: what was compiled, where that is not one program for each of the `runs`. */
export function summarizeUpstreamRuns({ name, pin, testFiles, selectedFiles, runs, programs = runs }) {
  const report = {
    generatedAt: new Date().toISOString(),
    package: name,
    upstreamSuite: {
      repo: pin.repo,
      tag: pin.tag,
      commit: pin.commit,
      testFiles: testFiles.length,
      testFilePaths: testFiles,
      registrationSites: pin.registrationSites,
      selectedRegistrationSites: pin.selectedRegistrationSites ?? null,
      selectedFiles,
    },
    extraction: {
      filesSeen: testFiles.length,
      filesSelected: selectedFiles.length,
      filesDeferred: testFiles.length - selectedFiles.length,
      testsRegistered: 0,
      deferredRegistrations: 0,
      // A deferred upstream registration is not a compiler failure: the
      // adapter deliberately did not execute it because its host/package
      // dependency surface is not wired yet. Keep that inventory explicit so
      // npm-compat can show unavailable infrastructure instead of making the
      // denominator look like a silent omission.
      unavailableInfra: 0,
      nativePassed: 0,
      nativeFailed: 0,
      // A selected file that hung, threw, or registered nothing is NOT a
      // legitimate zero — it is an unmeasured file, and a score computed over
      // the rest is a fraction of the suite reported as if it were the whole.
      filesWithoutResult: 0,
      filesWithoutResultDetail: [],
    },
    compile: { modules: programs.length, succeeded: 0, validated: 0, durationMs: 0, binaryBytes: 0 },
    results: { scored: 0, executed: 0, passed: 0, failed: 0, runtimeFailed: 0, tests: [] },
  };

  for (const run of runs) {
    const unmeasured = unmeasuredUpstreamReason(run);
    if (unmeasured) {
      report.extraction.filesWithoutResult++;
      report.extraction.filesWithoutResultDetail.push({ file: run.file, reason: unmeasured });
    }
  }

  for (const run of runs) {
    const native = run.result.native;
    report.extraction.testsRegistered += native.count;
    report.extraction.nativePassed += native.statuses.filter(Boolean).length;
    report.extraction.nativeFailed += native.statuses.filter((status) => !status).length;

    for (let index = 0; index < native.count; index++) {
      const nativePassed = native.statuses[index] === true;
      // A module that registered other tests than the native run says nothing about this one.
      const isSameTest = run.result.wasm?.names === undefined || run.result.wasm.names[index] === native.names[index];
      const wasmPassed = isSameTest && run.result.wasm?.statuses[index] === true;
      const status = !nativePassed
        ? "harness-incompatible"
        : run.result.wasm?.fatal
          ? "runtime-failed"
          : wasmPassed
            ? "passed"
            : "failed";
      if (nativePassed) {
        report.results.scored++;
        // A missing callback still counts against conformance. Only a
        // corresponding boolean outcome in a valid module proves execution.
        const { compile, wasm } = run.result;
        if (
          compile?.success &&
          compile.validates &&
          !wasm?.fatal &&
          isSameTest &&
          typeof wasm?.statuses?.[index] === "boolean"
        ) {
          report.results.executed++;
        }
        if (status === "passed") report.results.passed++;
        else if (status === "runtime-failed") report.results.runtimeFailed++;
        else report.results.failed++;
      }
      report.results.tests.push({
        file: run.file,
        name: native.names[index],
        status,
        nativeError: native.errors?.[index] || null,
        wasmError: run.result.wasm?.errors?.[index] || run.result.wasm?.fatal || null,
      });
    }
  }
  for (const { result } of programs) {
    if (result.compile?.success) report.compile.succeeded++;
    if (result.compile?.validates) report.compile.validated++;
    report.compile.durationMs += result.compile?.durationMs ?? 0;
    report.compile.binaryBytes += result.compile?.binaryBytes ?? 0;
  }
  const registrationSites = Number(pin.registrationSites);
  if (Number.isFinite(registrationSites)) {
    // `testsRegistered` may include expanded `test.each`/`it.each` cases and
    // therefore cannot be compared directly with the static call-site count.
    // An adapter can provide the number of static sites it selected so the
    // report keeps deferred host infrastructure visible without inventing a
    // negative or zero deferred count after table expansion.
    const selectedRegistrationSites = Number(pin.selectedRegistrationSites);
    const registeredForInventory = Number.isFinite(selectedRegistrationSites)
      ? selectedRegistrationSites
      : report.extraction.testsRegistered;
    report.extraction.deferredRegistrations = Math.max(0, registrationSites - registeredForInventory);
    report.extraction.unavailableInfra = report.extraction.deferredRegistrations;
  }
  report.compile.details = programs.map((run) => ({
    file: run.file,
    ...run.result.compile,
    // A rejection that belongs to no test is still the module's, and it must
    // be readable here rather than vanishing into a null (#5369).
    nativeError: run.result.native.fatal ?? moduleRejectionText(run.result.native.unhandledRejections) ?? null,
    runtimeError: run.result.wasm?.fatal ?? moduleRejectionText(run.result.wasm?.unhandledRejections) ?? null,
  }));
  report.target = "standalone";
  report.summary = {
    headline: `${report.results.passed}/${report.results.scored} admitted original tests pass in standalone Wasm`,
    exactDenominator: report.results.scored,
    upstreamFiles: report.extraction.filesSeen,
    deferredFiles: report.extraction.filesDeferred,
    selectedFilesRun: runs.length,
    filesWithoutResult: report.extraction.filesWithoutResult,
    filesWithoutResultDetail: report.extraction.filesWithoutResultDetail,
    nativePassed: report.extraction.nativePassed,
    nativeFailed: report.extraction.nativeFailed,
    unavailableInfra: report.extraction.unavailableInfra,
    wasmPassed: report.results.passed,
    wasmFailed: report.results.failed,
    runtimeFailed: report.results.runtimeFailed,
  };
  return report;
}

/** (#7013) The standalone lane's report keeps its `.standalone.json` name beside the retired JS-host one. */
function upstreamReportPath(reportPath) {
  return reportPath.replace(/\.json$/, ".standalone.json");
}

export function writeUpstreamReport(reportPath, report) {
  const target = upstreamReportPath(reportPath);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, `${JSON.stringify(report, null, 2)}\n`);
}

export function cliUpstreamHarness(runHarness, { reportSucceeded } = {}) {
  const jsonOnly = process.argv.includes("--json");
  // Exit 0 must mean "the harness reached its summary", nothing less. Upstream
  // test bodies run in this process; one that never settles drains the event
  // loop and Node exits 0 with a partial measurement and no error anywhere.
  // Starting non-zero and clearing it only on completion makes that failure
  // mode observable to any caller that checks the status (#5326).
  process.exitCode = 3;
  return runHarness({ quiet: jsonOnly })
    .then((report) => {
      if (jsonOnly) process.stdout.write(`${JSON.stringify(report)}\n`);
      process.exitCode = reportSucceeded && !reportSucceeded(report) ? 1 : 0;
      return report;
    })
    .catch((error) => {
      if (jsonOnly) process.stdout.write(`${JSON.stringify({ fatal: errorText(error) })}\n`);
      else HOST_STDERR_WRITE(`[dogfood] upstream suite crashed: ${errorText(error)}\n${error?.stack ?? ""}\n`);
      process.exitCode = 2;
    });
}
