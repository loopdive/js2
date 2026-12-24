// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9105) `Error.prepareStackTrace`, V8's hook that forms an error's `stack`, against Node in a fresh realm. The realm
// records no frames, so the programs do not look into the list.
import { afterEach, expect, it, vi } from "vitest";
import { abortsAtRunTime, agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

it.each([
  ["no hook is set at first", `var out = [typeof Error.prepareStackTrace, "prepareStackTrace" in Error].join();`],
  [
    "react-dom sets it for one read and puts the old value back",
    `const before = Error.prepareStackTrace;
Error.prepareStackTrace = (error, frames) => error.name + "|" + error.message + "|" + Array.isArray(frames);
const error = new TypeError("m"), text = error.stack;
Error.prepareStackTrace = before;
var out = [text, error.stack === text, new Error("n").stack.split("\\n")[0]].join();`,
  ],
  [
    "it is called once for each error, at the first read, on Error",
    `let calls = 0;
const early = new Error("a");
Error.prepareStackTrace = function (error, frames) { calls++; return { self: this === Error, text: String(error) }; };
const late = new Error("b"), seen = [calls];
seen.push(early.stack.text, calls, late.stack.self, late.stack === late.stack, calls, Object.keys(late).length);
var out = seen.join();`,
  ],
  [
    "a subclass's property is no hook, nor is a value that is no function",
    `class Failure extends Error {}
Failure.prepareStackTrace = () => "x";
const seen = [new Failure("m").stack.split("\\n")[0]];
Error.prepareStackTrace = 7;
seen.push(new Error("n").stack.split("\\n")[0]);
var out = seen.join();`,
  ],
  [
    "what it throws reaches the read",
    `Error.prepareStackTrace = () => { throw new RangeError("no"); };
let seen;
try { seen = new Error("m").stack; } catch (error) { seen = error.name; }
var out = seen;`,
  ],
  [
    "the hook reads the text it replaces",
    `Error.prepareStackTrace = (error) => "(" + error.stack.split("\\n")[0] + ")";
const target = {};
Error.captureStackTrace(target);
var out = [new Error("m").stack, target.stack].join();`,
  ],
  [
    "a frozen error, and any object through captureStackTrace",
    `Error.prepareStackTrace = (error) => "for " + (error.message || error.kind);
const target = { kind: "o" };
Error.captureStackTrace(target);
var out = [Object.freeze(new Error("m")).stack, target.stack, Object.keys(target)].join();`,
  ],
])("#9105 %s", async (_what, program) => {
  await agreesWithNode(program, true, runnerOptions(), freshRealmOut);
});

it.each([
  ["counted", `Error.prepareStackTrace = (_, frames) => frames.length;`, "0"],
  [
    "walked",
    `Error.prepareStackTrace = (_, frames) => { let n = 0; for (const f of frames) n++; return n + frames.map(String).join() + "."; };`,
    "0.",
  ],
])("#9105 the list of frames is empty, %s", async (_what, hook, answer) => {
  await agreesWithNode(`${hook} var out = String(new Error("m").stack);`, true, runnerOptions(), () => answer);
});

it.each([
  ["at run time", `["prepare", "StackTrace"].join("")`],
  ["from two texts", `"prepare" + "StackTrace"`],
])("#9105 a hook whose name is put together %s ends a program that does not spell it", async (_what, key) => {
  await abortsAtRunTime(
    `Error[${key}] = () => "x"; var out = new Error("m").stack;`,
    runnerOptions(),
    undefined,
    freshRealmOut,
  );
});
