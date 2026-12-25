// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9394) The npm page's suites run what any embedder can run. Their own tests are outside the merge queue: when a
 * program began to import timers and a page, the lane refused every module, and each package scored 0 unnoticed.
 */
import { expect, it } from "vitest";

import { compile } from "../src/index.js";
import {
  instantiateStandaloneResult,
  runStandaloneUpstreamTests,
  STANDALONE_COMPILE_OVERRIDES,
  standaloneHarnessExports,
  // @ts-expect-error: the lane has no declaration file
} from "./dogfood/upstream-standalone-lane.mjs";

const SUITE = `
const started = performance.now();
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const tests = [
  { name: "clock", run: () => Date.now() > 1.7e12 },
  { name: "timer", run: () => wait(20).then(() => performance.now() - started >= 19) },
  { name: "two timers", run: () => wait(5).then(() => wait(5)).then(() => true) },
  { name: "no document", run: () => typeof document === "undefined" || document === undefined },
  { name: "never settles", run: () => new Promise<boolean>(() => {}) },
];
async function run(index: number): Promise<number> { return (await tests[index]!.run()) ? 1 : 0; }
${standaloneHarnessExports({ count: "tests.length", run: "run(index)", name: "tests[index]!.name", error: '""' })}`;

it("gives a suite the clocks, timers and a page without a document", async () => {
  const result = await compile(SUITE, { fileName: "suite.ts", platform: "web", ...STANDALONE_COMPILE_OVERRIDES });
  expect(result.errors.filter(({ severity }) => severity === "error")).toEqual([]);
  const { names, statuses } = runStandaloneUpstreamTests(await instantiateStandaloneResult(result));
  expect(names.filter((_: string, index: number) => !statuses[index])).toEqual(["never settles"]);
}, 120_000);
