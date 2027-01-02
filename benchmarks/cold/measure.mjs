// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9435) The cold time of a benchmark: a fresh process loads the program, starts it and gets its first result.
// Every published series measures cold with this module, so the figures mean the same everywhere.
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";

import { pageModule, programScript } from "./script.mjs";

const run = promisify(execFile);
const ROOT = join(import.meta.dirname, "..", "..");
const CHILD = join(import.meta.dirname, "child.mjs");
const TIMEOUT_MS = 180_000;
/** No round starts after this time, so programs that take half a minute get fewer. */
const ROUNDS_MS = 60_000;
export const COLD_ROUNDS = 9;

/**
 * @typedef {{ kind: "wasm" | "js" | "native", file: string, textFile?: string }} ColdLane one build of the program, on disk
 * @typedef {Uint8Array | { native: string, textFile?: string }} ColdBuild a module, or the file of a program of `buildNativeBenchmark`
 * @typedef {{ entry: string, args?: number[], input?: string, page?: string, settled?: string }} ColdCall the first call;
 *   `settled` names the export that answers the result of an `entry` that left promise jobs, `input` names a
 *   text file that the program gets before it (`loadRuntimeInput`), `page` a module like `benchmarks/page.ts`
 */

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const half = sorted.length >> 1;
  return sorted.length % 2 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2;
}

/**
 * Median cold time in microseconds of each lane, in the order of `lanes`. The lanes take turns, so a slow moment of
 * the machine does not hit one of them alone. Rejects when the lanes disagree about the result.
 * @param {ColdLane[]} lanes
 * @param {ColdCall} call
 * @returns {Promise<number[]>}
 */
export async function measureColdFiles(lanes, { entry, args = [], input, page, settled }, rounds = COLD_ROUNDS) {
  const samples = lanes.map(() => []);
  let expected;
  const started = performance.now();
  for (let round = 0; round < rounds && (round === 0 || performance.now() - started < ROUNDS_MS); round++) {
    for (const [index, lane] of lanes.entries()) {
      const command =
        lane.kind === "native"
          ? [lane.file, lane.textFile ? [String(args[0] ?? 0), lane.textFile] : args.map(String)]
          : [process.execPath, [CHILD, JSON.stringify({ ...lane, entry, args, input, page, settled })]];
      const { stdout } = await run(...command, { timeout: TIMEOUT_MS });
      const { us, result: told } = JSON.parse(stdout.trim().split("\n").at(-1));
      const result = String(Number(told));
      expected ??= result;
      if (result !== expected) throw new Error(`cold runs disagree: ${lane.kind} returned ${result}, not ${expected}`);
      samples[index].push(us);
    }
  }
  return samples.map(median);
}

/**
 * Cold times of a program as JavaScript and as each of `builds`.
 * @param {Parameters<typeof programScript>[0]} program the source graph the compiler got
 * @param {ColdBuild[]} builds
 * @param {{ entry: string, args?: number[], input?: string, usesPage?: boolean }} call `input` is the text itself here
 * @returns {Promise<{ jsUs: number, wasmUs: number[] }>}
 */
export async function measureCold(program, builds, { input, usesPage, ...call }, rounds) {
  mkdirSync(join(ROOT, ".tmp"), { recursive: true });
  const dir = mkdtempSync(join(ROOT, ".tmp", "cold-"));
  const store = (name, content) => {
    writeFileSync(join(dir, name), content);
    return join(dir, name);
  };
  try {
    const lanes = [
      { kind: "js", file: store("program.js", await programScript(program)) },
      ...builds.map((build, index) =>
        build.native
          ? { kind: "native", file: build.native, textFile: build.textFile }
          : { kind: "wasm", file: store(`program-${index}.wasm`, build) },
      ),
    ];
    const inputFile = input && store("input.txt", input);
    const page = usesPage && store("page.mjs", await pageModule());
    const [jsUs, ...wasmUs] = await measureColdFiles(lanes, { ...call, input: inputFile, page }, rounds);
    return { jsUs, wasmUs };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
