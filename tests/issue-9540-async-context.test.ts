// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9540 — `__js2wasm_async_context`, the value that a job of a promise finds as it was when its `then` or `await` ran.
// Node has no such global: there the same program keeps the value in an `AsyncLocalStorage`.
import { execFileSync } from "node:child_process";
import { afterEach, expect, it } from "vitest";
import { agreesWithNode, printedWithoutAborts, runnerOptions, yieldToRpc } from "./helpers/prepared-node-agreement.js";

afterEach(yieldToRpc);

const SLOW = 300_000;

/** `run(value, fn)` calls `fn` in the context `value`, `enter(value)` sets it, and `log(name)` prints it after the name. */
const LOG = `
function log(name) { console.log(name + " " + current()); }
`;
const OURS = `
function current() { var value = __js2wasm_async_context(undefined); __js2wasm_async_context(value); return value; }
function run(value, fn) {
  var before = __js2wasm_async_context(value);
  try { return fn(); } finally { __js2wasm_async_context(before); }
}
function enter(value) { __js2wasm_async_context(value); }
`;
const NODES = `
var storage = new (require("node:async_hooks").AsyncLocalStorage)();
var current = () => storage.getStore(), run = (value, fn) => storage.run(value, fn), enter = (v) => storage.enterWith(v);
`;

async function printsAsNode(body: string): Promise<void> {
  const lines = execFileSync(process.execPath, ["-e", NODES + LOG + body], { encoding: "utf8" })
    .trimEnd()
    .split("\n");
  expect(lines.length).toBeGreaterThan(1);
  expect(await printedWithoutAborts(OURS + LOG + body, runnerOptions())).toEqual(lines);
}

it(
  "reaches the reactions of `then`, whatever settles the promise and wherever",
  async () =>
    printsAsNode(`
var settle, fail;
var waited = new Promise(function (resolve) { settle = resolve; });
var failed = new Promise(function (_, reject) { fail = reject; });
run("a", function () {
  log("sync");
  waited.then(function () { log("then"); }).then(function () { log("chained"); });
  failed.catch(function () { log("catch"); }).finally(function () { log("finally"); });
  Promise.resolve().then(function () { throw 1; }).then(null, function () { log("thrown"); });
});
run("b", function () { waited.then(function () { log("other"); }); settle(); fail(); });
waited.then(function () { log("none"); });
log("end");`),
  SLOW,
);

it(
  "is there again after an `await`, and in the `then` of a thenable",
  async () =>
    printsAsNode(`
var thenable = { then: function (resolve) { log("thenable"); resolve(); } };
async function work(name) {
  log(name);
  await null; log(name);
  try { await Promise.reject(); } catch (e) { log(name); }
  await thenable; log(name);
  for await (var x of (async function* () { yield 1; log(name + " generator"); })()) log(name + " step");
}
run("a", function () { work("one"); });
run("b", function () { work("two"); });
log("end");`),
  SLOW,
);

it(
  "is put back after a job that sets another or throws, and is undefined without promises",
  async () => {
    await printsAsNode(`
Promise.resolve().then(function () { enter("left"); log("sets"); });
Promise.resolve().then(function () { log("next"); });`);
    // A capability whose function throws ends the run of the jobs, but not what comes after it.
    const lines = await printedWithoutAborts(
      `${OURS}${LOG}
function Bad(executor) { executor(function () { throw 1; }, function () { throw 1; }); }
var promise = Promise.resolve();
promise.constructor = { [Symbol.species]: Bad };
run("job", function () { promise.then(function () { log("job"); }); });
try { __js2wasm_run_jobs(); } catch (e) { log("caught"); }`,
      runnerOptions(),
    );
    expect(lines).toEqual(["job job", "caught undefined"]);
    await agreesWithNode("var out = String(__js2wasm_async_context(1));", true, runnerOptions(), () => "undefined");
  },
  SLOW,
);
