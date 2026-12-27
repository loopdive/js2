// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #10123: `Worker` of `node:worker_threads`. The programs print what they print in Node.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { threadedProgram, threadedSource } from "../src/compiler/worker-programs.js";
import type { CompileOptions } from "../src/index.js";
import { compileApart } from "./helpers/child-compile.js";
import { unoptimizedNativeProgram } from "./native-helpers.js";

const SLOW = 600_000;
const MESSAGES = readFileSync(new URL("./fixtures/worker-messages.cjs", import.meta.url), "utf8");
/** The `Worker` of the first text is given as a function, which reads the module itself. */
const FAILING = `
  function answer() {
    const { parentPort, workerData } = require("node:worker_threads");
    parentPort.postMessage(workerData + 1);
  }
  const { Worker } = require("node:worker_threads");
  const bad = new Worker("throw new RangeError('oh \\u{1f600}')", { eval: true });
  bad.on("error", (error) => console.log("error", error.name, error.message));
  bad.on("exit", (code) => {
    console.log("exit", code);
    const long = new Worker("require('node:worker_threads').parentPort.postMessage('up'); while (true);", {
      eval: true,
    });
    long.on("exit", (code) => {
      console.log("long exit", code);
      // The memory of a record that is free again is nobody else's.
      const flags = new Int32Array(new SharedArrayBuffer(24));
      const quick = new Worker("(" + answer + ")()", { eval: true, workerData: 41 });
      quick.on("message", (value) => console.log(value));
      quick.on("exit", () => setTimeout(() => console.log("flags", [...flags].join()), 150));
    });
    long.on("message", () => long.terminate());
  });`;

/** What `program` prints: the text of a script for Node, or a WASI command. */
function printed(program: string | Uint8Array): string {
  const folder = mkdtempSync(join(tmpdir(), "js2-worker-test-"));
  try {
    const file = join(folder, typeof program === "string" ? "program.cjs" : "program.wasm");
    writeFileSync(file, program);
    // In a process of its own: a command writes to the output itself.
    const run = `import { runCommand } from ${JSON.stringify(new URL("../src/threads.ts", import.meta.url).href)};
      import { readFileSync } from "node:fs";
      process.exitCode = runCommand(readFileSync(${JSON.stringify(file)}));`;
    const args = typeof program === "string" ? [file] : ["--import", "tsx", "--input-type=module", "--eval", run];
    const { stdout, stderr, status } = spawnSync(process.execPath, args, { encoding: "utf8", timeout: 60_000 });
    if (status !== 0) throw new Error(`exit code ${status}: ${stderr}`);
    return stdout;
  } finally {
    rmSync(folder, { recursive: true });
  }
}

async function commands(source: string, options: CompileOptions) {
  const own = {
    fileName: "program.cjs",
    allowJs: true,
    environment: "wasi",
    prefer: "quick-build",
    ...options,
  } as const;
  const result = await compileApart(source, own);
  expect(result.errors.filter(({ severity }) => severity === "error")).toEqual([]);
  return result;
}

it(
  "copies every kind of message, and starts workers in workers, on linear memory",
  async () => {
    const { binary } = await commands(MESSAGES, { target: "linear" });
    expect(printed(binary)).toBe(printed(MESSAGES));
  },
  SLOW,
);

it(
  "tells of the error and the end of a worker, on WasmGC and native",
  async () => {
    const expected = printed(FAILING);
    const { binary, linear } = await commands(FAILING, { target: "standalone", besideLinear: true });
    expect(printed(binary)).toBe(expected);
    const program = unoptimizedNativeProgram(linear!.binary);
    try {
      const { stdout, stderr, status } = program.run();
      expect([String(stdout), stderr, status]).toEqual([expected, "", 0]);
    } finally {
      program.remove();
    }
  },
  SLOW,
);

it("warns of a worker whose program it does not know", async () => {
  const { texts, unknown } = threadedSource({
    "a.js": `import * as threads from "node:worker_threads";
import { Worker as Thread } from "worker_threads";
const text = (n) => "work(" + n + ")";
for (let n = 0; n < 2; n++) new Thread(text(n), { eval: true });
if (globalThis.never) new threads.Worker("late()", { eval: true });
new threads.Worker("./file.js");`,
  })!;
  expect([texts, unknown]).toEqual([["work(0)", "work(1)", "late()"], [{ file: "a.js", line: 6, column: 1 }]]);
});

it("reads a TypeScript import with types, and a function that names the module", () => {
  const { files, texts } = threadedSource({
    "a.ts": `import { Worker, type WorkerOptions } from "node:worker_threads";
function work() { require("node:worker_threads").parentPort!.postMessage(1); }
new Worker("(" + work + ")()", { eval: true });
new Job("no program", { eval: true });`,
  })!;
  expect(files["a.ts"]).toMatch(/^const \{ Worker \} = \w+;\n/);
  expect(texts).toHaveLength(1);
  expect(threadedSource({ "b.js": texts[0]! })).toBeDefined();
});

it("builds each program, but for one that starts itself or does not compile", async () => {
  const own = `const { Worker } = require("worker_threads"); new Worker(source, { eval: true }); new Worker("bad", { eval: true });`;
  const source = `const source = ${JSON.stringify(own)}; ${own}`;
  const built: string[] = [];
  const program = await threadedProgram({ "a.js": source }, [own], async (text) => {
    built.push(text);
    return { failure: "no program" };
  });
  expect([built, program!.programs]).toEqual([["bad"], []]);
});

it.each([
  "new Worker('1', { eval: true });",
  "// no use of worker_threads",
  "function f(require) { return require('worker_threads'); }",
])("leaves a program alone that starts no others: %s", (text) => {
  expect(threadedSource({ "a.js": text })).toBeUndefined();
});
