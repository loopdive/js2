// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9533 — Node's `timers`, `timers/promises`, `os` and `async_hooks` in a WASI command.

import { expect, it } from "vitest";
import { shippedFiles } from "../src/node-library/library-text.js";
import { SHIPPED_LIBRARY } from "../src/node-library/shipped-library.js";
import { runOnWasiAndNode } from "./helpers/wasi-and-node.js";

it("#9533 has what listens to a signal only where the program has one", () => {
  const held = (mentioned: string) =>
    shippedFiles(
      SHIPPED_LIBRARY,
      new Map([["timers/promises", new Set(["setTimeout"])]]),
      (name) => name === mentioned,
    ).files.map(({ id }) => id);
  expect(held("signal")).toContain("internal/event_target");
  expect(held("")).not.toContain("internal/event_target");
});

const PROGRAM = `import { AsyncLocalStorage, AsyncResource, executionAsyncId } from "node:async_hooks";
import { readFile } from "node:fs";
import { clearImmediate, clearInterval, clearTimeout, setImmediate, setInterval, setTimeout } from "node:timers";
import { scheduler, setImmediate as soon, setInterval as every, setTimeout as sleep } from "node:timers/promises";
import * as os from "node:os";
const log = (...parts) => console.log(parts.join(" "));
const wrong = () => log("must not run");
clearTimeout(setTimeout(wrong, 1));
clearTimeout(+setTimeout(wrong, 1));
clearImmediate(setImmediate(wrong));
const forgotten = setTimeout(wrong, 1e6);
forgotten.unref();
log(forgotten.hasRef(), forgotten.ref().hasRef(), forgotten.unref().hasRef());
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
`;

it(
  "#9533 timers, `os` and `AsyncLocalStorage` do in a command what they do in Node",
  { timeout: 1_200_000 },
  async () => {
    const { wasi, node } = await runOnWasiAndNode(PROGRAM);
    expect(wasi.lines).toEqual(node.lines);
  },
);
