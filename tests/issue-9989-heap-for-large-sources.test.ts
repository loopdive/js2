// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#9989) The js2 command compiles a large source with a heap that suits the machine, not with Node's 2 to 4 GB.
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, totalmem } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, it } from "vitest";
import { heapForSource } from "../src/cli-heap.js";

const GB = 2 ** 30;
const machine = { memory: 16 * GB, heapLimit: 2 * GB, nodeFlags: "" };

it("takes three quarters of the memory for a large source", () => {
  expect(heapForSource(1_000_000, machine)).toBe(12 * 1024);
});

it("leaves the heap for a small source, a small machine and a limit that somebody chose", () => {
  expect(heapForSource(100_000, machine)).toBeUndefined();
  expect(heapForSource(1_000_000, { ...machine, memory: 2 * GB })).toBeUndefined();
  for (const nodeFlags of [
    "--max-old-space-size=3000",
    "--use-openssl-ca --max_old_space_size=3000",
    "--max-heap-size=9",
  ])
    expect(heapForSource(1_000_000, { ...machine, nodeFlags })).toBeUndefined();
});

/** What a program answers that asks for the heap of a source of 300,000 characters and then runs `end`. */
function afterRestart(end: string, nodeOptions = "") {
  const folder = mkdtempSync(join(tmpdir(), "js2-9989-"));
  const program = join(folder, "program.mts");
  const heap = pathToFileURL(resolve("src/cli-heap.ts")).href;
  writeFileSync(
    program,
    `import { getHeapStatistics } from "node:v8";
     import { ensureHeapFor } from ${JSON.stringify(heap)};
     await ensureHeapFor("x".repeat(300_000));
     ${end}`,
  );
  const env = { ...process.env, NODE_OPTIONS: nodeOptions };
  const { status, stdout } = spawnSync(process.execPath, ["--import", "tsx", program, "-o", "a b"], {
    encoding: "utf8",
    env,
  });
  rmSync(folder, { recursive: true });
  return { status, stdout: stdout.trim() };
}

it("starts again with the same arguments and more heap, and ends with the same status", () => {
  const { status, stdout } = afterRestart(`
    console.log(JSON.stringify([process.argv.slice(2), getHeapStatistics().heap_size_limit, process.execArgv.length]));
    process.exit(3);`);
  const [args, limit, flags] = JSON.parse(stdout);
  expect(status).toBe(3);
  expect(args).toEqual(["-o", "a b"]);
  // `--import`, `tsx` and, where Node's own limit is the lower one, the heap.
  if (flags === 3) expect(limit).toBeGreaterThan(totalmem() / 4);
  else expect(flags).toBe(2);
});

it("does not start again under a chosen limit", () => {
  const { stdout } = afterRestart("console.log(process.execArgv.length)", "--max-old-space-size=700");
  expect(stdout).toBe("2");
});

it.skipIf(process.platform === "win32")("answers as a shell does where a signal ends the new process", () => {
  expect(afterRestart(`process.kill(process.pid, "SIGTERM"); setInterval(() => {}, 1000);`).status).toBe(143);
});
