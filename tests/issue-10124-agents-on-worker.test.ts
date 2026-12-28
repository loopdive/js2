// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #10124: tests of test262 that start agents, unchanged, with every agent on a thread of its own.
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { compileWithAgentsApart } from "./helpers/child-compile.js";
import { printed, printedNatively } from "./helpers/commands-with-threads.js";
import { agentsOnWorker } from "./test262-agents-on-worker.mjs";

const read = (file: string) => readFileSync(new URL(`../test262/${file}`, import.meta.url), "utf8");
const harness = ["assert.js", "sta.js", "doneprintHandle.js", "atomicsHelper.js"].map((file) =>
  read(`harness/${file}`),
);

it.concurrent.each([
  // Two agents that sleep and are woken in turn.
  ["notify/notify-in-order-one-time.js", ""],
  // An agent that waits for nothing else than a promise of `Atomics.waitAsync`.
  ["waitAsync/nan-for-timeout-agent.js", "Test262:AsyncTestComplete\n"],
])(
  "passes %s on WasmGC, linear memory and native",
  async (file, output) => {
    const test = read(`test/built-ins/Atomics/${file}`);
    const source = [agentsOnWorker, "function print(text) { console.log(text); }", ...harness, test].join("\n");
    const { binary, linear } = await compileWithAgentsApart(source);
    expect([printed(binary), printed(linear), printedNatively(linear)]).toEqual(Array(3).fill(output));
  },
  600_000,
);
