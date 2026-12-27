// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #10123: `Worker` of `node:worker_threads`. The programs print what they print in Node.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { threadedSource } from "../src/compiler/worker-programs.js";
import { compile, type CompileOptions } from "../src/index.js";
import { nativeProgram } from "./native-helpers.js";

const SLOW = 600_000;
const MESSAGES = readFileSync(new URL("./fixtures/worker-messages.cjs", import.meta.url), "utf8");
const FAILING = `
  const { Worker } = require("node:worker_threads");
  const bad = new Worker("throw new RangeError('oh \\u{1f600}')", { eval: true });
  bad.on("error", (error) => console.log("error", error.name, error.message));
  bad.on("exit", (code) => {
    console.log("exit", code);
    const long = new Worker("while (true);", { eval: true });
    long.on("exit", (code) => console.log("long exit", code));
    setTimeout(() => long.terminate(), 20);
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

async function command(source: string, options: CompileOptions): Promise<Uint8Array> {
  const result = await compile(source, { fileName: "program.cjs", allowJs: true, environment: "wasi", ...options });
  expect(result.errors.filter(({ severity }) => severity === "error")).toEqual([]);
  return result.binary;
}

it(
  "copies every kind of message, and starts workers in workers, on linear memory",
  async () => {
    const binary = await command(MESSAGES, { target: "linear", prefer: "quick-build" });
    expect(printed(binary)).toBe(printed(MESSAGES));
  },
  SLOW,
);

it(
  "tells of the error and the end of a worker, on WasmGC and native",
  async () => {
    const expected = printed(FAILING);
    expect(printed(await command(FAILING, { target: "standalone", prefer: "quick-build" }))).toBe(expected);
    const program = nativeProgram(await command(FAILING, { target: "linear" }));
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

it("leaves a program alone that starts no others", () => {
  expect(threadedSource({ "a.js": "new Worker('1', { eval: true });" })).toBeUndefined();
});
