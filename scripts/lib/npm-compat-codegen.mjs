// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10484) The Prepared compile of a bounded npm-compat lane, in a process of its own.
 *
 * The compile of TypeScript takes 13 GB, and its process still has 12 GB of them when the module is ready. wasm-opt,
 * clang and the timed operation came on top, on a runner of 16 GB. All of it is free once this process has ended.
 */
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { freemem, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { deserialize, serialize } from "node:v8";

import { childLaneFailureDiagnostic } from "./npm-compat-perf.mjs";

const execute = promisify(execFile);
/** Below this, Linux swaps instead of working, and a CI runner no longer answers and is lost with its whole job. */
const MIN_FREE_BYTES = 512 * 1024 * 1024;
const MEMORY_CHECK_MS = 1_000;
/** macOS counts as used what it can take back at any time, so its number says nothing. */
const freeBytes = () => (process.platform === "linux" ? freemem() : Number.POSITIVE_INFINITY);
const WORKER = fileURLToPath(new URL("./npm-compat-codegen-worker.mjs", import.meta.url));

/**
 * What `compilePreparedBenchmark(program, options)` answers, or a refusal that says how its process ended. The process
 * gets `nodeArgs`, by default those of this one. It ends after `timeoutMs`, or when the machine has less than
 * `minFreeBytes` of memory left.
 */
export async function compileInOwnProcess(program, options, limits) {
  const { lane, timeoutMs, nodeArgs = process.execArgv, minFreeBytes = MIN_FREE_BYTES } = limits;
  const dir = mkdtempSync(join(tmpdir(), "js2-npm-codegen-"));
  const [input, output] = [join(dir, "program"), join(dir, "build")];
  let outOfMemory = false;
  let watch;
  try {
    writeFileSync(input, serialize({ program, options }));
    // Not `execFileSync`: V8 gives its unused gigabyte back only while this process is idle.
    const running = execute(process.execPath, [...nodeArgs, WORKER, input, output], {
      maxBuffer: 64 * 1024 * 1024,
      timeout: Math.max(1, Math.floor(timeoutMs)),
      killSignal: "SIGKILL",
    });
    watch = setInterval(() => {
      if (freeBytes() < minFreeBytes) outOfMemory = running.child.kill("SIGKILL");
    }, MEMORY_CHECK_MS);
    await running;
    return deserialize(readFileSync(output));
  } catch (error) {
    const reason = outOfMemory
      ? `${lane} codegen was ended because it left the machine less than ${minFreeBytes / 1024 ** 2} MB of memory`
      : failure(lane, timeoutMs, error);
    return { ok: false, stage: "threw", error: reason };
  } finally {
    clearInterval(watch);
    rmSync(dir, { recursive: true, force: true });
  }
}

/** `killed`: this process ended the other one, at its limit. A kill from outside leaves only the signal. */
function failure(lane, timeoutMs, { killed, code, signal, stderr = "", stdout = "" }) {
  return killed && code !== "ERR_CHILD_PROCESS_STDIO_MAXBUFFER"
    ? `${lane} codegen did not end within the ${Math.floor(timeoutMs)} ms that the lane had left (compile-budget)`
    : childLaneFailureDiagnostic(lane, { status: code, signal, output: stderr + stdout });
}
