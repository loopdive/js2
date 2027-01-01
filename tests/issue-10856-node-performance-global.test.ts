// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10856: the global `performance` with marks and measures, and its classes, as in Node. */
import { describe, expect, it } from "vitest";
import { joinNodeModules } from "../src/node-library/module-files.js";
import { LIBRARY_FILE } from "../src/shared/contracts/node-library-files.js";
import { runOnWasiAndNode } from "./helpers/wasi-and-node.js";

const PROGRAM = `
import { performance as imported } from "node:perf_hooks";
const say = (...parts) => console.log(parts.map(String).join(" "));
say(imported === performance, globalThis.performance === performance, performance instanceof Performance);
const before = performance.now();
say(before >= 0, performance.now() >= before, performance.timeOrigin > 1.7e12);
const seen = new PerformanceObserver((list, self) => {
  for (const entry of list.getEntries())
    say(entry.name, entry.entryType, entry instanceof PerformanceEntry, entry instanceof PerformanceMark, entry.duration >= 0);
  self.disconnect();
});
seen.observe({ entryTypes: ["mark", "measure"] });
const start = performance.mark("start", { detail: { a: 1 }, startTime: 5 });
performance.mark("end", { startTime: 12 });
const span = performance.measure("span", "start", "end");
say(start.detail.a, span.duration, span instanceof PerformanceMeasure);
say(performance.getEntriesByType("mark").map(({ name }) => name).join(), performance.getEntriesByName("span").length);
performance.clearMarks("start"), performance.clearMeasures();
say(performance.getEntries().map(({ name }) => name).join());
try { performance.measure("no", "none"); } catch (error) { say(error.name); }
say(Object.prototype.toString.call(performance), PerformanceObserver.supportedEntryTypes.includes("mark"));
`;

it("answers as Node does", { timeout: 600_000 }, async () => {
  const { wasi, node } = await runOnWasiAndNode(PROGRAM);
  expect(wasi.lines).toEqual(node.lines);
  expect(wasi.errors).toBe("");
});

describe("the choice of the clock", () => {
  const isNodes = (text: string): boolean =>
    LIBRARY_FILE in joinNodeModules({ files: { "a.js": text } }, { provided: () => undefined }).files;

  it.each([
    'performance.mark("a");',
    'globalThis.performance.measure("a");',
    "const { mark } = performance;",
    'const perf = globalThis.performance; perf.mark("a");',
    "new PerformanceObserver(() => {});",
  ])("is Node's for %s", (text) => expect(isNodes(text)).toBe(true));

  it.each([
    "performance.now();",
    'const clock = typeof performance === "object" ? performance : Date; clock.now();',
    "const performance = { mark() {} }; performance.mark();",
    "typeof PerformanceObserver;",
  ])("is js2's own for %s", (text) => expect(isNodes(text)).toBe(false));
});
