// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10212) The threads of the command line, with a stand-in for the compiler. What a thread answers: issue-10129. */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, expect, it } from "vitest";
import { openPartThreads } from "../src/cli-part-threads.js";
import type { PartJob } from "../src/ir-option/part-compile.js";

const directory = mkdtempSync(join(tmpdir(), "js2-part-threads-"));
afterAll(() => rmSync(directory, { recursive: true }));

const worker = join(directory, "worker.mjs");
writeFileSync(
  worker,
  `import { parentPort, workerData } from "node:worker_threads";
const { job, cacheDirectory } = workerData;
const text = job.part.files["a.js"];
if (text === "throws") throw new Error("a thread that fails");
if (text === "stays") setInterval(() => {}, 1000);
else setTimeout(() => parentPort.postMessage({ success: true, errors: [], programPart: [text, cacheDirectory] }), 20);
`,
);
const open = openPartThreads("the cache", pathToFileURL(worker));
const job = (text: string) => ({ part: { files: { "a.js": text }, entry: "a.js" } }) as unknown as PartJob;

it.runIf(availableParallelism() > 1)("answers each job from a thread, and nothing where the thread fails", async () => {
  const threads = open!();
  const texts = ["one", "throws", "two", "three", "four", "five"];
  const answers = texts.map((text) => threads.compile(job(text)));
  await threads.begun();
  const given = (await Promise.all(answers)).map((answer) => answer?.programPart);
  expect(given).toEqual(texts.map((text) => (text === "throws" ? undefined : [text, "the cache"])));
});

it.runIf(availableParallelism() > 1)("stops the threads that are still at work", async () => {
  const threads = open!();
  const answer = threads.compile(job("stays"));
  threads.stop();
  expect(await answer).toBeUndefined();
});

it("has no threads where the compiler is not a file of its own", () => {
  expect(openPartThreads("the cache")).toBeUndefined();
});
