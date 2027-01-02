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
 * @typedef {{ startup: number, init: number, cold: number }} ColdSteps microseconds to load the program (V8 parses it or
 *   its module), to run its top-level code, and of the first call. The system loads a native program before its clock runs.
 * @typedef {{ us: number, steps: ColdSteps }} ColdTime all of them together, and each
 */

/**
 * (#11078) The run with the median time, as a whole: its steps add up to its time, which medians of each step would not.
 * Of an even number of runs it is the mean of the two in the middle.
 * @param {ColdSteps[]} runs
 * @returns {ColdTime}
 */
export function medianRun(runs) {
  const sum = ({ startup, init, cold }) => startup + init + cold;
  const sorted = [...runs].sort((left, right) => sum(left) - sum(right));
  const [lower, upper] = [sorted[(sorted.length - 1) >> 1], sorted[sorted.length >> 1]];
  const mean = (step) => (lower[step] + upper[step]) / 2;
  const steps = { startup: mean("startup"), init: mean("init"), cold: mean("cold") };
  return { us: sum(steps), steps };
}

/**
 * The median cold run of each lane, in the order of `lanes`. The lanes take turns, so a slow moment of the machine does
 * not hit one of them alone. Rejects when the lanes disagree about the result.
 * @param {ColdLane[]} lanes
 * @param {ColdCall} call
 * @returns {Promise<ColdTime[]>}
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
      const { steps, result: told } = JSON.parse(stdout.trim().split("\n").at(-1));
      const result = String(Number(told));
      expected ??= result;
      if (result !== expected) throw new Error(`cold runs disagree: ${lane.kind} returned ${result}, not ${expected}`);
      samples[index].push(steps);
    }
  }
  return samples.map(medianRun);
}

/**
 * Cold times of a program as JavaScript and as each of `builds`.
 * @param {Parameters<typeof programScript>[0]} program the source graph the compiler got
 * @param {ColdBuild[]} builds
 * @param {{ entry: string, args?: number[], input?: string, usesPage?: boolean }} call `input` is the text itself here
 * @returns {Promise<{ js: ColdTime, builds: ColdTime[] }>}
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
    const [js, ...compiled] = await measureColdFiles(lanes, { ...call, input: inputFile, page }, rounds);
    return { js, builds: compiled };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
