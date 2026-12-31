// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9533 — Node's `timers`, `os`, `async_hooks`, `perf_hooks` and `readline` in a WASI command.

import * as os from "node:os";
import { describe, expect, it } from "vitest";
import { shippedFiles } from "../src/node-library/library-text.js";
import { SHIPPED_LIBRARY } from "../src/node-library/shipped-library.js";
import { runOnWasiAndNode } from "./helpers/wasi-and-node.js";

describe("#9533 what a program holds", () => {
  const held = (id: string, member: string, mentioned = "") =>
    shippedFiles(SHIPPED_LIBRARY, new Map([[id, new Set([member])]]), (name) => name === mentioned).files.map(
      (file) => file.id,
    );

  it("has what listens to a signal only where it has a signal", () => {
    expect(held("timers/promises", "setTimeout", "signal")).toContain("internal/event_target");
    expect(held("timers/promises", "setTimeout")).not.toContain("internal/event_target");
  });

  it("reads lines without the file system, unless their history is in a file", () => {
    expect(held("readline", "createInterface")).not.toContain("fs");
    expect(held("readline", "createInterface", "onHistoryFileLoaded")).toContain("fs");
  });

  it("has the module behind the getter of `AsyncLocalStorage`", () => {
    expect(held("async_hooks", "AsyncLocalStorage", "AsyncLocalStorage")).toContain(
      "internal/async_local_storage/async_context_frame",
    );
    expect(held("async_hooks", "createHook")).not.toContain("internal/async_local_storage/async_context_frame");
  });

  it("has the promises of `node:timers` only where they are read", () => {
    expect(held("timers", "promises", "promises")).toContain("timers/promises");
    expect(held("timers", "setTimeout", "promisify")).toContain("timers/promises");
    expect(held("timers", "setTimeout")).not.toContain("timers/promises");
  });
});

const PROGRAM = `import { AsyncLocalStorage, AsyncResource, executionAsyncId } from "node:async_hooks";
import { readFile } from "node:fs";
import { clearImmediate, clearInterval, clearTimeout, promises, setImmediate, setInterval, setTimeout } from "node:timers";
import { scheduler, setImmediate as soon, setInterval as every, setTimeout as sleep } from "node:timers/promises";
import * as os from "node:os";
import { performance, PerformanceObserver, eventLoopUtilization, constants, timerify } from "node:perf_hooks";
import { createInterface } from "node:readline/promises";
import * as readline from "node:readline";
import { Readable, Writable } from "node:stream";
import { promisify } from "node:util";
const log = (...parts) => console.log(parts.join(" "));
const wrong = () => log("must not run");
clearTimeout(setTimeout(wrong, 1));
clearTimeout(+setTimeout(wrong, 1));
clearImmediate(setImmediate(wrong));
const forgotten = setTimeout(wrong, 1e6);
forgotten.unref();
log(forgotten.hasRef(), forgotten.ref().hasRef(), forgotten.unref().hasRef());
setTimeout(log, 1, "not waited for").unref();
await new Promise((resolve) => globalThis.setTimeout(resolve, 30));
await new Promise((resolve) => setTimeout((a, b) => { log("timeout", a, b); resolve(); }, 5, 1, 2));
await new Promise((resolve) => setImmediate((a) => { log("immediate", a); resolve(); }, 3));
let count = 0;
await new Promise((resolve) => {
  const interval = setInterval(() => { log("interval", ++count); if (count === 3) { clearInterval(interval); resolve(); } }, 1);
});
log(await sleep(1, "slept"), await soon("soon"), await scheduler.wait(1));
for await (const value of every(1, "tick")) { log(value); if (++count === 5) break; }
const controller = new AbortController();
const aborted = sleep(1e6, null, { signal: controller.signal }).catch((error) => log(error.name, error.code));
controller.abort();
await aborted;
try { setTimeout("x", 1); } catch (error) { log(error.code, error.message); }
log(os.EOL === "\\n", os.type(), os.platform(), os.endianness(), os.devNull, os.tmpdir());
log(os.constants.signals.SIGINT, os.constants.errno.ENOENT);

const user = new AsyncLocalStorage({ name: "user", defaultValue: "nobody" }), trace = new AsyncLocalStorage();
const seen = (name) => log(name, user.getStore(), String(trace.getStore()));
async function* steps(name) { yield name + " 1"; await sleep(1); seen("inside " + name); yield name + " 2"; }
async function handle(name, ms) {
  await new Promise((resolve) => globalThis.setTimeout(resolve, ms));
  seen(name);
  await trace.run(name + "!", async () => {
    await null;
    seen(name);
    queueMicrotask(() => seen("microtask " + name));
    await new Promise((resolve) => readFile("none", (error) => { seen(error.code + " " + name); resolve(); }));
    await new Promise((resolve) => setImmediate(() => { seen("immediate " + name); resolve(); }));
  });
  for await (const step of steps(name)) seen(step);
  try { await Promise.all([sleep(1), Promise.reject(new Error("no"))]); } catch { seen("caught " + name); }
  user.exit(() => seen("exit " + name));
  return name;
}
log(await Promise.all([user.run("ann", handle, "a", 5), user.run("bob", handle, "b", 200)]));
user.run("eve", () => AsyncLocalStorage.snapshot())(() => seen("snapshot"));
user.run("fay", () => AsyncResource.bind(() => seen("bound")))();
await new Promise((resolve) => user.run("ida", () => process.nextTick(() => { seen("tick"); resolve(); })));
user.enterWith("gil");
await null;
seen("entered");
log(user.name, typeof executionAsyncId());

log(performance.timeOrigin > 1e12, performance.now() >= 0, constants.NODE_PERFORMANCE_GC_MAJOR);
const observer = new PerformanceObserver((list) => log("observed", list.getEntries().map(({ name, entryType }) => name + ":" + entryType)));
observer.observe({ entryTypes: ["mark", "measure"] });
performance.mark("a", { startTime: 5 });
performance.mark("b", { startTime: 9 });
log(performance.measure("m", "a", "b").duration, performance.getEntriesByType("mark").length);
try { performance.measure("z", "nope"); } catch (error) { log(error.name, error.code, error.message); }
log(eventLoopUtilization().idle >= 0, timerify((x) => x + 1)(2));
log(await promisify(setTimeout)(1, "promisified"), await promises.setTimeout(1, "promises"));
observer.disconnect();
let written = "";
const output = new Writable({ write(chunk, _, done) { written += chunk; done(); } });
for await (const line of readline.createInterface({ input: Readable.from(["a\\nb", "c\\r\\n", "d"]) })) log("line", line);
const asked = createInterface({ input: Readable.from(["Ada\\n"]), output });
log(await asked.question("Name? "), written);
asked.close();
const events = readline.createInterface({ input: Readable.from(["x\\ny\\n"]) });
events.on("line", (line) => log("event", line));
await new Promise((resolve) => events.on("close", resolve));
`;

it("#9533 the five modules do in a command what they do in Node", { timeout: 1_200_000 }, async () => {
  const { wasi, node } = await runOnWasiAndNode(PROGRAM);
  // The WASI command sees js2's Linux environment even when the reference runs on another host.
  const host = [os.EOL === "\n", os.type(), os.platform(), os.endianness(), os.devNull, os.tmpdir()].join(" ");
  expect(node.lines).toContain(host);
  expect(wasi.lines).toEqual(node.lines.map((line) => (line === host ? "true Linux linux LE /dev/null /tmp" : line)));
});
