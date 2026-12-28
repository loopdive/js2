// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10212) The threads of the command line, with a stand-in for the compiler. What a thread answers: issue-10129. */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";
import { openPartThreads } from "../src/cli-part-threads.js";
import type { PartJob } from "../src/ir-option/part-compile.js";

const directory = mkdtempSync(join(tmpdir(), "js2-part-threads-"));
afterAll(() => rmSync(directory, { recursive: true }));

writeFileSync(join(directory, "package.json"), `{ "type": "module" }`);
writeFileSync(
  join(directory, "part-worker.js"),
  `import { parentPort, workerData } from "node:worker_threads";
const { job, caches } = workerData;
const text = job.part.files["a.js"];
if (text === "throws") throw new Error("a thread that fails");
if (text !== "stays") setTimeout(() => parentPort.postMessage({ success: true, errors: [], programPart: [text, caches.libraries] }), 20);
// It does not end by itself.
setInterval(() => {}, 1000);
`,
);
const caches = { libraries: "the cache", functions: undefined };
const part = (text: string) => ({ files: { "a.js": text }, entry: "a.js" });
const job = (text: string) => ({ part: part(text) }) as unknown as PartJob;
const open = () => openPartThreads(caches, directory)!(part(""));

it.runIf(availableParallelism() > 1)("answers each job from a thread, and nothing where the thread fails", async () => {
  const threads = open();
  const texts = ["one", "throws", "two", "three", "four", "five"];
  const answers = texts.map((text) => threads.compile(job(text)));
  await threads.begun();
  const given = (await Promise.all(answers)).map((answer) => answer?.programPart);
  expect(given).toEqual(texts.map((text) => (text === "throws" ? undefined : [text, "the cache"])));
});

it.runIf(availableParallelism() > 1)("stops the threads that are still at work", async () => {
  const threads = open();
  const answer = threads.compile(job("stays"));
  threads.stop();
  expect(await answer).toBeUndefined();
});

it.runIf(availableParallelism() > 1)(
  "gives back what the memory does not hold and what cannot go to a thread",
  async () => {
    const threads = open();
    const large = threads.compile({ part: part("x".repeat(2 ** 27)) } as unknown as PartJob);
    const code = threads.compile({ ...job("one"), options: { joinSources: () => {} } } as unknown as PartJob);
    const small = threads.compile(job("two"));
    await threads.begun();
    expect(await Promise.all([large, code])).toEqual([undefined, undefined]);
    expect((await small)!.programPart).toEqual(["two", "the cache"]);
  },
);

it("has no threads where the compiler is not a file of its own", () => {
  expect(openPartThreads(caches)).toBeUndefined();
});
