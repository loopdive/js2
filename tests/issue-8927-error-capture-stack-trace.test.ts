// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8927 — `Error.captureStackTrace` and `Error.stackTraceLimit`, V8's own, on the standalone Prepared path. The text of
// a `stack` is its header line there, so these programs compare that line with Node.
import { afterEach, expect, it, vi } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 240_000;
const HEADER = `const header = (o) => o.stack.split("\\n")[0];
const name = (f) => { try { f(); return "none"; } catch (error) { return error.constructor.name; } };\n`;

it.each([
  [
    "the function as a value, off the constructor, destructured and through a value",
    `const { captureStackTrace } = Error, held = {}, E = Error;
held.capture = Error.captureStackTrace;
var out = [typeof captureStackTrace, held.capture === captureStackTrace, E.captureStackTrace === captureStackTrace,
  TypeError.captureStackTrace === captureStackTrace, captureStackTrace.name, captureStackTrace.length,
  name(() => new captureStackTrace({})), Object.keys(Error)].join();`,
  ],
  [
    "a TypeError for a value that is no object, for a proxy and for a frozen object",
    `var out = [1, "s", null, undefined, new Proxy({}, {}), Object.freeze({})].map(
  (value) => name(() => Error.captureStackTrace(value))).concat(name(() => Error.captureStackTrace())).join();`,
  ],
  [
    "in a constructor, as programs write it",
    `class Failure extends Error {
  constructor(m) { super(m); this.name = "Failure"; if (Error.captureStackTrace) Error.captureStackTrace(this, Failure); }
}
const failure = new Failure("m");
var out = [header(failure), Object.keys(failure), Reflect.apply(Error.captureStackTrace, undefined, [failure])].join();`,
  ],
  [
    "taken off the constructor by a pattern under another name, as `stack` is",
    `const { captureStackTrace: capture, stackTraceLimit: limit } = Error, target = new Error("m");
capture(target); const { stack: text } = target;
var out = [text.split("\\n")[0], limit].join();`,
  ],
  [
    "the limit is an ordinary property that can be written, read and deleted",
    `const before = Error.stackTraceLimit; Error.stackTraceLimit = 0;
const seen = [before, Error.stackTraceLimit, TypeError.stackTraceLimit, "captureStackTrace" in Error];
delete Error.stackTraceLimit; seen.push(Error.stackTraceLimit);
Error.captureStackTrace = 5; seen.push(Error.captureStackTrace);
var out = seen.join();`,
  ],
])(
  "agrees with node: %s",
  async (_label, body) => agreesWithNode(HEADER + body, true, runnerOptions(), freshRealmOut),
  SLOW,
);

// Written out: the test runner's own formatter answers for an object that is no error.
it(
  "a call gives each kind of object its header line as a hidden own property",
  async () =>
    agreesWithNode(
      `${HEADER}const seen = [];
for (const target of [{}, [], function q() {}, new Error("x"), { name: "N", message: "m" }, { message: "only" }]) {
  seen.push(Error.captureStackTrace(target), header(target));
  const { enumerable, configurable } = Object.getOwnPropertyDescriptor(target, "stack");
  seen.push(enumerable, configurable);
}
var out = seen.join();`,
      true,
      runnerOptions(),
      () => ["Error", "Error", "q", "Error: x", "N: m", "Error: only"].map((line) => `,${line},false,true`).join(),
    ),
  SLOW,
);

it(
  "a name or a message that is no string is converted, one that is undefined is left out",
  async () =>
    agreesWithNode(
      `${HEADER}const seen = [];
for (const target of [{ message: 5 }, { name: null, message: true }, { name: { toString() { return "T"; } }, message: [1, 2] },
  { name: undefined, message: undefined }, { name: "", message: 7 }]) {
  Error.captureStackTrace(target); seen.push(header(target));
}
seen.push(name(() => Error.captureStackTrace({ get message() { throw new RangeError(); } })));
var out = seen.join("|");`,
      true,
      runnerOptions(),
      () => ["Error: 5", "null: true", "T: 1,2", "Error", "7", "RangeError"].join("|"),
    ),
  SLOW,
);
